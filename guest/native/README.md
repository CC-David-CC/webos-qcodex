# Build the native ARM64 qcodex pair

The [pinned fork](https://github.com/CC-David-CC/codex/tree/a45bf2301525ef0082872c6338d8f2b9b9cf011c) provides the interactive Rust CLI with goals and its [Bubblewrap helper](https://github.com/CC-David-CC/codex/tree/a45bf2301525ef0082872c6338d8f2b9b9cf011c/codex-rs/bwrap). The Rust CLI and Python launcher both report 0.179.0. The browser guest image and account bridge have separate build and runtime checks.

## Build

Use a fresh private copy of this directory outside the checkout. On an x86-64 Linux host, install Bash, Git, curl, Python 3.11 or newer, Perl, make, GCC and G++, tar, xz, pkg-config, CMake, rustup, taskset, file, GNU readelf and Bubblewrap. The build shell needs unprivileged user namespaces, a merged `/usr` layout, and `/etc/alternatives`. The host's Bubblewrap command and the ARM64 helper are separate executables. The local release preparation, caches and two build trees used about 26 GiB. Leave additional room for temporary files and linking.

For an unpublished review build, set `QCODEX_NATIVE_REPO` to the `file:///` URL of the local Codex repository containing `webos/179-goal-terminal-usage`. Preparation checks the complete commit ID before compiling.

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

Both checkouts use the same Git revision and identical Cargo.lock bytes. The WebOS input changes are part of the fork. The build checks the commit, both clean trees and both lock digests. When advancing the pin, update the commit in `prepare.sh`, `verify.sh`, `inventory.py` and `notices.py`. Review the dependency graph before changing the lock or notice checks.

At the regular WebOS prompt, the terminal can consume a short group of printable keys before the next scheduled draw. It still applies the keys in order and gives control keys, selection, shortcuts, menus and pasted text their existing behavior. Terminal (ARM64) has its own guest image.

Run the event stream tests with `cargo test -p codex-tui --lib tui::event_stream::tests` in a native development checkout under `lock-audit/codex-rs`. After cross-compiling, check the browser terminal with fast typing, Backspace, cursor keys, Ctrl+U, Ctrl+C, single-line and multiline paste, and a return to Bash with `/quit`.

Rust 1.99.1 targets `aarch64-unknown-linux-musl`. Cargo uses the release profile, four jobs, stripped symbols, zero debug info and a locked dependency graph. The linker is Bootlin aarch64 musl GCC. C dependencies use Zig 0.14.0, static libcap 2.75 and OpenSSL 3.6.4. `musl-tools.sh` adapts the fork's [musl build script](https://github.com/CC-David-CC/codex/blob/a45bf2301525ef0082872c6338d8f2b9b9cf011c/.github/scripts/install-musl-build-tools.sh) for the local cross compiler, static target and verified libcap tarball. The V8 binding uses the exact source tree from Cargo.lock without engine submodules. Its prebuilt archive and bindings are checked against the pinned repository's `third_party/v8` manifest. The default CLI does not load a separate V8 runtime.

The isolated build mounts source and toolchains read-only and rebuilds C libraries from verified tarballs. A cleared environment, generic build user, fixed paths below `/build` and Rust's path remapping to `/src/qcodex` keep the host's private directory out of the guest. `compile.sh` is an internal step. Run it only through the isolated build. Preparation fetches the complete locked workspace. A target-only fetch can omit archives used by the offline build, including `atomic_refcell 0.1.14`. The first isolated run copies the V8 manifest, static archive and bindings into its scratch directory. Each run verifies the copies against the source pin. Start with a fresh private directory when the native inputs change.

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

The index includes Codex, Ratatui, WezTerm, [vendored Bubblewrap](https://github.com/CC-David-CC/codex/tree/a45bf2301525ef0082872c6338d8f2b9b9cf011c/codex-rs/vendor/bubblewrap), libcap, OpenSSL, Rust, musl and the target's normal Cargo dependency graph plus the helper. Each package points to its source. Content identifiers link repeated texts to one copy. If an archive omits its own license file, the index marks the use of a sibling at the same source revision or the manifest's declared standard license. Those entries need separate review. The inventory describes the build inputs, including some code that the linker can remove. Browser and Alpine package notices are tracked separately.
