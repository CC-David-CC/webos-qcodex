# Browser QCodex 0.179.0 and the signed service

**20 December 2026** · [Browser source de18716d](https://github.com/CC-David-CC/webos-qcodex/tree/de18716d6ec49d66dcc00c91184d7ac40e89d58c1914970efd3f06015f979597) · [WebOS pins](https://github.com/CC-David-CC/WebOS/blob/12f69a08059add02c2d55c896c86af15d8858b2f/component-sources.json) · [Native ARM64 source 3e0f7999](https://github.com/CC-David-CC/codex/tree/3e0f7999a06db1dc2715f9eb9032b3a161c477c0)

## Five editors in one chat

The five-editor WebOS profile offers 236 app functions across eight namespaces. WordCraft has 20, GridCraft 23, DeckCraft 27, PdfCraft 150 and SolidCraft 8. Desktop, Files and Weather supply eight more. The 13 native terminal functions are counted separately. Older signed profiles below describe earlier releases.

A provider can repeat every tool definition in the opening, in-progress and final response events. With these five editors, a synthetic replay of the signed menu produced a final event of about 200 KB. The previous 64 KiB event limit rejected the stream before any editor could confirm a call. This revision processes large response envelopes within the 32 MiB stream limit and keeps a separate limit on each call. The provider ID, namespace, arguments, final completion and one-use checks still have to match. The client never adds a function from echoed metadata.

Run `node --test tests/app-mcp.test.mjs tests/bridge.test.mjs`. The checks include fragmented UTF-8, a large repeated menu, missing confirmations, changed arguments, replay and the cumulative byte limit. A live save still requires checking the stored file.

## 21 December 2026 browser changes in review

- WordCraft accepts `Documents/Example.docx` as shown in Files and `/workspace/Documents/Example.docx` as shown in the guest. The browser expands the first spelling only after matching the exact provider call. Both go through the normal account, path, window and revision checks. The old draft remains available when an existing name stops a save. Choose a fresh name and ask again.
- The browser saves the fixed search and summary settings in the disposable guest home. A fresh ARM64 session showed **No warnings** on F2. A modified or older profile retains the explicit launch options when those settings differ. A saved model selection can still require its own temporary command-line settings. The native launcher and disk are unchanged.
- The PdfCraft test writer reads the revision just like the production writer. The change affects tests only.

The 0.179.0 browser tests used a scripted provider. In two fresh browser processes, a late completion preserved a confirmed pause, blank Enter and `/goal` stayed idle and `/goal resume` continued once. A desktop viewport and a 390-pixel touch viewport each exercised all 20 WordCraft tools with the packaged editor, temporary storage and independent DOCX checks. A delayed startup of 132 seconds kept keyboard focus in another field. The 302 JavaScript tests and 97 WordCraft checks passed. The 110 Python tests passed on both PostgreSQL 16 and 18. A physical phone and a signed retest of these changes are still pending.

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

Signed viewer `e0108600` offered **28 app functions** plus 13 CLI tools. The [relay catalog](../server/__init__.py) contains **274 app functions across 12 namespaces**, including those 28. The additional editor providers were under isolated review. Discovery and successful execution are separate checks.

| Signed namespace | Count | Functions |
| --- | --- | --- |
| `mcp__desktop` | 5 | `list_apps`, `list_windows`, `launch_app`, `focus_window`, `arrange_window` |
| `mcp__files` | 2 | `open_document`, `convert_audio` |
| `mcp__weather` | 1 | `forecast` |
| `mcp__wordcraft` | 20 | [Full list](../server/wordcraft_catalog.py), including `get_text`, `select_text`, `type_text`, `inspect_document` and `save_document` |

Additional review namespaces are `mcp__gridcraft` (23), `mcp__deckcraft` (27), `mcp__pdfcraft` (150), `mcp__solidcraft` (8), `mcp__photocraft` (27), `mcp__vectorcraft` (1), `mcp__cadcraft` (5) and `mcp__opencadstudio` (5).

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
