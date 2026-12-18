umask 077
export A="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$A/bin:$HOME/.cargo/bin:$PATH" HOME="$A/home" TMPDIR="$A/tmp" RUSTUP_HOME="$A/rustup" CARGO_HOME="$A/cargo" CARGO_TARGET_DIR="$A/target" RUSTUP_TOOLCHAIN=1.99.1 CARGO_BUILD_JOBS=4 CARGO_PROFILE_RELEASE_STRIP=symbols CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_NET_GIT_FETCH_WITH_CLI=true GIT_TERMINAL_PROMPT=0 CARGO_NET_RETRY=5
export TARGET=aarch64-unknown-linux-musl RUNNER_TEMP="$A/tmp" GITHUB_WORKSPACE="$A/source" GITHUB_ENV="$A/build.vars" ZIG_GLOBAL_CACHE_DIR="$A/home/zig-cache" ZIG_LOCAL_CACHE_DIR="$A/home/zig-local"
export AWS_LC_SYS_NO_JITTER_ENTROPY=1 AWS_LC_SYS_NO_JITTER_ENTROPY_aarch64_unknown_linux_musl=1
export PATH="$A/bootlin/bin:$PATH" LIBCLANG_PATH="$A/wheel/libclang-18.1.1.data/platlib/clang/native"
export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER="$A/bootlin/bin/aarch64-linux-gcc"
export AR_aarch64_unknown_linux_musl="$A/bootlin/bin/aarch64-linux-ar" RANLIB_aarch64_unknown_linux_musl="$A/bootlin/bin/aarch64-linux-ranlib"
export BASE="$A/tmp/codex-musl-tools-$TARGET"
export CC_aarch64_unknown_linux_musl="$BASE/zigcc" CXX_aarch64_unknown_linux_musl="$BASE/zigcxx"
export CFLAGS_aarch64_unknown_linux_musl='-pthread -Wno-error=frame-larger-than' CXXFLAGS_aarch64_unknown_linux_musl='-pthread -Wno-error=frame-larger-than'
export CMAKE_ARGS='-DCMAKE_HAVE_THREADS_LIBRARY=1 -DCMAKE_USE_PTHREADS_INIT=1 -DCMAKE_THREAD_LIBS_INIT=-pthread -DTHREADS_PREFER_PTHREAD_FLAG=ON'
export PKG_CONFIG_ALLOW_CROSS_aarch64_unknown_linux_musl=1 PKG_CONFIG_LIBDIR_aarch64_unknown_linux_musl="$BASE/libcap-2.75/prefix/lib/pkgconfig"
export PKG_CONFIG_PATH_aarch64_unknown_linux_musl="$PKG_CONFIG_LIBDIR_aarch64_unknown_linux_musl"
export AARCH64_UNKNOWN_LINUX_MUSL_OPENSSL_DIR="$BASE/openssl-3.6.4/prefix" AARCH64_UNKNOWN_LINUX_MUSL_OPENSSL_NO_VENDOR=1 AARCH64_UNKNOWN_LINUX_MUSL_OPENSSL_STATIC=1
export RUSTY_V8_ARCHIVE="$A/tmp/rusty_v8/librusty_v8_ptrcomp_sandbox_release_${TARGET}.a.gz"
export RUSTY_V8_SRC_BINDING_PATH="$A/tmp/rusty_v8/src_binding_ptrcomp_sandbox_release_${TARGET}.rs"
