#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
source env.sh
python3 check-lock.py
test "$(git -C source rev-parse HEAD)" = 24deab8113c9e5a2ef5d57220731e29d87209405
test -z "$(git -C source status --short)"
test "$(git -C lock-audit diff --name-only)" = $'codex-rs/Cargo.lock\ncodex-rs/tui/src/app/owned_transcript.rs\ncodex-rs/tui/src/app/startup.rs\ncodex-rs/tui/src/tui/event_stream.rs'
echo '711ee493e253baa62c45552a9787d48ef216ec65ae6b81b06844f54d1e016f1a  lock-audit/codex-rs/tui/src/app/owned_transcript.rs' | sha256sum -c -
echo '34ea8f1c9dd1fd957cdd88cc9ce05017183ad0cbf4268c14bbef5dbe0dacf9cd  lock-audit/codex-rs/tui/src/app/startup.rs' | sha256sum -c -
echo '4071d338b03d50ed6e177f27ca425e3b84104dbba71f5a9716e5715d6fc42d26  lock-audit/codex-rs/tui/src/tui/event_stream.rs' | sha256sum -c -
readelf="$A/bootlin/bin/aarch64-linux-readelf"
cd "$CARGO_TARGET_DIR/$TARGET/release"
for name in codex bwrap; do
 test -x "$name"
 file "$name"
 sha256sum "$name"
 stat -c '%n bytes=%s' "$name"
 "$readelf" -h "$name" | grep -F AArch64
 "$readelf" -l "$name" >"$A/$name.segments"
 "$readelf" -d "$name" >"$A/$name.dynamic"
 "$readelf" -S "$name" >"$A/$name.sections"
 ! grep -E 'NEEDED' "$A/$name.dynamic" || exit 1
 ! grep -E 'INTERP' "$A/$name.segments" || exit 1
 ! grep -E '\.(symtab|debug_info|debug_line)' "$A/$name.sections" || exit 1
done
hash=$(sha256sum bwrap|cut -d' ' -f1)
grep -aFq "$hash" codex
echo 'Embedded bwrap digest found'
grep -aFq '/goal' codex
echo 'Goal UI text found'
