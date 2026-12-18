#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
root=$PWD
dest="$root/remap"
mkdir -p "$dest"
if ! test -e "$dest/setup.ready";then
  cp -a --reflink=auto cargo "$dest/"
  cp -a compile.sh env.sh zcc musl-tools.sh check-lock.py verify.sh isolated-run.sh "$dest/"
  mkdir -p "$dest"/{bin,tmp,home,target,tools}
  cp bin/aarch64-{ar,ranlib} "$dest/bin/"
  ln -snf /build/wheel/ziglang/zig "$dest/bin/zig"
  cp tmp/codex-musl-tools-aarch64-unknown-linux-musl/{libcap-2.75/libcap-2.75.tar.xz,openssl-3.6.4/openssl-3.6.4.tar.gz} "$dest/tools/"
  sed -i 's|^directory = .*$|directory = "/build/vendor"|' "$dest/cargo/config.toml"
  sed -i '/^  if ! curl /,/^  fi$/c\  cp /build/tools/libcap-2.75.tar.xz "$libcap_tarball"' "$dest/musl-tools.sh"
  sed -e '/^  curl /c\  cp /build/tools/openssl-3.6.4.tar.gz "$archive"' source/.github/scripts/install-musl-openssl.sh > "$dest/openssl.sh"
  touch "$dest/setup.ready"
fi
mounts=()
for tree in source lock-audit rustup bootlin wheel vendor;do
  mounts+=(--ro-bind "$root/$tree" "/build/$tree")
done
exec bwrap --unshare-all --die-with-parent --clearenv --setenv HOME /build/home --setenv USER builder --setenv LOGNAME builder --setenv TZ UTC --setenv LC_ALL C.UTF-8 --setenv PATH /build/rustup/toolchains/1.99.1-x86_64-unknown-linux-gnu/bin:/usr/bin:/bin --ro-bind /usr /usr --ro-bind /etc/alternatives /etc/alternatives --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev --tmpfs /tmp --bind "$dest" /build "${mounts[@]}" --chdir /build /bin/bash isolated-run.sh "$@"
