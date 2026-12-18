#!/usr/bin/env bash
# Run in a new private copy of this recipe directory. Requires rustup on PATH.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p home cargo target rustup tmp
source env.sh
test ! -e source && test ! -e lock-audit || exit 2
touch build.vars
rev=24deab8113c9e5a2ef5d57220731e29d87209405
git -c credential.helper= clone --depth 1 --no-tags -b webos/assistant-tools https://github.com/CC-David-CC/codex.git source
if [ "$(git -C source rev-parse HEAD)" != "$rev" ];then
 git -C source -c credential.helper= fetch --depth 1 origin "$rev"
 git -C source checkout --detach "$rev"
fi
test "$(git -C source rev-parse HEAD)" = "$rev"
cp -a --reflink=auto source lock-audit
git -C lock-audit apply "$A/workspace-versions.patch"
echo '3edc9f9c849bbc59385381730b7b527c9f6f204cff0493b1d0001f39f61aa9db  typed-queue.patch' | sha256sum -c -
git -C lock-audit apply --whitespace=error "$A/typed-queue.patch"
echo '711ee493e253baa62c45552a9787d48ef216ec65ae6b81b06844f54d1e016f1a  lock-audit/codex-rs/tui/src/app/owned_transcript.rs
34ea8f1c9dd1fd957cdd88cc9ce05017183ad0cbf4268c14bbef5dbe0dacf9cd  lock-audit/codex-rs/tui/src/app/startup.rs
4071d338b03d50ed6e177f27ca425e3b84104dbba71f5a9716e5715d6fc42d26  lock-audit/codex-rs/tui/src/tui/event_stream.rs' | sha256sum -c -
echo 'cb9b7cac8bed0ce58befec281079723f6a2f270b985c42fdc8877f4a93071edd  source/codex-rs/Cargo.lock
159847a9a6d4ab06688dde5111aba7bc3f10b8fa8e678b5e2ef56d690148d366  lock-audit/codex-rs/Cargo.lock' |sha256sum -c -
python3 check-lock.py
rustup toolchain install 1.99.1 --profile minimal --target "$TARGET" --no-self-update
name=aarch64--musl--stable-2026.08-1
curl -fsSL --retry 3 "https://toolchains.bootlin.com/downloads/releases/toolchains/aarch64/tarballs/$name.tar.xz" -o bootlin.tar.xz
echo 'b388c480a48e8e9f9b99e3d14e69219c4d61e5a2424a82faecb88a015b781a60  bootlin.tar.xz'|sha256sum -c -
mkdir bootlin
tar -xJf bootlin.tar.xz --strip-components=1 -C bootlin
while read -r url sha; do
 file="${url##*/}"
 curl -fsSL --retry 3 "$url" -o "$file"
 echo "$sha  $file"|sha256sum -c -
 python3 -m zipfile -e "$file" wheel
done < wheels.lock
chmod +x wheel/ziglang/zig zcc bin/aarch64-{ar,ranlib}
ln -s "$A/wheel/ziglang/zig" bin/zig
test "$(zig version)" = 0.14.0
# The pinned Rust binding does not need the V8 engine submodules with
# upstream's prebuilt archive. Resolve exactly the tree Cargo.lock names.
v8rev=90a65f887a0c0f048f3784afbcb320b373c8a2e0
vd="$A/cargo/git/checkouts/rusty_v8-pinned/90a65f8"
git init -q "$vd"
git -C "$vd" -c credential.helper= fetch --no-recurse-submodules --depth 1 https://github.com/openai-oss-forks/rusty_v8.git "$v8rev"
git -C "$vd" checkout -q --detach "$v8rev"
bash vendor-v8.sh
(cd source && bash "$A/v8.sh")
bash musl-tools.sh
OPENSSL_BUILD_JOBS=3 OPENSSL_CC="$A/zcc" AR=aarch64-ar RANLIB=aarch64-ranlib bash source/.github/scripts/install-musl-openssl.sh
(cd lock-audit/codex-rs && cargo fetch --locked --target "$TARGET")
