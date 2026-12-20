"""Require the exact same pinned lock in the source and the guest build."""

import hashlib
from pathlib import Path

digest = "97eee1480e5c568a8fab252c2bbb39e0903d975addc416e37880ef7408f21048"
for directory in ("source", "lock-audit"):
    data = Path(directory, "codex-rs", "Cargo.lock").read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit(f"Unexpected {directory} Cargo.lock")
print("Verified both source and guest locks without changes.")
