#!/bin/bash
set -eu
source "$(dirname "$0")/env.sh"
cd "$A/lock-audit/codex-rs"
cargo build --release --locked --target "$TARGET" --bin bwrap
bin="$A/target/$TARGET/release/bwrap"
file "$bin"
export CODEX_BWRAP_SHA256=$(sha256sum "$bin"|cut -d' ' -f1)
echo "bwrap $CODEX_BWRAP_SHA256"
test -f "$AARCH64_UNKNOWN_LINUX_MUSL_OPENSSL_DIR/.complete" || {
  echo "Prepare the ARM64 OpenSSL libraries before compiling." >&2
  exit 1
}
cargo build --release --locked --target "$TARGET" -p codex-cli --bin codex --timings
bin="$A/target/$TARGET/release/codex"
file "$bin"
sha256sum "$bin"
