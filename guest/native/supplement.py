"""Run after notices.py in the private recipe directory with Python 3.11 or later.

python3 supplement.py >QCODEX-NOTICES-SUPPLEMENT.txt

Only fixed, digest-checked source archives are read. No network or extraction.
"""

import hashlib
import json
from pathlib import Path
import re
import sys
import tarfile
import tomllib


SELECTION = "bf722f7a6155a50876b2475eafc771bc4ce0300092ab4dc8be0eaa1d529fd9f3"
LOCK = "97eee1480e5c568a8fab252c2bbb39e0903d975addc416e37880ef7408f21048"
CACHE = Path("cargo/registry/cache")
HEADERS = {
    "age": [("i18n/en-US/age.ftl", 1, 7)],
    "allocative": [("src/allocative_trait.rs", 2, 2)],
    "allocative_derive": [("src/derive_allocative.rs", 2, 2)],
    "crc-catalog": [("LICENSES/Apache-2.0.txt", 1, None), ("LICENSES/MIT.txt", 1, None)],
    "display_container": [("src/lib.rs", 2, 2)],
    "flatbuffers": [("src/builder.rs", 2, 2), ("src/get_root.rs", 2, 2), ("src/array.rs", 2, 2)],
    "fxhash": [("lib.rs", 1, 9)],
    "lock_free_hashtable": [("src/atomic_value.rs", 2, 2)],
    "opentelemetry": [("allowed-external-types.toml", 1, 2)],
    "opentelemetry-otlp": [("allowed-external-types.toml", 1, 2)],
    "opentelemetry-proto": [("src/proto/tracez.proto", 1, 13)],
    "opentelemetry_sdk": [("allowed-external-types.toml", 1, 2)],
    "pagable": [("src/arc_erase.rs", 2, 2)],
    "pagable_derive": [("src/derive_pagable.rs", 2, 2)],
    "rama-net": [("src/fingerprint/ja4/http.rs", 1, 13)],
    "sorted_vector_map": [("src/lib.rs", 2, 2)],
    "spiffe": [("src/proto/google/protobuf/struct.proto", 1, 29)],
    "starlark": [
        ("src/__derive_refs/components.rs", 2, 3),
        ("src/analysis/dubious.rs", 2, 3),
        ("src/pagable/static_value/get_static_value_id.rs", 2, 3),
    ],
    "starlark_derive": [("src/alloc_value.rs", 2, 3), ("src/coerce.rs", 2, 3)],
    "starlark_map": [("build.rs", 2, 3), ("src/hash_value.rs", 2, 3)],
    "starlark_syntax": [("src/call_stack.rs", 2, 3), ("src/convert_indices.rs", 2, 3)],
    "static_interner": [("src/lib.rs", 2, 2)],
    "strong_hash": [("src/impls/num_bigint.rs", 2, 2)],
    "strong_hash_derive": [("src/lib.rs", 2, 2)],
    "tree-sitter": [
        ("src/unicode/umachine.h", 1, 2), ("src/unicode/umachine.h", 6, 7),
        ("src/unicode/utf16.h", 1, 2), ("src/unicode/utf16.h", 6, 7),
        ("src/unicode/utf8.h", 1, 2), ("src/unicode/utf8.h", 6, 7),
    ],
    "ts-rs": [("src/export/path.rs", 30, 39)],
}


def require(test, message):
    if not test:
        raise SystemExit(message)


def selected_packages(index):
    data = Path("lock-audit/codex-rs/Cargo.lock").read_bytes()
    require(hashlib.sha256(data).hexdigest() == LOCK, "Unexpected Cargo.lock")
    packages = tomllib.loads(data.decode("utf-8"))["package"]
    selected = []
    for row in packages:
        digest = row.get("checksum")
        marker = f"Archive SHA-256 {digest}\n"
        if not digest or marker not in index:
            continue
        item = index.split(marker, 1)[1].split("\n\n", 1)[0]
        if "Manifest license declaration only." in item:
            selected.append((row["name"], row["version"], digest))
    selected.sort()
    encoded = json.dumps(selected, separators=(",", ":")).encode()
    require(len(selected) == 63 and hashlib.sha256(encoded).hexdigest() == SELECTION,
            "Unexpected package selection. Check the notices and review the package changes.")
    return selected


def source_archive(name, version, digest):
    for archive in sorted(CACHE.glob(f"*/{name}-{version}.crate")):
        if archive.is_file() and not archive.is_symlink():
            with archive.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() == digest:
                    return archive
    raise SystemExit(f"Missing or changed archive for {name} {version}")


def read_file(tar, path):
    entry = tar.getmember(path)
    require(entry.isfile(), "Expected a regular source file")
    return tar.extractfile(entry).read().decode("utf-8")


def package_notice(name, version, digest):
    archive = source_archive(name, version, digest)
    prefix = f"{name}-{version}/"
    with tarfile.open(archive, "r:gz") as tar:
        package = tomllib.loads(read_file(tar, prefix + "Cargo.toml"))["package"]
        require((name, version) == (package["name"], package["version"]), "Wrong package")
        vcs = {}
        if prefix + ".cargo_vcs_info.json" in tar.getnames():
            vcs = json.loads(read_file(tar, prefix + ".cargo_vcs_info.json"))
        rev = vcs.get("git", {}).get("sha1", "")
        repo = package.get("repository", "").split("/tree/", 1)[0].removesuffix(".git")
        lines = ["", f"{name} {version}  {package['license']}",
                 f"https://crates.io/crates/{name}/{version}", f"Archive SHA-256 {digest}"]
        if re.fullmatch(r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo):
            if re.fullmatch(r"[0-9a-f]{40}", rev):
                folder = vcs.get("path_in_vcs", "")
                lines.append(f"{repo}/tree/{rev}/{folder}".rstrip("/"))
            else:
                lines.append(repo)
        authors = [a.split("<", 1)[0].strip() for a in package.get("authors", [])]
        if any(authors):
            lines.append("Manifest authors  " + ", ".join(a for a in authors if a))
        if name in {"base64-simd", "vsimd"}:
            lines.append("The archive lists Nugine/simd as its repository and supplies no author field.")
        if name == "tree-sitter":
            lines.append("The main notice file includes src/unicode/LICENSE in this archive.")
        if name == "rama-net":
            lines.append("The following source notice concerns the JA4H component only.")
        for path, first, last in HEADERS.get(name, []):
            content = read_file(tar, prefix + path)
            if last is None:
                lines.extend(["", path, content])
                continue
            rows = content.splitlines()[first - 1:last]
            require(len(rows) == last - first + 1, f"Short notice in {name}/{path}")
            require(all(re.match(r"^\s*(?:#|//|\*)", line) for line in rows),
                    f"Unexpected source text in {name}/{path}")
            location = f"L{first}" if first == last else f"L{first}–L{last}"
            lines.extend(["", f"{path}  {location}", *rows])
        return lines


def main():
    index = Path("QCODEX-NOTICES.txt").read_text(encoding="utf-8").split("\nNotice texts\n", 1)[0]
    selected = selected_packages(index)
    lines = [
        "Qcodex for WebOS, additional ARM64 source notices",
        "",
        "Read this file alongside QCODEX-NOTICES.txt. The main file contains",
        "the complete standard license texts and the full package index.",
        "This supplement covers 63 archives with no top-level license file.",
        "It preserves additional notices in source files and subdirectories.",
        "Package entries identify the authors listed by the package where available.",
        "These names do not establish ownership of every file in a package.",
        "",
        "Source references use the published archive and its SHA-256 digest.",
        "Line numbers refer to paths inside that archive. Some entries describe",
        "optional source components that may be absent from the linked executable.",
    ]
    for args in selected:
        lines.extend(package_notice(*args))
    sys.stdout.buffer.write(("\n".join(lines) + "\n").encode("utf-8"))


if __name__ == "__main__":
    main()
