"""Build the private ARM64 guest from hash-locked public inputs and a supplied native release."""

from pathlib import Path, PurePosixPath
import argparse, hashlib, io, json, os, re, shutil, subprocess, tarfile, tempfile

ROOT = Path(__file__).resolve().parent
LIB = "/usr/local/lib/qcodex"
BASE_UUID = "79e7701a-770d-49d4-a94e-c116f1298447"


def digest(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def checked(path, rule):
    path = Path(path)
    if not path.is_file() or path.is_symlink():
        raise ValueError(f"Expected regular file {path}")
    data = path.read_bytes()
    if len(data) != rule.get("bytes", len(data)) or hashlib.sha256(data).hexdigest() != rule["sha256"]:
        raise ValueError(f"Input digest mismatch for {path}")
    return data


def pack(args):
    lock = json.loads((ROOT / "guest-lock.json").read_text())
    if digest(args.mkfs) != lock["mkfs"]["executableSHA256"]:
        raise ValueError("mkfs.erofs does not match pinned executable")
    if bool(args.native) != bool(args.native_sha256):
        raise ValueError("--native and --native-sha256 are required together")
    files = {}

    def add(path, data, mode="0644"):
        name = PurePosixPath(path)
        if (
            str(name) != path
            or mode not in ("0644", "0755")
            or path in files
            or ".." in name.parts
            or not re.fullmatch("/[a-zA-Z0-9._/+~-]+", path)
        ):
            raise ValueError(f"Invalid or duplicate target {path}")
        files[path] = (data, int(mode, 8))

    for filename, rule in lock["launcher"].items():
        add(
            LIB + "/launcher/" + filename,
            checked(args.qcodex / filename, rule),
            "0755" if filename == "qcodex.py" else "0644",
        )
    add("/etc/webos-qcodex-guest", b"qcodex-arm64-v1\n")
    links = {LIB + "/qcodex.py": "launcher/qcodex.py"}
    for label, path in [("wrapper", args.wrapper), ("bwrap", args.bwrap)]:
        item = lock[label]
        add(item["path"], checked(path, item), item["mode"])
    if args.native:
        data = checked(args.native, {"sha256": args.native_sha256})
        if data[:6] != b"\x7fELF\x02\x01" or data[18:20] != b"\xb7\x00":
            raise ValueError("Expected 64-bit little-endian AArch64 ELF")
        add(LIB + "/runtime/bin/codex", data, "0755")
        # The native exit hint says "codex resume". Both launcher names
        # should use the account bridge, directory picker and local model.
        links["/usr/local/bin/codex"] = "/usr/local/bin/qcodex"
    if args.extras:
        for item in json.loads(args.extras.read_text()):
            target = item["path"]
            if not (target.startswith(LIB + "/") or target.startswith("/usr/local/bin/")):
                raise ValueError("Guest extras must be in the dedicated runtime or /usr/local/bin")
            if target in links or target in ("/usr/local/bin/codex", LIB + "/runtime/bin/codex"):
                raise ValueError("Reserved target")
            add(target, checked(args.extras.parent / item["source"], item), item["mode"])
    receipt = {
        "base": lock["base"]["sha256"],
        "packages": [p["name"] for p in lock["packages"]],
        "files": {},
        "symlinks": links,
        "mount": {"path": "/workspace", "uid": 1000, "gid": 1000, "mode": "0755"},
    }
    args.output.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(dir=args.output) as tmp:
        tar_path = Path(tmp) / "guest.tar"
        shutil.copyfile(args.tar, tar_path)
        with tarfile.open(tar_path, "a", format=tarfile.GNU_FORMAT) as archive:
            existing = {m.name.rstrip("/"): m for m in archive.getmembers()}

            def emit(dest, mode, data=None, link=None):
                name = "." + dest
                if name in existing:
                    if data is None and link is None and existing[name].isdir():
                        return
                    raise ValueError(f"Unexpected base target {dest}")
                parent = str(PurePosixPath(dest).parent)
                if parent != "/":
                    emit(parent, 0o755)
                item = tarfile.TarInfo(name)
                item.uid = item.gid = item.mtime = 0
                item.uname = item.gname = "root"
                if dest == "/workspace" or dest.startswith("/opt/webos-qcodex-home"):
                    item.uid = item.gid = 1000
                    item.uname = item.gname = "user"
                item.mode = mode
                if link:
                    item.type = tarfile.SYMTYPE
                    item.linkname = link
                elif data is None:
                    item.type = tarfile.DIRTYPE
                else:
                    item.size = len(data)
                archive.addfile(item, io.BytesIO(data) if data is not None else None)
                existing[name] = item

            emit("/workspace", 0o755)
            emit("/opt/webos-qcodex-home", 0o700)
            emit("/opt/webos-qcodex-home/sessions", 0o700)
            for dest, (data, mode) in sorted(files.items()):
                emit(dest, mode, data)
                receipt["files"][dest] = {
                    "bytes": len(data),
                    "sha256": hashlib.sha256(data).hexdigest(),
                    "mode": f"{mode:04o}",
                }
            for dest, source in sorted(links.items()):
                emit(dest, 0o777, link=source)
        disk = args.output / "linux.erofs"
        subprocess.run(
            [
                args.mkfs,
                "--quiet",
                "--tar=f",
                "--workers=1",
                "-T0",
                "-Lkwroot",
                "-U" + BASE_UUID,
                disk,
                tar_path,
            ],
            check=True,
        )
        receipt["disk"] = {"sha256": digest(disk), "bytes": disk.stat().st_size}
        (args.output / "guest-receipt.json").write_text(
            json.dumps(receipt, indent=2, sort_keys=True) + "\n"
        )
        if args.bootstrap and not args.extras and receipt["disk"] != lock["bootstrap"]:
            raise ValueError("Bootstrap image does not match guest-lock.json")
        if args.expected and receipt["disk"]["sha256"] != args.expected:
            raise ValueError("Unexpected output digest")
        print(json.dumps(receipt["disk"]))


def acquire(url, rule, dest, offline):
    if not dest.is_file():
        if offline:
            raise FileNotFoundError(f"Missing offline input {dest.name}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=dest.parent) as stage:
            temporary = Path(stage) / dest.name
            subprocess.run(
                [
                    "curl",
                    "-q",
                    "--fail",
                    "--silent",
                    "--show-error",
                    "--location",
                    "--retry",
                    "2",
                    "--proto",
                    "=https",
                    "--proto-redir",
                    "=https",
                    "--output",
                    temporary,
                    url,
                ],
                check=True,
            )
            checked(temporary, rule)
            os.replace(temporary, dest)
    checked(dest, rule)
    return dest


def build(args):
    if args.output.exists():
        raise FileExistsError("Use a new output directory")
    lock = json.loads((ROOT / "guest-lock.json").read_text())
    if digest(args.base) != lock["base"]["sha256"]:
        raise ValueError("Use the verified Terminal (ARM64) disk")
    cache = args.cache
    sdk = acquire(lock["runtime"]["archive"], lock["runtime"], cache / "sources/unkernel.tgz", args.offline)
    for item in lock["packages"]:
        acquire(lock["apks"].format(**item), item, cache / "packages" / item["name"], args.offline)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    final = args.output
    with tempfile.TemporaryDirectory(prefix="qcodex-guest-", dir=final.parent) as temporary:
        work = Path(temporary)
        args.output = work / "image"
        if not args.mkfs:
            tool = acquire(
                lock["mkfs"]["package"], lock["mkfs"], cache / "sources/erofs-utils.deb", args.offline
            )
            subprocess.run(["dpkg-deb", "-x", tool, work / "tools"], check=True)
            args.mkfs = work / "tools/usr/bin/mkfs.erofs"
        if digest(args.mkfs) != lock["mkfs"]["executableSHA256"]:
            raise ValueError("Pinned mkfs.erofs required")
        with tarfile.open(sdk, "r:gz") as archive:
            archive.extractall(work, filter="data")
        args.tar = work / "root.tar"
        node = [args.node]
        if subprocess.run(
            [args.node, "-e", 'process.exit(typeof WebAssembly.Suspending==="function"?0:1)']
        ).returncode:
            node.append("--experimental-wasm-jspi")
        subprocess.run(
            [
                *node,
                ROOT / "install-apks.mjs",
                ROOT / "guest-lock.json",
                work / "package",
                args.base,
                cache / "packages",
                args.tar,
            ],
            check=True,
        )
        pack(args)
        args.output.rename(final)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for name in ["base", "qcodex", "wrapper", "bwrap", "output", "cache"]:
        p.add_argument("--" + name, type=Path, required=True)
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument("--native", type=Path)
    mode.add_argument(
        "--bootstrap", action="store_true", help="Build without a native binary for package QA only"
    )
    p.add_argument("--native-sha256", help="Required with --native")
    p.add_argument("--expected", help="Verify the complete guest image SHA-256")
    p.add_argument("--offline", action="store_true", help="Only use inputs already in --cache")
    p.add_argument("--node", default="node")
    p.add_argument("--mkfs", type=Path, help="Optional path to the exact pre-extracted mkfs.erofs")
    p.add_argument("--extras", type=Path, help="Digest-pinned file manifest relative to its own directory")
    opts = p.parse_args()
    if bool(opts.native) != bool(opts.native_sha256):
        p.error("--native and --native-sha256 are required together")
    build(opts)
