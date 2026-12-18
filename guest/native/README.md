# Build the native ARM64 qcodex pair

The [pinned fork](https://github.com/CC-David-CC/codex/tree/24deab8113c9e5a2ef5d57220731e29d87209405) provides the interactive Rust CLI with goals and its [Bubblewrap helper](https://github.com/CC-David-CC/codex/tree/24deab8113c9e5a2ef5d57220731e29d87209405/codex-rs/bwrap). The Rust package version is 0.174.0. The Python launcher in the same checkout reports 0.177.0. The browser guest image and account bridge have separate build and runtime checks.

## Build

Use a fresh private copy of this directory outside the checkout. On an x86-64 Linux host, install Bash, Git, curl, Python 3.11 or newer, Perl, make, GCC and G++, tar, xz, pkg-config, CMake, rustup, taskset, file, GNU readelf and Bubblewrap. The build shell needs unprivileged user namespaces, a merged `/usr` layout, and `/etc/alternatives`. The host's Bubblewrap command and the ARM64 helper are separate executables. The local release preparation, caches and two build trees used about 26 GiB. Leave additional room for temporary files and linking.

Select four available logical CPUs. The example uses 4 through 7. The preparation step downloads public dependencies. The isolated release build runs offline.

```sh
umask 077
export NATIVE_CPUS=4-7
taskset -c "$NATIVE_CPUS" bash prepare.sh >prepare.log 2>&1
taskset -c "$NATIVE_CPUS" bash isolated.sh check >isolate-setup.log 2>&1
bash remap-release.sh >remap.log 2>&1
python3 verify-remap.py
```

Stop if any command fails. After an interrupted compile, check for active compilers, inspect `remap.log`, and run the last two commands again using the same private directory. To verify an existing release independently, run `bash isolated.sh verify` and `python3 verify-remap.py`.

Use only the matching pair under `remap/target/aarch64-unknown-linux-musl/release/`. The guest places `codex` at `runtime/bin/codex` and `bwrap` at `runtime/codex-resources/bwrap`. Rebuild the CLI after any change to the helper because its SHA-256 is embedded in the CLI. Keep the executable bytes intact. The verification checks ARM64 architecture, static linking, stripping, the matching helper digest, the goal command and local path markers. Compare the outputs with the guest pins before packaging. Verify the packaged pair in a browser.

## Inputs and isolation

The fork's Cargo.lock lists 182 local workspace versions as 0.0.0 while the manifest declares 0.174.0. A second checkout takes the exact version correction in `workspace-versions.patch`. `check-lock.py` verifies both SHA-256 digests and rejects changes outside the 182 version records. The Python launcher stays at the pinned commit.

The browser build applies `typed-queue.patch` in that second checkout. At the regular prompt, qcodex processes up to 16 queued printable keys before a pending screen update. It still handles each key in order. The conversation redraws on the scheduled frame. The existing routing for cursor keys, selection, menus, commands, interrupts and bracketed paste stays in place. The list of active shortcuts is computed once per key while checking transcript bindings.

This change covers the Rust terminal input stream, application loop and transcript handler. The recipe verifies the patch and all three source files by SHA-256. Terminal (ARM64) uses its own unchanged guest disk.

Run the event stream tests with `cargo test -p codex-tui --lib tui::event_stream::tests` in a native development checkout under `lock-audit/codex-rs`. After cross-compiling, check the browser terminal with fast typing, Backspace, cursor keys, Ctrl+U, Ctrl+C, single-line and multiline paste, and a return to Bash with `/quit`.

Rust 1.99.1 targets `aarch64-unknown-linux-musl`. Cargo uses the release profile, four jobs, stripped symbols, zero debug info and a locked dependency graph. The linker is Bootlin aarch64 musl GCC. C dependencies use Zig 0.14.0, static libcap 2.75 and OpenSSL 3.6.4. `musl-tools.sh` adapts the fork's [musl build script](https://github.com/CC-David-CC/codex/blob/24deab8113c9e5a2ef5d57220731e29d87209405/.github/scripts/install-musl-build-tools.sh) for the local cross compiler, static target and verified libcap tarball. The V8 binding uses the exact source tree from Cargo.lock without engine submodules. Its prebuilt archive and bindings are checked against the pinned repository's `third_party/v8` manifest. The default CLI does not load a separate V8 runtime.

The isolated build mounts source and toolchains read-only and rebuilds C libraries from verified tarballs. A cleared environment, generic build user, fixed paths below `/build` and Rust's path remapping to `/src/qcodex` keep the host's private directory out of the guest. `compile.sh` is an internal step. Run it only through the isolated build. The original preparation used a seeded Cargo cache. Independent cold-start reproducibility has not been established.

## Repeating the release

The original OpenSSL build recorded its build time. Repeats pin that time to 1797548154 with `SOURCE_DATE_EPOCH`. The finished binary contains generic isolated build paths and remapped source labels. The guest disk and browser bundle have separate checks. Verify every output hash before publishing a new edition.

## Native notices

Generate a plain UTF-8 runtime notice file in the private build directory. Review it before serving it as plain text. Keep Cargo metadata, logs, guest disks, executables and generated notice files out of Git.

```sh
(
  set -eu
  source env.sh
  cd lock-audit/codex-rs
  cargo metadata --locked --offline --format-version=1 --filter-platform "$TARGET" >"$A/metadata.json"
  cargo tree --locked --offline -p codex-cli --target "$TARGET" --prefix none --edges normal >"$A/runtime-tree.log"
)
python3 inventory.py
python3 notices.py >QCODEX-NOTICES.txt
python3 supplement.py >QCODEX-NOTICES-SUPPLEMENT.txt
sha256sum QCODEX-NOTICES.txt QCODEX-NOTICES-SUPPLEMENT.txt
```

The index includes Codex, Ratatui, WezTerm, [vendored Bubblewrap](https://github.com/CC-David-CC/codex/tree/24deab8113c9e5a2ef5d57220731e29d87209405/codex-rs/vendor/bubblewrap), libcap, OpenSSL, Rust, musl and the target's normal Cargo dependency graph plus the helper. Each package points to its source. Content identifiers link repeated texts to one copy. If an archive omits its own license file, the index marks the use of a sibling at the same source revision or the manifest's declared standard license. Those entries need separate review. The inventory describes the build inputs, including some code that the linker can remove. Browser and Alpine package notices are tracked separately.
