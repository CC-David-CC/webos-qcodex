"""Build a standalone UTF-8 notice index from the verified private build inputs."""

import hashlib
import html.parser
import json
import os
from pathlib import Path
import pwd
import re
import socket
import sys

if not __debug__:
    raise SystemExit("Run without Python optimization.")

PIN = "b3aa7ab058be7d3a3b7978c421dcc4cd25954d67"
CODEX = f"https://github.com/CC-David-CC/codex/tree/{PIN}"
RUST = Path("rustup/toolchains/1.99.1-x86_64-unknown-linux-gnu/share/doc/rust")
NOTICES = Path("provenance/notices")
ROOTS = (
    ("Codex and Qcodex", CODEX, ("Codex-LICENSE", "Codex-NOTICE")),
    ("Bubblewrap, Copyright (C) 2016 Alexander Larsson, LGPL-2.0-or-later",
     f"{CODEX}/codex-rs/vendor/bubblewrap", ("bubblewrap-COPYING",)),
    ("Rust helper for Bubblewrap", f"{CODEX}/codex-rs/bwrap", ("Codex-LICENSE",)),
    ("WezTerm", f"{CODEX}/third_party/wezterm", ("wezterm-LICENSE",)),
    ("libcap 2.75", "https://deb.debian.org/debian/pool/main/libc/libcap2/libcap2_2.75.orig.tar.xz",
     ("libcap-2.75-License",)),
    ("OpenSSL 3.6.4", "https://github.com/openssl/openssl/releases/download/openssl-3.6.4/openssl-3.6.4.tar.gz",
     ("openssl-3.6.4-LICENSE.txt",)),
    ("musl notice in Zig 0.14.0", "https://github.com/ziglang/zig/tree/0.14.0/lib/libc/musl",
     ("musl-COPYRIGHT",)),
    ("Rust 1.99.1 standard library", "https://github.com/rust-lang/rust/tree/1.99.1/library",
     ("rust-1.99.1-COPYRIGHT-library.html",)),
)
NESTED = re.compile(r"^(copying|notice|licen[cs]e|copyright)([._-]|$)", re.I)
REFERENCE = ("MIT", "BSD-2-Clause", "Apache-2.0")
PUBLIC_REPO = re.compile(r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/?")
text_by_id: dict[str, str] = {}


class RustNotice(html.parser.HTMLParser):
    """Keep Rust's displayed notice text and public link destinations, without executable markup."""

    def __init__(self):
        super().__init__()
        self.parts = []
        self.href = ""

    def handle_data(self, data):
        self.parts.append(data)

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.href = dict(attrs).get("href", "")
        elif tag == "br":
            self.parts.append("\n")
        elif tag in {"script", "style"}:
            raise ValueError("Unexpected markup in Rust notice")

    def handle_endtag(self, tag):
        if tag == "a" and self.href.startswith("https://"):
            self.parts.append(f" ({self.href})")
        if tag in {"p", "li", "tr", "pre", "h1", "h2", "h3", "h4"}:
            self.parts.append("\n")


def reference(path: Path) -> str:
    assert path.is_file() and not path.is_symlink(), path.name
    data = path.read_text(encoding="utf-8")
    if path.suffix == ".html":
        parsed = RustNotice()
        parsed.feed(data)
        parsed.close()
        data = re.sub(r"\n{4,}", "\n\n\n", "".join(parsed.parts))
    assert data.strip() and "\x00" not in data
    key = hashlib.sha256(data.encode()).hexdigest()[:16]
    assert text_by_id.setdefault(key, data) == data
    return f"{path.name} [{key}]"


def source_at_commit(package: dict, root: Path) -> str | None:
    repo = package.get("repository") or ""
    vcs = root / ".cargo_vcs_info.json"
    if not PUBLIC_REPO.fullmatch(repo) or not vcs.is_file():
        return None
    rev = json.loads(vcs.read_bytes()).get("git", {}).get("sha1", "")
    if not re.fullmatch(r"[0-9a-f]{40}", rev):
        return None
    return f"{repo.rstrip('/').removesuffix('.git')}/tree/{rev}"


def main():
    rows = sorted(json.loads(Path("provenance/packages.json").read_bytes()), key=lambda p: (p["name"], p["version"]))
    source = {(p["name"], p["version"]): p for p in json.loads(Path("metadata.json").read_bytes())["packages"]}
    assert len(rows) == len({(p["name"], p["version"]) for p in rows}) == 1095
    archive = {p.name: p for p in Path("cargo/registry/cache").glob("*/*.crate")}
    lines = [
        "Qcodex for WebOS, native ARM64 runtime",
        "",
        "To find a license text, search below for its bracketed identifier.",
        "Identical texts appear once. The Cargo list covers the normal dependency",
        "graph of the pinned CLI plus the helper. It includes some code the",
        "linker may remove. Separate guest and browser packages have their own notices.",
        "",
        "Build sources and notices",
    ]
    for title, url, names in ROOTS:
        lines.extend(["", title, url, *(reference(NOTICES / f) for f in names)])
    lines.extend(["", "Standard license texts provided with the Rust distribution"])
    standards = {name: reference(RUST / "licenses" / f"{name}.txt") for name in REFERENCE}
    lines.extend(standards.values())
    lines.extend(["", "Pinned Cargo packages"])
    sources = {}
    same_source = {}
    for item in rows:
        key = item["name"], item["version"]
        package = source[key]
        folder = Path(package["manifest_path"]).parent
        if item["checksum"]:
            with archive[f"{key[0]}-{key[1]}.crate"].open("rb") as file:
                assert hashlib.file_digest(file, "sha256").hexdigest() == item["checksum"], key
            revision = source_at_commit(package, folder)
            if revision:
                sources[key] = revision
                for file in item["notices"]:
                    same_source.setdefault((revision, item["license"]), set()).add(file)
    for item in rows:
        key = item["name"], item["version"]
        package = source[key]
        folder = Path(package["manifest_path"]).parent
        url = item["url"]
        if url.startswith("git+"):
            base, rev = url[4:].split("#")
            url = base.split("?")[0].removesuffix(".git") + "/tree/" + rev
        assert url.startswith(("https://github.com/", "https://crates.io/crates/"))
        lines.extend(["", f"{key[0]} {key[1]}  {item['license']}", url])
        if key in sources:
            lines.append(sources[key])
        if item["checksum"]:
            lines.append(f"Archive SHA-256 {item['checksum']}")
        if item["notices"]:
            lines.extend(reference(NOTICES / file) for file in item["notices"])
        else:
            authors = [name.split("<", 1)[0].strip() for name in package["authors"]]
            if any(authors):
                lines.append("Manifest authors  " + ", ".join(name for name in authors if name))
            siblings = sorted(same_source.get((sources.get(key), item["license"]), set()))
            if siblings:
                lines.extend("Sibling package at this revision  " + reference(NOTICES / file) for file in siblings)
            else:
                declared = [v for v in REFERENCE if v in item["license"]]
                assert declared
                lines.append("Manifest license declaration only. Standard texts  " +
                             ", ".join(standards[v] for v in declared))
        if item["checksum"]:
            for file in sorted(folder.rglob("*")):
                if file.parent == folder or not NESTED.match(file.name) or not file.is_file():
                    continue
                part = file.relative_to(folder)
                if part.parts[0] in {"tests", "test_data", "testcases", "assets"}:
                    continue
                lines.append(f"Bundled notice in {part.parent}  " + reference(file))
    lines.extend(["", "Notice texts"])
    for key, content in sorted(text_by_id.items()):
        lines.extend(["", f"[{key}]", content])
    text = "\n".join(lines) + "\n"
    user = pwd.getpwuid(os.getuid())
    for marker in (str(Path.cwd()), user.pw_dir, user.pw_name, socket.gethostname()):
        if len(marker) > 4 and marker in text:
            raise ValueError("A host-specific marker appeared in the generated notices")
    sys.stdout.buffer.write(text.encode())


if __name__ == "__main__":
    main()
