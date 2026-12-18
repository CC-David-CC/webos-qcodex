"""Verify that the isolated ARM64 release pair is stripped and free of host paths."""

import hashlib
import os
from pathlib import Path
import pwd
import re
import socket
from subprocess import check_output

root = Path.cwd()
user = pwd.getpwuid(os.getuid())
markers = {
    "private build directory": str(root),
    "home": user.pw_dir,
    "user": user.pw_name,
    "machine": socket.gethostname(),
}
release = root / "remap/target/aarch64-unknown-linux-musl/release"


def check_markers(data):
    for label, value in markers.items():
        if len(value) > 4 and value.encode() in data:
            raise SystemExit(f"Found a local {label} marker")


def verify_binary(name, required_strings):
    path = release / name
    if path.is_symlink() or not path.is_file() or not os.access(path, os.X_OK):
        raise SystemExit(f"Missing executable {name}")
    data = path.read_bytes()
    file_type = check_output(["file", "-b", str(path)], text=True).strip()
    if not all(tag in file_type for tag in ("ARM aarch64", "statically linked", "stripped")):
        raise SystemExit(f"Unexpected file type for {name}")
    if b"INTERP" in check_output(["readelf", "-lW", str(path)]):
        raise SystemExit(f"Unexpected dynamic interpreter in {name}")
    if b"NEEDED" in check_output(["readelf", "-dW", str(path)]):
        raise SystemExit(f"Unexpected shared libraries for {name}")
    sections = check_output(["readelf", "-SW", str(path)])
    if re.search(rb"\.(?:symtab\b|debug_|zdebug_)", sections):
        raise SystemExit(f"Unexpected debug or symbol information in {name}")
    check_markers(data)
    if any(needle not in data for needle in required_strings):
        raise SystemExit(f"Missing required string in {name}")
    digest = hashlib.sha256(data).hexdigest()
    print(name, len(data), digest, file_type)
    return digest


helper = verify_binary("bwrap", ())
verify_binary("codex", (helper.encode(), b"/goal"))
print("Verified the embedded helper digest and goal command.")
for target in ("target/release", "target/aarch64-unknown-linux-musl/release"):
    outputs = list((root / "remap" / target / "build").glob("*/output"))
    if not outputs:
        raise SystemExit(f"No build script records found under {target}")
    for path in outputs:
        check_markers(path.read_bytes())
    print(target, len(outputs), "build script records checked.")
