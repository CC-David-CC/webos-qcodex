# Browser QCodex 0.179.0 and the signed service

## Check a saved WordCraft document

On 21 December 2026 [ksu.codes](https://ksu.codes/) viewer `91fb2f8d9600` updated the [WordCraft engine](https://github.com/CC-David-CC/wordcraft/tree/f55f762561cdc9efe24d5d7d2dcd27eff6d5cbf7) in [WebOS](https://github.com/CC-David-CC/WebOS/commit/c3b35415d26e7ba35bc918e69b18cafed5cfe88b). The [browser client](https://github.com/CC-David-CC/webos-qcodex/tree/a17d08e9e452b0e14d689216e13a00fb0c6158282cc0d936e3d83180ad3d24f8), ARM64 guest and signed service stayed the same. The nine-editor menu still offers 45 functions when only WordCraft is added, including all 20 WordCraft tools.

Use a fresh filename. Try this in a browser chat.

> /goal Create a WordCraft document with “Team Update” as a bold Heading 1 title. Add “12 orders shipped on Monday.” and “3 orders remain.” as separate plain paragraphs. Save as Documents/Team Update.docx. Never overwrite an existing file. Reopen the saved copy, select the title and then the last paragraph, and tell me the style and bold setting of each.

The [WordCraft guide](https://github.com/CC-David-CC/wordcraft/blob/ae74dc249cd313dd1699bd5ada171423672e31ba/docs/browser-qcodex-179.md) shows how to check the current agent selection. Call `mcp__wordcraft__select_text` and then `mcp__wordcraft__execute` with `{"command":"format.state","params":{}}`. Repeat for the other selection. In a signed Qwen4 test on R730, the heading returned `Heading1` and bold. The last paragraph returned `Normal` and plain. Two fresh browsers reopened the same bytes. LibreOffice and python-docx independently confirmed the file.

The test also asked the model to use only WordCraft tools. It made 17 WordCraft calls, opened the copy with `mcp__files__open_document` and ran two read-only shell checks. The saved file passed. The model missed the tools-only instruction. The goal took 1,029.67 seconds and 57,341 CC for 21 requests including the title.

## Save a named copy in a fresh goal

[ksu.codes](https://ksu.codes/) · viewer `d78b3f5937ca` · [client source](https://github.com/CC-David-CC/webos-qcodex/tree/a17d08e9e452b0e14d689216e13a00fb0c6158282cc0d936e3d83180ad3d24f8) · [WebOS pin](https://github.com/CC-David-CC/WebOS/blob/b12339ab1fb5fcc5c516cd336b260c5f9b25ed89/component-sources.json)

Upload a simple SVG made of rectangles in **Files → Documents**. Start a fresh chat in browser QCodex. For example, if the file is called `Flag.svg` and the destination name is free, try this request.

> `/goal In VectorCraft mirror /workspace/Documents/Flag.svg horizontally into a new copy named FlagCopy.svg in the same folder. Keep the source unchanged. Use the editor tools only and report the saved name and image dimensions. Leave the result open.`

Check that the editor opens, QCodex reports the dimensions, the goal finishes and Files shows both files. For a PNG, use PhotoCraft with a different pair of PNG names. The two apps share the operation name `flip_copy`. Their full model names are `mcp__vectorcraft__flip_copy` and `mcp__photocraft__flip_copy`.

On `ef3230fe1e92`, Qwen4 on R730 saved a valid copy through each editor. The SVG run also listed the two files and read 300 bytes from the copy through the terminal. A PNG attempt took too long to start the copy and wrote nothing. In the successful PNG run, QCodex followed the copy with three unavailable reads and two terminal commands despite an editor-only instruction. A fresh login reopened each pair without a model request. We compared the original bytes, all 6,144 PNG pixels and all 16,000 positions in the SVG fixture. This covers a horizontal mirror of these inputs. Complex SVG editing needs separate checks.

On `d78b3f5937ca` each signed Qwen4 chat used only the editor’s `flip_copy` and `goals__update_goal`. PhotoCraft mirrored a 96 by 64 PNG. VectorCraft mirrored a 160 by 100 SVG made of four rectangles. A fresh browser reopened each pair without another model call. The source files stayed byte-identical and the independent checks matched all 6,144 pixels and 16,000 SVG sample positions.

| Signed goal | Earlier requests | New requests | Earlier reply time | New reply time | Earlier CC | New CC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| PhotoCraft | 10 | 4 | 312.53 seconds | 105.30 seconds | 14,655 | 4,929 |
| VectorCraft | 5 | 4 | 135.24 seconds | 143.84 seconds | 6,448 | 9,409 |

Each row compares one saved result per build on R730. Requests include title generation. PhotoCraft reused 12,439 prompt tokens on both first turns. VectorCraft’s earlier first turn reused 8,566 tokens. The later one started cold. The filenames and instructions also varied. These examples show which calls the model made and how much each run cost. They cannot predict a typical speedup.

One free reopen per editor recorded a background HTTP 403 while signing out, after the files passed inspection. Two additional readbacks opened the SVG correctly but timed out waiting for a quiet browser. All sessions signed out with no model work pending. Keep file checks and sign-out checks separate.

Earlier viewer `68b3a3382c01` could reject a correctly named copy at the start of a goal. The browser now recognizes “into a new copy named” and checks the current native goal, turn and file names together. Regression tests include mismatched turns, ambiguous names and changed goals. The editor builds and the tool menu stayed the same.

Run `node --test tests/file-answers.test.mjs tests/photocraft-mcp.integration.mjs tests/photo-editor-mcp.integration.mjs` with the matching WebOS dependencies. The [menu checks](#quick-check-without-inference) test selection separately.

## Signed nine-editor menu on 21 December 2026

[ksu.codes](https://ksu.codes/) · viewer `68b3a3382c01` · ARM64 QCodex 0.179.0 · [client source](https://github.com/CC-David-CC/webos-qcodex/tree/1e02122944d0be52568eac90230e95078f833d7c6c116ea99db30b36ea5e180b)

Name the editor you want. An ordinary chat starts with 25 functions. Ask for **every app and tool** to compare the entire directory. The two-page signed check used `mcp__catalog__app_index` with the small menu. It matched all 184 entries, in pages of 105 and 79, and answered correctly. Four requests including the title cost 9,862 CC.

Of 182 launchers, 11 offered tools. Nine editors provided 266 functions. Files and Weather supplied three more. The two services, Desktop and Catalog, supplied nine. That makes 278 registered functions in 13 groups. The QCodex terminal contributes another 13.

| Request example | App and service functions | Including the terminal |
| --- | ---: | ---: |
| Ordinary chat | 12 | 25 |
| Use WordCraft | 32 | 45 |
| Use GridCraft | 35 | 48 |
| Use DeckCraft | 39 | 52 |
| Use PdfCraft | 162 | 175 |
| Use SolidCraft | 20 | 33 |
| Use PhotoCraft | 39 | 52 |
| Use VectorCraft | 13 | 26 |
| Name one drawing editor without a file extension | 17 | 30 |
| Ask about a DXF | 22 | 35 |
| Use WordCraft and GridCraft | 55 | 68 |
| Compare every app and tool | 278 | 291 |

These are menu sizes for specific prompts. A follow-up can keep an earlier selection. Including `.dxf` can load both drawing providers. Choose a provider by its complete name, for example `mcp__opencadstudio__inspect_drawing`. The same short name in CADCraft targets a different editor. A menu lists available operations. Each operation still checks the document and access at execution time.

### Reusing the 291-function menu

Two questions in the same browser chat compared the counts, the two `flip_copy` functions and eight editor save commands. A new browser process asked for the two `inspect_drawing` functions in a fresh chat. The answers were correct. During the first question the model also called `mcp__catalog__find_tools` once despite a request to use only the supplied menu. It read the directory without opening or changing any files. The strict no-call check therefore failed. The ordered tool declarations had the same digest in all four model requests.

| Full menu on R730 | Prompt tokens | Reused | New | Prompt time | Generation | Checkpoint save | Worker total | Browser turn |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| First question, initial request | 77,041 | 0 | 77,041 | 383.64 s | 16.00 s | 33.64 s | 433.3 s | Included below |
| First question, directory result | 79,806 | 77,386 | 2,420 | 13.92 s | 17.71 s | 35.35 s | 67.1 s | 526.3 s |
| Second question in the same chat | 80,259 | 80,182 | 77 | 1.61 s | 8.87 s | 34.64 s | 45.2 s | 56.6 s |
| New chat in a fresh browser | 77,021 | 73,321 | 3,700 | 20.80 s | 5.91 s | 32.54 s | 59.3 s | 81.4 s |

Both full-menu questions in one chat cost 51,732 CC across 4 requests. The separate chat cost 2,595 CC across 2 requests. These totals include generated titles. The timing rows omit titles. The first browser turn spans the first two requests and its title. Browser turns include the user-visible wait. The worker saves state at the end of the request. Cache hits depend on the token prefix, worker and account. They can include earlier conversation text as well as definitions.

### Quick check without inference

From the repository root run `python3 -IB -m unittest discover -s tests -p test_catalog_profile.py` with Node on the path. The test uses the guest’s own request serializer with synthetic definitions. It covers word and file hints, switching among nine editors, tool loading, adding a tool and preserving the same definitions on a follow-up. Run `node --test tests/catalog-mcp.test.mjs tests/app-connector.test.mjs` for the directory and shared connection. These checks do not measure model decisions or file persistence.

## When two inspections arrive together

QCodex can request more than one inspection in the same turn. Each terminal runs those requests in arrival order for the same app. A lookup can wait if the installed MCP tool describes a read within the app and the active command is also a read. The browser still checks each call and its original document. Up to three lookups may wait for up to 12 seconds within their normal time limit.

A write that overlaps a command returns a busy response. If the document changes, the connection closes or the preceding result cannot be confirmed, check the linked document again before continuing. A queued lookup cannot move to the newly focused window. Each result has its own call ID.

## Earlier five-editor check on 21 December 2026

[ksu.codes](https://ksu.codes/) · browser QCodex 0.179.0 · viewer `daa756588e8b`

The signed client asked `mcp__catalog__app_index` for two pages on the same account. All 184 entries matched the signed launcher list and tool registry. There were 182 launchable apps and two services. Seven apps supplied tools. The other launchers offered no editing commands in this profile.

A second check searched all 240 registered functions, inspected the GridCraft `read_range` schema, compared two editors and loaded the full menu. QCodex identified the save or save-copy command for each of the five editors. The requests exposed 25, 48, 68 and 253 functions as the tasks changed. Each total includes 13 terminal functions.

### What reusing a menu saves

The R730 test worker read 74,631 prompt tokens in 368.7 seconds on its first full-menu call. Its next request reused 74,973 of 75,041 tokens, including earlier conversation text. Prompt processing took 2.8 seconds. The entire second request took 75.7 seconds, including generation and a 34.9-second checkpoint save.

A fresh chat on the same worker and account reused 67,736 of 70,845 tokens with identical tool definitions. One later PdfCraft call spent 32.6 of its 35.8 seconds saving state. Keep the menu focused for normal work. A full comparison remains useful when you need to choose between apps. These measurements describe individual Qwen4 requests and depend on worker placement and prior context.

The two-page check settled at 9,301 CC across four requests. The separate five-turn comparison settled at 79,521 CC across ten requests. Both totals include the chat title. We checked tool declarations and sample calls, with no claim that all 240 functions have run end to end.

## How the five-editor profile selected tools

This branch uses [native ARM64 revision a45bf230](https://github.com/CC-David-CC/codex/commit/a45bf2301525ef0082872c6338d8f2b9b9cf011c). The guest waits for final usage before completing a goal. A scripted pause and restart with a delayed terminal response recorded 40 tokens before resume and 80 after completion. The regression uses a 2.5 second delay and zero-cost synthetic turns.

The five-editor profile registers **240 app functions across nine namespaces**. The model also sees 13 native terminal functions. A terminal connects to one editor at a time. Asking about several editors does not attach them.

| Request in the five-editor profile | App functions offered | Total including terminal functions |
| --- | ---: | ---: |
| Ordinary chat | 12 | 25 |
| WordCraft | 32 | 45 |
| GridCraft | 35 | 48 |
| DeckCraft | 39 | 52 |
| PdfCraft | 162 | 175 |
| SolidCraft | 20 | 33 |
| WordCraft and GridCraft | 55 | 68 |
| All five editors | 240 | 253 |

The common twelve are five Desktop tools, two Files tools, one Weather tool and four catalog tools. The complete registry can differ by deployment. The isolated browser profile listed 161 launchable apps and two services. Some apps can be opened but have no callable functions.

| Function | What it returns |
| --- | --- |
| `mcp__catalog__app_index` | Launchable apps and services, including entries with no tools |
| `mcp__catalog__find_tools` | Matching fully qualified function names and optional short summaries |
| `mcp__catalog__describe_tool` | The provider’s exact definition, including its input schema |
| `mcp__catalog__load_apps` | A confirmed preference for subsequent requests in this task |

Use `scope` of `named` with an `apps` list of IDs, `all` for every callable group that can fit together, `reference` for read-only definitions or `index` for a compact listing. Follow each returned `next` offset until `complete`. For a fragmented definition, concatenate the returned text in offset order and parse it as JSON. Search and description work even when an editor is absent from the current model request.

[The connector](../app-connector.mjs) shares a directory and config only for identical app and schema sets on the same desktop session. Each guest uses [one private loopback listener](../app-transport.mjs) for all its MCP namespaces. Its host command routes, call receipts, selections, editor links and cancellation state are bound to that terminal. Different terminals can use the same call ID without sharing a result. Files belong to the account. Workspace separation does not create a separate filesystem.

[The profile](../catalog-profile.mjs) selects whole groups before the guest signs the request. The browser registers the providers locally at startup. The changing menu reduces what travels to the model. A signed request can contain up to 1,024 functions including native tools. The directory indexes up to 32,768 app functions plus the four directory functions, with up to 256 per provider. The server also checks each provider and tool against its own approved registry. Adding a provider requires registering it there and including its trusted app adapter in the browser.

The profile budgets the menu using an estimate of three bytes per token against the 320,000-token compaction point. Model formatting, language, history, images and the actual tokenizer affect capacity. A broad request that exceeds either budget falls back to a read-only reference with complete schemas, descriptions or names, in that order of preference. If the names do not fit, the response directs the model to page through the directory. The server still applies the model’s context and credit checks.

### Reproducing the smaller checks

Run `node --test tests/app-connector.test.mjs tests/catalog-mcp.test.mjs tests/app-mcp.test.mjs` and `python3 -m unittest discover -s tests -p test_app_transport.py` from this checkout. The tests use synthetic inputs and no paid model. The connector test pairs four terminals with four app targets in two workspaces. It closes one during a command and checks that a neighbor continues. See [the profile tests](../tests/test_catalog_profile.py) for prompt selection and [the signed relay tests](../tests/test_catalog_relay.py) for the server’s catalog names.

A separate Chromium check used the ARM64 client with 100 synthetic providers of 20 functions each. It verified all 2,000 definitions in the read-only reference, including numeric constraints, and a return to the compact menu. This measures directory coverage. It does not qualify 100 integrated editors or permit 2,000 simultaneous callable definitions.

Two isolated Chromium runs mounted two native ARM64 terminals on one signed-in test desktop. The first used one workspace. The second used two. The scripted provider deliberately reused the same call IDs on both terminals. WordCraft opened a draft, entered a phrase and read it back. GridCraft entered different text in B3. After the WordCraft terminal closed, GridCraft read the exact value using the one-cell range spelling. Each run had two stored chat threads, six editor calls, two final answers and two automatic titles. Ten requests matched ten zero-cost receipts. These checks exercised real app windows and a disposable PostgreSQL database with scripted replies.

### Large streamed responses

A provider can repeat every tool definition in the opening, in-progress and final response events. With these five editors, a synthetic replay of the signed menu produced a final event of about 200 KB. The previous 64 KiB event limit rejected the stream before any editor could confirm a call. This revision processes large response envelopes within the 32 MiB stream limit and keeps a separate limit on each call. The provider ID, namespace, arguments, final completion and one-use checks still have to match. The client never adds a function from echoed metadata.

Run `node --test tests/app-mcp.test.mjs tests/bridge.test.mjs`. The checks include fragmented UTF-8, a large repeated menu, missing confirmations, changed arguments, replay and the cumulative byte limit. A live save still requires checking the stored file.

## 21 December 2026 editor changes

- WordCraft accepts `Documents/Example.docx` as shown in Files and `/workspace/Documents/Example.docx` as shown in the guest. The browser expands the first spelling only after matching the exact provider call. Both go through the normal account, path, window and revision checks. The old draft remains available when an existing name stops a save. Choose a fresh name and ask again.
- The browser saves the fixed search and summary settings in the disposable guest home. A fresh ARM64 session showed **No warnings** on F2. A modified or older profile retains the explicit launch options when those settings differ. A saved model selection can still require its own temporary command-line settings. The native launcher and disk are unchanged.
- The PdfCraft test writer reads the revision just like the production writer. The change affects tests only.

The 0.179.0 browser tests used a scripted provider. In two fresh browser processes, a late completion preserved a confirmed pause, blank Enter and `/goal` stayed idle and `/goal resume` continued once. A desktop viewport and a 390-pixel touch viewport each exercised all 20 WordCraft tools with the packaged editor, temporary storage and independent DOCX checks. A delayed startup of 132 seconds kept keyboard focus in another field. The 302 JavaScript tests and 97 WordCraft checks passed. The 110 Python tests passed on both PostgreSQL 16 and 18. A physical phone and a signed retest of these changes are still pending.

- A verified PdfCraft save-copy result can open that same copy when the source, link and stored file revision are still current. The original document stays open. Changed versions require a fresh selection.
- GridCraft accepts both `B3` and `B3:B3` for a one-cell read after the request and workbook match. The pinned sheet writer receives `B3`.
- DeckCraft recognizes a save that AutoSave has already completed for the same draft and file revision. It checks the stored revision before confirming success.

## Start a session

Sign in to WebOS. Choose **Apps → Programming → qcodex**, select the starting model and choose **Open terminal**. Bash opens while Python and QCodex load. Try `pwd` or `ls`. Run `qcodex` when ready. An early launch returns to Bash. Use `/model` and check the footer before sending a request. The [model menu](../models.mjs) starts on Qwen4 49 by default. The R730 and NemoChonk options accept text only.

**Commands run automatically** and can read, overwrite or delete account files anywhere in `/workspace`. Use a disposable copy. Shell output, file contents and images can reach the model and saved chat. Opening Bash is free. Replies, goal steps and automatic titles can each cost credits. Select **CC** to review charges, including completed work on interrupted requests.

## Work in a document

> /goal Create Documents/Trial Report.docx in WordCraft with a bold heading “Trial Report” and two paragraphs saying “12 orders shipped” and “3 orders remain”. If the name is taken, ask me for another. Save, reopen and check the text and formatting.

Use **Apps** to check the filename, window and access. For an existing copy choose **Edit together**. Keep the original tab open on a slow launch. After 90 seconds the status can still show WordCraft loading in the same window. **View** goes to the editor. **Back to qcodex** returns on a small screen.

> Read the linked document. While I add a note at the end, change only “3 orders remain” to “4 orders remain”. Keep my note and the heading, save this copy once and read it back.

Type the note in WordCraft. If a selection goes stale, ask for a fresh read and selection. A document list alone cannot refresh the cursor. Check **Files → Documents** and reopen the saved copy. When a save is uncertain, inspect the file before retrying. **×** on the link bar or `/exit` disconnects the editor. Bash retains Files access.

## Resume a chat or a goal

- Use `/goal pause`, wait for the conversation to save, then `/exit`. Run `qcodex resume` in Bash for this folder, `qcodex resume --all` for other folders, or choose **Manage saved chats**.
- **Use saved model and reasoning on resume** restores the chat’s settings. If unavailable, choose a starting model and clear the checkbox. Check `/model` again. A new chat uses its starting settings.
- `/goal` shows status. `/goal resume` continues a paused goal. `/goal edit` changes the objective and `/goal clear` removes it. A saved file or place question needs a fresh answer. Use the exact path or label if the list is gone.

## Earlier profile on 20 December 2026

**20 December 2026** · [Browser source de18716d](https://github.com/CC-David-CC/webos-qcodex/tree/de18716d6ec49d66dcc00c91184d7ac40e89d58c1914970efd3f06015f979597) · [WebOS pins](https://github.com/CC-David-CC/WebOS/blob/12f69a08059add02c2d55c896c86af15d8858b2f/component-sources.json) · [Native ARM64 source 3e0f7999](https://github.com/CC-David-CC/codex/tree/3e0f7999a06db1dc2715f9eb9032b3a161c477c0)

Signed viewer `e0108600` offered **28 app functions** plus 13 CLI tools. The relay catalog for that source review contained **274 app functions across 12 namespaces**, including those 28. The additional editor providers were under isolated review. Discovery and successful execution are separate checks.

| Signed namespace | Count | Functions |
| --- | --- | --- |
| `mcp__desktop` | 5 | `list_apps`, `list_windows`, `launch_app`, `focus_window`, `arrange_window` |
| `mcp__files` | 2 | `open_document`, `convert_audio` |
| `mcp__weather` | 1 | `forecast` |
| `mcp__wordcraft` | 20 | [Full list](../server/wordcraft_catalog.py), including `get_text`, `select_text`, `type_text`, `inspect_document` and `save_document` |

Additional review namespaces were `mcp__gridcraft` (23), `mcp__deckcraft` (27), `mcp__pdfcraft` (150), `mcp__solidcraft` (8), `mcp__photocraft` (27), `mcp__vectorcraft` (1), `mcp__cadcraft` (5) and `mcp__opencadstudio` (5).

[WebOS naming](https://github.com/CC-David-CC/WebOS/blob/12f69a08059add02c2d55c896c86af15d8858b2f/docs/mcp-tools.md) combines the namespace and function as `mcp__wordcraft__save_document`. A structured call must match the model response and app. Linked edits also check the current window and revision. The browser performs the app action. The signed service checks calls and results and relays model requests to the separate Responses service.

## Packaging and regression checks

- The [native recipe](../guest/native/README.md) and [guest build](../guest/GUEST.md) extend the Terminal (ARM64) Alpine disk. The [guest lock](../guest/guest-lock.json) and [runtime lock](../runtime-lock.json) specify the 383,651,840-byte image `bf9bcefb`. The [WebOS builder](https://github.com/CC-David-CC/WebOS/blob/12f69a08059add02c2d55c896c86af15d8858b2f/scripts/build_qcodex.mjs) checks the runtime, disk and notices. Use `--terminal account-home` with `--qcodex-inputs` in the viewer build.
- Package compatible Desktop, Files, Weather and editor inputs. Desktop uses `qcodexEditors` to select editor providers. The [signed service](../server/README.md) needs the authenticated gateway, PostgreSQL chat and goal storage and the matching six Python catalog modules. Browser settings and the relay must agree on the model and tool groups.
- Run `node --test tests/config-stream.test.mjs tests/goal-history.test.mjs tests/resume-model.test.mjs tests/app-mcp-loading.test.mjs`. Check [broker pairing](../tests/test_broker.py) and [goal revisions](../tests/test_goals.py) in isolation. The [saved chat fixture](../tests/saved-chat-browser.py) includes 390 × 844 touch emulation.

## Release evidence

| Scope | Result |
| --- | --- |
| Earlier signed releases | `5a99e874` passed pause, idle reopen, explicit resume and clear. `e53b1849` passed R730 document creation and model restoration. The joint edit failed after a human revision. `fb3e73ae` kept the same window and focus during a 101-second delayed launch from Bash. |
| Live `e0108600` on Intel UHD 620 | The previously failing joint edit passed. R730 read the typed note, changed one quantity and saved once. A workspace round trip, separate Ctrl+Z and Ctrl+Y, DOCX XML inspection and a fresh reopen confirmed the four paragraphs and bold heading. Eight model requests and one title settled once each for 4,893 CC. |
| Live `e0108600` on SwiftShader | Minimize, restore, tab and workspace switches, Esc, Ctrl+C, disconnect and reconnect passed without generation. |
| Isolated ARM64 | Seven scripted WordCraft goals paired 125 commands with results, including an occupied name and a separate saved copy. |

The [PdfCraft integration test](../tests/pdfcraft-mcp.integration.mjs) had a fixture failure in the preceding review with [PdfCraft 59374100](https://github.com/CC-David-CC/pdfcraft/blob/59374100c14f22543ca8e5d08d63dacad339df72/webos/index.mjs). In the changed-revision and human Undo case, the test writer omitted `readRevision`. The browser writer supplies it. This review adds the callback to the fixture and retests the changed revision and human Undo.

The live filename check kept the draft open, asked for another name and saved the copy on the next turn. Its 15 signed requests cost 14,496 CC. A second joint edit on RTX 3070 graphics passed separate Undo and Redo, direct DOCX inspection and a fresh SwiftShader reopen. Ten requests cost 9,717 CC. A separate Esc during a read-only response recorded one cancellation, no editor calls, and an unchanged file. The work already performed and the title cost 1,956 CC.

Remaining checks include a live storage collision at write time, interruption during a write, four hours of mixed editing and physical phones. F2 showed warnings for deprecated `model_reasoning_summary` and `web_search` settings. One initial Files version lookup returned 404 before upload, save and fresh download succeeded.
