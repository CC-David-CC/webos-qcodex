#!/bin/bash
set -eu
source env.sh
export CARGO_NET_OFFLINE=true
export RUSTFLAGS='--remap-path-prefix=/build=/src/qcodex'
python3 check-lock.py
rustc -Vv
if [[ ${1:-} = check ]];then
  (cd lock-audit/codex-rs && cargo tree --target "$TARGET" --offline --locked -p codex-cli --edges normal,build >/dev/null)
  exit
fi
if [[ ${1:-} = verify ]];then
  exec bash verify.sh
fi
bash musl-tools.sh
# Preserve the timestamp in the original release OpenSSL build header.
SOURCE_DATE_EPOCH=1797548154 OPENSSL_BUILD_JOBS=3 OPENSSL_CC="$A/zcc" AR=aarch64-ar RANLIB=aarch64-ranlib bash openssl.sh >openssl.log 2>&1
bash compile.sh
bash verify.sh
