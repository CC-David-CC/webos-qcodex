# Qcodex ARM64 guest

The Qcodex app runs its own Linux image in the browser. The image extends the verified Terminal (ARM64) Alpine disk. The two apps share browser code and keep separate guest disks.

## Build the guest

For this edition, follow the [native ARM64 build](native/README.md) using the same 0.179.0 source for the launcher and CLI. Verify the CLI against `binary.sha256` in `guest-lock.json` and the finished disk against `disk.sha256`. Keep the original Terminal (ARM64) guest disk as the base.

Use a Linux x86-64 build host with Python 3.12 or newer, Node.js 24, curl and dpkg-deb. The image builder extracts the pinned Ubuntu erofs-utils 1.9.1-1 package in a temporary directory. It requires no system installation. You can pass the same extracted executable with `--mkfs`. The builder checks its SHA-256.

Start with the `linux.erofs` from Terminal (ARM64) identified by `guest-lock.json`. That app's `prepare-runtime.mjs` can recreate the base. Supply the exact Qcodex launcher directory, the browser wrapper script, the ARM64 bwrap companion, and a separately built ARM64 Codex executable with its release SHA-256. Run from the directory containing this guide.

```sh
python3 -B prepare-guest.py \
  --base "$ARM64_DISK" --qcodex "$QCODEX_LAUNCHER" \
  --wrapper "$QCODEX_WRAPPER" --bwrap "$BWRAP" \
  --native "$CODEX" --native-sha256 "$CODEX_SHA256" \
  --cache "$BUILD_CACHE" --output "$NEW_OUTPUT_DIRECTORY"
```

The output directory must be new. It contains `linux.erofs` and `guest-receipt.json`. The receipt includes each injected destination, mode, digest, size, package version and final disk digest. Use `--expected` followed by the disk SHA-256 for a reproducibility check. Build outputs and caches stay outside the source tree.

The first build downloads missing pinned inputs. Reuse the cache with `--offline` to prevent downloads. The builder verifies every digest. The guest verifies the ARM64 package signatures with its own Alpine keys before an offline installation. The lock records the main and community index digests used to resolve the Alpine v3.24 packages, along with package license, aports origin and source commit. Preserve the cached packages for future builds because mirrors may retire older versions.

For package and Python checks only, replace the native executable arguments with `--bootstrap`. The resulting test image omits the native CLI. A build without extras must match the bootstrap digest in the lock. The optional `--extras` file is a JSON array. Each entry supplies a regular file named by `source` relative to the manifest, a guest `path` below `/usr/local/lib/qcodex/` or `/usr/local/bin/`, a `mode` string of `0644` or `0755`, a byte count in `bytes`, and the exact `sha256`. The builder rejects conflicting destinations. Include only distributable program files. Never include credentials, home directories, local history or private data.

## Check an upgrade

Use the same fork revision for the launcher, CLI and Bubblewrap helper. The 0.179.0 fork already includes the typing changes. Start with clean checkouts and skip the old input and workspace patches. Confirm the three launcher hashes, wrapper, helper and CLI in `guest-lock.json` before assembling the viewer. Build the image a second time with `--offline --expected "$DISK_SHA256"` and a new output directory. Compare the two receipts and the two disk digests.

Record the fork commit in `../runtime-lock.json` under `cli`. The disk byte count and SHA-256 must match in both locks. Record the two notice digests and byte counts in the runtime lock. Keep the guest recipe, locks and app pin together in review. A change to the browser package or signed broker also needs its own tests.

Use the [native conversation checks](https://github.com/CC-David-CC/codex/tree/a45bf2301525ef0082872c6338d8f2b9b9cf011c/qcodex/tests/conversation) with a local service. Then test the finished Linux image in Chromium. Start a goal with two identical file names in different folders, then another with two places named Portland. Each should ask once and wait. Check for zero extra model calls while waiting, including after a restart. Reply with a full path or a full place name and verify the selected target. A restored conversation can explain the pending question. It cannot reopen a file, restore a choice or restart a goal on its own.

## Assemble the WebOS viewer

Use the [native build and notices recipe](native/README.md) to build and verify the matching pair and create `QCODEX-NOTICES.txt` and `QCODEX-NOTICES-SUPPLEMENT.txt`. Put both files, `linux.erofs` and the exact unkernel archive named `unkernel.tgz` in one private input directory. Add `--qcodex-inputs DIRECTORY` to the viewer build with `--terminal account-home`. The builder checks both locks, the image, the notices and the archive before registering the app.

The viewer serves the native notices, unkernel notices, `guest-lock.json` and `source.json` beside the disk in `assets/qcodex/<disk SHA-256>/`. Each Alpine package entry includes its license and a source reference. Use `https://gitlab.alpinelinux.org/alpine/aports/-/tree/<commit>/<repo>/<origin>` with the values in the entry to find the build recipe and source archive references.

## Disk editions and caching

The kernel reads the Linux image in 512 KiB blocks, matching the verified pieces. Files and chat history use separate writable mounts. To check both, create a temporary file under `Documents` from Bash while the app is loading. Confirm its contents in Files. Start qcodex, leave with `/exit`, append a line in Bash and read it through both interfaces. Keep the file until both reads match.

On one simulated cold connection with immutable caching at 50 Mbps and 60 ms latency, Bash was ready in 7.0 seconds and qcodex in 56.6 seconds. At 20 Mbps and 80 ms they took 11.9 and 97.0 seconds. The previous read size gave 61.3 and 102.9 seconds for qcodex. Reading whole pieces transferred about 3 MB more on each link and can use more memory early in startup. These single trials used sandboxed Chromium and a local test service. Measure on the intended device before setting a performance target.

WebOS keeps the ordinary Terminal (ARM64) image and runtime unchanged. The [parent builder](https://github.com/CC-David-CC/WebOS/blob/60c8071a6887764bcfa5022b7fec1ba3526f8e92/scripts/build_qcodex.mjs) checks the archive and original browser driver, then adapts the four disk reads in the pinned qcodex worker. `public-disk.mjs` serves just that worker's read-only Linux image. The regular Files, history, terminal, account and model bridges still use their own paths. There is no site-wide fetch hook or offline worker.

The disk SHA-256 selects its directory. The builder compresses independent 512 KiB blocks and emits `parts.json`. Each row gives the compressed SHA-256, compressed size and uncompressed SHA-256. Each file in `parts/` has its compressed digest as its name. The browser requests only needed pieces without credentials, checks both hashes and lengths and retries a bad cache entry once from the origin. A second failure stops the read. A browser without gzip streaming can read and verify original disk ranges instead.

After a disk change rebuild the disk, locks, runtime and viewer together. Never replace any bytes under an existing piece name. Before switching, follow [the WebOS edition checklist](https://github.com/CC-David-CC/WebOS/blob/60c8071a6887764bcfa5022b7fec1ba3526f8e92/deploy/PUBLIC-APP-CACHE.md). Recheck both a fresh profile and a full browser restart. The prompt, Files write, receipt and resume must work even with an empty or evicted cache. A new unkernel version requires reviewing the adapter and updating its pinned input hash.

## Test the interactive prompt without an account

Run the following from `apps/qcodex` after building the viewer. Set `RUNTIME` to the packaged `assets/qcodex/<disk SHA-256>` directory. Install Playwright for Python and Chromium. The composer test uses the same xterm package as the viewer. If its dependencies are installed elsewhere, point `XTERM_ROOT` to the installed `@xterm/xterm` directory.

```sh
python3 -B tests/history-browser.py --runtime "$RUNTIME" --disk "$RUNTIME/linux.erofs"
python3 -B tests/history-browser.py --runtime "$RUNTIME" --disk "$RUNTIME/linux.erofs" --composer
```

The first test opens one saved conversation at a time. The second starts the interactive CLI, types a line, checks how often the visible text advances and tries cursor editing, accented letters, bracketed paste and a quick `/quit` followed by Enter. Both use a synthetic account and local files. Playwright blocks outside requests. A model call fails the composer test.

At the prompt, WebOS uses xterm’s bracketed paste markers. The guest disables timing-based paste detection so fast typing stays ordinary keyboard input. Never treat a series of typed characters as a pasted block in the terminal bridge.

## Runtime layout

- `/usr/local/bin/qcodex` starts the browser-specific wrapper. Its Python modules and model catalog are in `/usr/local/lib/qcodex/launcher/`.
- `/usr/local/lib/qcodex/runtime/bin/codex` is the supplied native CLI. The companion is in `runtime/codex-resources/bwrap`.
- `/workspace` is the signed-in user's entire WebOS Files drive. Starting in `/workspace/Documents/project1` sets the working directory. It does not confine commands to that folder. The mount checks file versions to prevent overwriting an external change after a guest read.
- `/opt/webos-qcodex-home/sessions` contains the guest's new chats and the saved chat selected with `qcodex resume`. The host stores these native records separately from Files. All other local state, including `/tmp`, ends with this instance.
- The guest includes Python 3.14 with precompiled standard-library modules, Bash, ripgrep, Git and the original terminal tools. It starts without an external network backend.
