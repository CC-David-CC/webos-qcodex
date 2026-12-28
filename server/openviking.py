"""Optional private memory capability for signed browser QCodex runs."""
import hmac
import json
import os
from pathlib import Path

from .memory import Memory, private_dir, tools

NAMES = frozenset(entry["name"] for entry in tools())


class AccountMemory:
    """Resolve an opaque OpenViking account from the verified WebOS subject."""

    def __init__(self, key, secret, tenant, locks, *, port=19133):
        if min(len(key), len(secret)) < 32 or not tenant or not Path(locks).is_absolute():
            raise ValueError("Incomplete QCodex memory configuration.")
        self._key, self._secret, self._tenant = key, secret, tenant
        self._port = port
        self._locks = private_dir(locks)

    def descriptor(self):
        return {"version": 1, "tools": tools(shared=True)}

    def for_user(self, owner, valid):
        if not isinstance(owner, str) or not owner:
            raise ValueError("Missing signed-in owner.")
        identity = json.dumps(["webos/qcodex/notes/v1", self._tenant, owner], separators=(",", ":"))
        account = "qc" + hmac.digest(self._secret, identity.encode(), "sha256").hex()[:48]
        return Memory(key=self._key, account=account, locks=self._locks, port=self._port, valid=valid)

    def call(self, owner, valid, name, arguments):
        return self.for_user(owner, valid).call(name, arguments)


def configured_memory():
    if os.environ.get("WEBOS_QCODEX_MEMORY") != "1":
        return None
    return AccountMemory(os.environ["WEBOS_OV_KEY"], os.environ["WEBOS_OV_SECRET"].encode(),
                         os.environ["WEBOS_OV_TENANT"], os.environ["WEBOS_QCODEX_MEMORY_LOCKS"])
