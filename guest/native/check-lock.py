"""Check the two pinned locks and permit only local manifest version changes."""

import hashlib
from pathlib import Path
import tomllib


def pinned_lock(directory, digest):
    data = Path(directory, "codex-rs", "Cargo.lock").read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit(f"Unexpected {directory} Cargo.lock")
    return tomllib.loads(data.decode("utf-8"))


before = pinned_lock("source", "cb9b7cac8bed0ce58befec281079723f6a2f270b985c42fdc8877f4a93071edd")
after = pinned_lock("lock-audit", "159847a9a6d4ab06688dde5111aba7bc3f10b8fa8e678b5e2ef56d690148d366")
changes = 0
for original, updated in zip(before["package"], after["package"], strict=True):
    if original == updated:
        continue
    if (
        "source" in original
        or "checksum" in original
        or original["version"] != "0.0.0"
        or updated["version"] != "0.174.0"
    ):
        raise SystemExit("Unexpected dependency change")
    original["version"] = updated["version"]
    changes += 1

if before != after or changes != 182:
    raise SystemExit("Unexpected changes outside the 182 local package versions")
print("Verified 182 local workspace versions. External lock records match.")
