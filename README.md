# qcodex for WebOS

## GuitarCraft

Sign in, open **Programming → qcodex → Open terminal**, run `qcodex` and mention GuitarCraft. For example, try “Create a blank nine-bar GuitarCraft score titled Practice at 98 BPM, save Practice.gp, reopen it and export Proof.pdf.” Use unused output names.

The ARM64 terminal discovers **mcp__guitarcraft** when the viewer enables the editor and its bundle. The browser registers the native `score_info`, `list_commands`, `edit`, `transpose` and `convert` definitions plus `new_score` and `open_score`. Use `@current` or the exact linked path under `/workspace/`. The shared score and its cursor have one undo history. A confirmed GP edit ends the current link. Reopen the saved file to continue. Inspect again if someone moved the cursor or changed the score. Never retry a write with an unknown outcome without first checking Files.

GuitarCraft can export PDF and SVG directly. “In GuitarCraft export Proof.pdf” keeps the score tools active. To use a second editor, name it explicitly, for example “Export a PDF in GuitarCraft, then open it in PdfCraft.” The catalog and `load_apps` remain available for other apps.

See the [GuitarCraft argument examples](https://github.com/CC-David-CC/GuitarCraft/blob/webos-integration/webos/README.md#example-arguments) and the [WebOS integration](https://github.com/CC-David-CC/WebOS/tree/webos/guitarcraft). Build with the matching `apps/guitarcraft` sibling. Run `node --test tests/guitarcraft-mcp.integration.mjs` and the Python relay tests in `tests/test_guitarcraft_relay.py`. The signed service accepts the complete seven-function namespace. The launcher, editor, Files resolver, catalog and service must be upgraded together.

## Optional account memory

[OpenViking notes](docs/openviking.md) explains how a signed-in QCodex session can save and retrieve short notes when the host enables the feature.

## Getting started

[Browser QCodex 0.179 and the signed service](docs/browser-qcodex-179.md) covers startup, goals, editor controls and the 291-function menu. An ordinary chat starts with 25 functions. The page includes measured prompt reuse on R730.

Use the interactive qcodex CLI in a separate ARM64 Linux terminal in your browser. You can start in a project, ask for work in plain language, watch the commands run and return to the conversation later.

## Try it with a new file

1. Sign in to WebOS. Open **Apps**, then **Programming**, then **qcodex**.
2. Read the access and cost notice. Choose **Open terminal** to open Bash. Starting qcodex can take a minute or more. WebOS downloads the Linux disk in compressed pieces as they are needed. The browser can keep them between visits and discard them to free space. For a small Linux shell without the assistant, use the original **Terminal (ARM64)**.
3. Python and qcodex start in the background. You can use Bash immediately. Try `ls` or change folders. Run the last line when the qcodex indicator says **Ready**. An early command returns to Bash without queuing a launch. The first plain `qcodex` in `/workspace` uses the prepared terminal. You can open the model picker with `/model` as soon as its prompt appears. If setup times out after five minutes, Bash stays open. Choose **Retry** to start again. Later launches and other folders start a new session in your current directory. Wait for the prompt before typing. If startup fails, run the command again. Saved chats open separately.

```sh
mkdir -p Documents/project1
cd Documents/project1
qcodex
```

4. Wait for the qcodex prompt. Enter this as one line.

```text
/goal Create hello.txt in the current folder with exactly the five letters hello. If it already exists, leave it alone. Read the file back and check it. Finish the goal when verified.
```

5. Follow the commands and results in the terminal. Choose **Files**, open **Documents**, then **project1**, then **hello.txt**. For a file directly in Documents, start qcodex in `/workspace/Documents` instead.
6. Select the **CC** amount to see the requests for this window. Check that the chat says **Conversation saved** before closing.

## Use the terminal

When you see the Bash prompt ending in `$`, try typing `cd Doc` and press **Tab** to complete `Documents/`. Press **Enter**, then type `ls -la` and press **Enter** to list your files. A new listing checks WebOS Files again. The Files drive leaves out hidden names such as `.git`.

- **Up** recalls the previous shell command. **Left** and **Right** move through it.
- **Ctrl+A** and **Ctrl+E** go to the start and end of the command. **Ctrl+W** removes the previous word and **Ctrl+U** clears back to the start.
- **Ctrl+C** interrupts the running command or clears the current prompt. **Esc** dismisses menus or returns to the prompt. Both keep the editor linked. Select text and right-click **Copy** to copy it.
- Run `qcodex` to start the assistant in that folder. The first prompt in a fresh chat appears when the model picker is ready. Check the line before pressing **Enter**. Type `/quit` to return to Bash.

You can type the next shell command while a listing scrolls. The shell runs it when the previous command finishes. If a program asks for input, it can read those keys itself. Linux also controls whether your typing appears, so a password prompt can stay blank.

## What can it change?

**Commands run automatically** in this guest. qcodex starts with `--yolo`. Both you and the assistant can read, create, change and delete files anywhere in **your WebOS Files**, including folders outside the one where you started. Keep a separate copy before asking it to change important files. The terminal has no general Undo for shell commands.

`/workspace` is the top of your Files drive. Use `pwd` to see where you are, `ls` to list items and `cd` to change folders. Paths with spaces need quotes. Use `/tmp` for disposable work. Files outside the mounted drive and saved chat history disappear with the guest. Your computer's own drive and the WebOS server's files are outside this guest.

**Bash is free to open.** Choose the starting model before opening the terminal. Use `/model` to inspect or change the active model and reasoning effort. Confirm a default with **Enter** to keep it across `/exit` and the next interactive launch in this terminal, even in another folder. Choose **s** for this session only when offered. Closing the terminal clears its defaults. Other terminals have their own choices. A one-shot `qcodex exec` uses the starting model and its default effort. Model requests use the signed-in account's credits. One goal can require multiple requests. qcodex can also ask the model to name a new conversation. That request appears as **Chat title** in the CC breakdown. Reading a file in an assistant task can put its contents into a model request and a saved conversation. Keep secrets out of the terminal and prompts.

The assistant can run programs, read terminal output and use files. It can also find WebOS apps and link and edit a document automatically. It cannot see your screen. To copy a few words, drag across the terminal text, right-click the highlight and choose **Copy**. Ctrl+C still interrupts a terminal program.

On all three GPUs, the model normally decides when to finish. Your prompt, conversation history, tool results, reasoning and reply share a 400,000-token window. The client starts shortening older context around 320,000 tokens. Available credits can shorten a reply. While a request runs, the service may temporarily reserve most of your available CC. You pay for work completed, including work done before an interruption. Unused credit is released at settlement. A goal can make several requests. Automatic chat titles get at most 512 output tokens. Open **CC** to check the charges before retrying.

## Find an app or compare its tools

Try asking **Which WebOS apps can edit presentations? List the ones with tools and tell me what they can do.** The directory includes launchable apps that have no MCP tools. A listing alone does not open an app.

For a normal chat, the model sees the directory and common actions first. Naming an editor or a supported file extension adds the editor’s tools. For example, **Compare all WordCraft and GridCraft tools** loads both groups. **Compare every app and tool** requests a complete menu. If the definitions exceed the request budget, the model gets a read-only reference or instructions for paging through the catalog.

You can open a second QCodex terminal to work in another app. Both terminals use the same browser directory while each keeps its own Linux guest, conversation and linked editor. Closing one terminal ends its control of the editor. The other terminal can keep working. Both terminals still see the same account’s Files, so use distinct filenames when working in parallel.

## Work beside a document

Try this at the interactive qcodex prompt.

```text
Find WordCraft in WebOS. Open a new WordCraft window, write "A picnic by the lake." in the visible document and read it back to check it. Leave the document open.
```

1. Ask qcodex to open the app. It links one editor automatically. A new window can take a while to start. Wait for the result before asking again.
2. If two documents are open, name the exact file or window. **Apps** also lets you open a program yourself or choose **Edit together** beside one document. qcodex shows the linked editor and file above the terminal.
3. Watch the changes in the editor. **Undo** and **Redo** use that editor's history. **View** takes you to the editor. On a phone, use **Back to qcodex** to return.
4. Click **×** on the link bar or type `/exit` in qcodex to disconnect the editor. Shell commands can still use Files until you end the terminal session.
5. Check the result in the editor. Save a new document there and verify it in Files. An open draft can be unsaved. GridCraft can AutoSave an existing workbook.

Signed viewer `68b3a3382c01` offers tools for WordCraft, GridCraft, DeckCraft, PdfCraft, SolidCraft, PhotoCraft, VectorCraft, CADCraft and OpenCADStudio. Each app has its own controls. VectorCraft offers one operation to mirror a simple SVG into a new copy. Other launchers may have no tools at all. If an action stops halfway through, check the document and Files before continuing.

A linked document can send text, cell values or drawing details to the model and saved chat. WordCraft text can include hidden writing. Click **×** if the wrong window is linked. Use a separate account for work you want to keep out of reach of the terminal.

### Find the right window

Open **Apps** in qcodex. **Open windows** stays available while you work. Search by window number, app or document. Match the workspace and window number when two documents have the same name.

| Icon | Window controls |
| --- | --- |
| Pencil | Read and edit, or edit only as labeled. WordCraft supports text and formatting, GridCraft cells, DeckCraft slides, CADCraft shapes, SolidCraft parts and PdfCraft page navigation, edits and copies. |
| Eye | Read only. |
| Cloud | Weather can show a forecast for a named place. |
| × beside No access | Check the reason. The window may be on another workspace, still loading, busy or have no supported controls. |

**Connected** identifies the current editor. Choose **View** to return to it. To change documents, close the existing link with the × button on the terminal toolbar. The document stays open. Window status describes app controls. Files under `/workspace` remain mounted separately.

In Bash, `webos windows` lists the other windows in this terminal’s workspace with their access and availability. Unlinked document names stay in the browser picker. Use `webos tools LINK` for exact commands. A supported action can still be refused if the file or selection changes.

### Check a forecast

Ask qcodex for the weather in a named place. The signed browser terminal discovers the Weather app’s `forecast` tool on `mcp__weather`. It accepts a city and an optional exact Weather window number. Use `/mcp` in qcodex to check availability. Asking for a forecast does not disconnect an editor.

In Bash, use the place exactly as given. For example, `webos weather "Portland"` requests the matching cities. If you specify Portland, Maine, run `webos weather "Portland, Maine"`. The command opens Weather if needed and uses the same forecast service as the app. The place name and selected forecast area may go to online weather providers. Your saved home and places stay unchanged. qcodex receives the matching labels or forecast, including dates, available temperatures in °C and °F, and whether the result is stale. Use the local `today` or `tomorrow` date to find the matching day. The NWS daily precipitation percentage is the highest published hourly chance for that local day. A null value means unavailable. The command cannot request GPS or the saved list.

If several places match, qcodex should ask which one you mean and wait for your reply. Choose a button above the terminal to show one forecast. This sends no chat message. Reply separately in chat, or in Bash use a full label such as `Portland, ME, US`. The previous forecast stays on screen until a place is found. With multiple Weather windows, check `webos windows` and use the requested number, for example `webos weather "Portland, ME, US" --window 5`. Restore a hidden target first. `webos tools weather` shows the syntax. **Cancel forecast** stops the lookup and keeps your editor connected.

The terminal imports the Weather command descriptor from `apps/pohoda/lib/client/forecast-command.ts` at build time and supplies the window selector. The browser checks `mcp__weather__forecast` against the completed model call in the same terminal and the current tool listing. A cancelled, stale or unmatched call cannot start another lookup. The shell command uses the same Desktop handler. The guest disk, account controls and per-request billing remain unchanged.

### Choose a saved document

Ask qcodex to open a DOCX, XLSX, PPTX, PDF, SC or DXF by its exact filename. If that name appears in multiple folders, select a location above the terminal or reply with exactly one displayed folder or path. Selecting a button sends no chat message. Check the editor link above the terminal before continuing. If a file changes or Files cannot check all locations, open it in **Files** and use **Apps** to connect the intended window.

### Convert a short recording in the browser

This review adds a Files tool to the signed browser terminal. Try it with
a short 16-bit PCM WAV in your account's Audio folder.

> Convert /workspace/Audio/Clip.wav to Clip.flac. Keep my recording and tell me how long the saved copy is.

For a second test in the same chat, type the following.

> /goal Convert /workspace/Audio/Clip.flac back to Restored.wav. Leave both existing files alone. If the destination exists, ask me for another name.

The browser loads FFmpeg on demand. It can convert mono or stereo
16-bit WAV and FLAC recordings to the other format. Keep the input
under 16 MiB and the decoded samples under 15 MiB. Metadata is omitted.
The result is always a new file in the original folder. Check playback
in Files. If the save is uncertain, check that folder before asking for
another conversion.

### Create and check a DOCX with WordCraft

The browser terminal loads 20 WordCraft tools when the matching
WordCraft build, Desktop, signed service and guest are installed. A review
branch alone does not change a live session. The tools run in the browser.
Chat requests still use your account credits. Page renders, screenshots and
text requested from the linked document can become part of your chat.

Try this with a disposable filename.

```text
/goal Create Documents/Team Update.docx with a bold “Team Update” heading, a paragraph saying 12 orders shipped on Monday, and a second paragraph saying 3 orders remain. Show it in WordCraft. Save it, reopen it and tell me what actually persisted. If that name already exists, leave it untouched and ask me which copy to use.
```

Check the linked window above the terminal. Open the saved file from
**Files** and check the bold heading and both paragraphs. If the file
already exists, choose a different name to keep both copies. Saving a new
file or using **Save As** ends the link to the old draft. The agent must
open and read the intended file again before editing. A missing save
confirmation means you should check Files before trying another save.

### Edit a saved WordCraft file with a goal

Save a document in **Documents** as `PicnicPlan.docx` and close its editor. Open qcodex, start the terminal and run `qcodex`. Then try this at its prompt.

```text
/goal Find PicnicPlan.docx in my Documents. Open it in WordCraft and read it. Add a paragraph saying Pack fresh apples. Keep my original text. Read it back to verify the result and leave it open for me to save.
```

You can click into WordCraft and type while qcodex works. A small flag marks its cursor. It starts at the end of the document. Your selection stays yours. **View** brings WordCraft forward. Switching WebOS workspaces leaves the pair working together on the original workspace.

If you type before a planned edit lands, WordCraft can refuse the stale action. QCodex should reread the draft and preserve your typing before continuing. In **Separate** mode, your Undo and the agent's Undo each cover that participant's changes. Choose **Shared** for joint history. Undoing a specific human edit requires a fresh inspection of that edit.

Press **Ctrl+S** in WordCraft. Wait for the saved message before closing. You can open the file from **Files** to check it again. A completed goal can still leave edits in an unsaved draft. Saving a new document under a name or using **Save As** changes the target. Link the saved document again to keep editing.

Keep both windows open. Changing focus, minimizing, switching workspaces or changing browser tabs keeps the editor linked. Browsers can suspend background work. A replaced document, a different conversation or a change of account invalidates the old link. Check an uncertain edit before continuing.

### Add a paragraph after formatting

Try asking “Make the heading bold, put the second paragraph in italics, then add a new paragraph at the end.” WordCraft keeps formatted text selected. qcodex can move the cursor to the end before adding text. If you see **No edit was made**, the editor refused that step before changing anything. qcodex can correct it without reconnecting.

If WebOS cannot confirm a change, it stops live editing. Check the document before continuing. Save any work you want to keep before reloading the desktop. After an update, reopen qcodex in the new desktop and use `qcodex resume` to continue a saved chat. Link the current document again. A chat can remember an old window number.

### Check an invoice with GridCraft

The browser offers 23 GridCraft tools. It needs the
matching editor, Desktop, signed service and guest. Try the following in
a fresh workspace.

> /goal Create Documents/Invoice.xlsx for four items at $12.50 each and 10% tax. Use separate formulas for subtotal, tax and total. Format money in dollars and tax rate as a percentage. Reopen the file and check the values. Save a separate copy as Documents/Five.xlsx before changing quantity to five. Reopen both. Leave existing files untouched if either name is taken.

Check the two workbooks in Files. The first should show $50.00, $5.00
and $55.00. The second should show $62.50, $6.25 and $68.75. Select a
calculated cell to inspect its formula.

**Save a copy before editing** if you want to keep the original.
GridCraft can AutoSave changes to a named workbook. Check the linked
window and path after saving to a new name. When another edit changes
the sheet, ask qcodex to read the affected cells again before continuing.
If a save cannot be confirmed, inspect Files before attempting another
write. A screenshot creates a PNG in Files. The model receives a text
result with the path.

### Edit two slides and keep the original

The browser offers 27 DeckCraft tools for a linked presentation.
With the matching editor, terminal, Desktop and signed service, try this
in a fresh workspace.

> /goal Create Documents/Monday.pptx with two slides. Title the first “Monday” with “12 orders shipped” and the speaker note “Monday dispatch confirmed”. Title the second “Remaining orders” with “3 remain” and the speaker note “Three orders await pickup”. Save and reopen. Save a copy as Documents/Tuesday.pptx before adding “ on Tuesday” to the second note. Reopen both presentations and check the slide order, text and notes. Ask me if either name is taken.

Read the **Notes** pane on each slide. Monday’s file should keep the
original text. Tuesday’s should have the extra words in the second note.
When a file name appears twice, choose the full location. A new name
ends the old link. Check the current presentation before continuing.

You and qcodex have separate cursors. Use **Undo** in DeckCraft to see
whose change is next. **Separate** keeps your undo history apart from
the agent's. **Shared** follows the combined order. To have qcodex undo
your most recent change, ask for that change explicitly. It needs to
check the current edit first. If the presentation changes, check it again.

### Find a page and rotate it in a copy

In PdfCraft, try asking “Find ‘Violet Orchard 427’ in
Documents/Report.pdf and show me the page. Rotate only page 2 clockwise
by 90 degrees and save a new copy as Documents/Turned.pdf. Leave the
original file alone. If that name is taken, ask me for another.”

You and qcodex see the same page. The rotation changes the open draft.
Saving a copy leaves the original window connected to qcodex. Open the
new file from Files to check the result. Saving the original window
yourself can still change the original file.

If you edit during a request, qcodex may need to check the PDF again.
In Separate history, Undo applies to the participant's own work.
Shared history follows the order of edits by everyone. When a copy
cannot be confirmed, check Files before trying again.

### Make a part and keep two thicknesses

Try “Create an 80 × 50 mm rectangle on the XY plane in SolidCraft.
Extrude it 8 mm. Show front and isometric views, measure the part,
then save it as Documents/Plate.sc. Reopen it and save a separate
10 mm thick copy as Documents/Plate 10.sc. Leave the first file intact.
Ask me if either destination exists.”

The editor and qcodex share the view and undo history. After you make
a change, ask qcodex to check the part before it continues. A confirmed
save ends the design link. Open the saved file again to edit or measure
it. Check Files first if a save could not be confirmed.

### Keep two SolidCraft designs open

On a WebOS desktop with draft switching, try this request.

> Make a new 30 × 20 × 6 mm plate named Harbor in the XY plane. Leave it unsaved. Create a second plate also named Harbor, 30 × 20 × 10 mm. Return to the first design and measure and save it. Then measure and save the second. Let the app choose the filenames. Tell me the actual names and volumes.

Expect 3,600 and 6,000 mm³. In an empty Files root, the first save creates Harbor.sc and the second creates Harbor 2.sc. Existing names are skipped. The design title is separate from the saved path.

The new design tool returns a temporary ID for each draft. The assistant uses `document.list` and `document.activate` through `execute` to switch between the unsaved designs it made in this chat. The editor checks the link again at each switch. Save your work before closing the windows. Use Apps to choose an unrelated design or a draft you changed since the assistant left it. Saved designs reopen by their exact file paths.

### Check the SolidCraft 0.79 colour dial

Use the [Prism workshop](https://github.com/CC-David-CC/codex/tree/5294a23860bc4336fef10b1724d440442368a5cc/qcodex/examples/library/desktop/solidcraft/prism). Extract it locally and copy a fresh `Prism.sc` into WebOS Files for each exercise. Only a WebOS edition with the updated SolidCraft editor and browser QCodex supports these commands. The eight browser tools include `execute`, which handles the parameter, section, tolerance, joint and motor commands. Desktop has additional tools.

> In Prism.sc compare the same 0° to 45° half-second motor test with a supply that accepts returned energy and one that rejects it. Does the motor pass? How much heat comes from its windings? Report the number of warnings for each trial and explain them. Keep the drawing unchanged.

A comparison uses the MOTOR instructions directly. It leaves the current joint settings and the file unchanged. TURN is for an explicit change to the joint. Check the actions in the chat for edits as well as saves. An unsaved edit would still move the parts on screen.

With the starter at 0° expect zero warnings on acceptance and one on rejection. Repeat in an empty practice folder with a copy of `Reference/Apricot.sc` named `Prism.sc`. The joint is at 45° but the drive still starts at 0°. Expect one warning for acceptance and two for rejection. Check **Recent app warnings** even when the assistant reports a pass. Reopened conversations label earlier warnings **Saved chat**. These are historical results. A new check must use the current design.

In a single-axis motor check, look for **motor checks** above the terminal. Each result shows winding heat separately from the electrical energy the supply takes back or rejects. In this exercise the windings produce 779.326 µJ of heat. The motor also sends 18.393 µJ back through its drive. With the rejecting supply, the simulation leaves that energy’s destination open. The warning describes a possible voltage rise and gives no voltage or temperature estimate.

This display uses the engine numbers even when the chat leaves something out. It also labels a trial with zero warnings. Check the individual tool result if the energy figures are missing or inconsistent. The panel cannot predict how real hardware handles returned energy.

In the fit exercise, compare the original reading with the reopened `Ready.sc`. Expect the nominal gap to increase from 0.30 to 0.50 mm and the range to change from 0.10–0.50 to 0.30–0.70 mm. Confirm both saved volumes in the reopened copy.

For `open` and `save`, use a Files path such as `Parts/Prism.sc`. The browser also understands `/workspace/Parts/Prism.sc`. Both refer to the same account file. A save ends the link. Reopen the saved path to check the result. If `inspect.section.curves` exceeds the browser reply limit, request one plane and one body, or try the workshop setting `sample_tolerance` of 1. Read exact radii from the returned segments.

### Verify two saved versions

On a desktop that supports saved-file switching, ask “Reopen both Plate files and tell me each filename, thickness and volume. Leave the files unchanged.”

The 8 mm plate should measure 32,000 mm³. Its 10 mm copy should measure 40,000 mm³. QCodex can return to either unchanged version it already opened or saved in this chat. Switching keeps both windows and their undo histories. Only one is linked at a time. If someone changed the target, check the version in Files. There is no need to save or close a design just to compare it.

### Try a drawing or spreadsheet

Start with one of these requests. Leave qcodex in front while it works.

> Open CADCraft. Draw a rectangle from (0, 0) to (80, 40) and a circle of radius 10 centered at (40, 20). Fit the drawing to the window, check the shapes and leave it open.

> Open GridCraft. Put 947 in A1. Read it back and leave the workbook open.

Check the result beside qcodex. **Undo** removes the last change and **Redo** restores it. Click **View** to show the editor. Save your drawing as a DXF or your workbook as an XLSX in the editor. Use **×** before linking another editor.

CADCraft works in model space. It can draw lines, circles, rectangles and linear dimensions, fit the view, and report the count and up to five topmost objects. A rectangle appears as a closed polyline. This check shares limited 2D geometry. Finish any active drawing command before connecting. Ask QCodex to save a new DXF with a relative name such as `Documents/Panel.dxf`. For `mcp__files__open_document`, use the full `/workspace/Documents/Panel.dxf` path.

### Try it yourself in Bash

Run `webos help`, `webos apps word` or `webos windows`. To open a file, try `webos open "/workspace/Documents/My notes.docx"`. Use your actual path. For a blank document, use `webos open wordcraft`.

Run `webos use 12` with the number returned by `webos open` or `webos windows`. The terminal prints a short link. Replace LINK below with that value. The link applies only to that document in that window. If it changed, inspect the window list again.

```sh
webos tools LINK
webos move-cursor LINK end
webos insert LINK "A picnic by the lake."
webos select-text LINK "A picnic by the lake."
webos format-selection LINK italic
webos move-cursor LINK end
webos read LINK
webos undo LINK
webos redo LINK
```

Only you can close the link with **×**. Esc and Ctrl+C go to the terminal. To reconnect, open **Apps**, find the right document under **Open windows** and check its window number, workspace and access. Choose **Edit together** beside that document, or **Connect** for read-only access. Check the linked file above the terminal before continuing. Disconnecting the editor leaves the guest’s access to WebOS Files in place. Close the terminal to end that access.

For WordCraft, use the new link when a response includes one. A `document-changed` result means the pending step made no edit. Read `current.text` or run `webos read NEW_LINK`, then plan a fresh step. Select a unique phrase again before replacing it. Old links cannot write.

## Ask about an image

Save a picture called `card.png` in **Files**, **Documents**. Ask “What words are visible in /workspace/Documents/card.png?” The assistant can send local images to the model automatically. The image and reply can become part of your private chat and use credits. The relay accepts embedded PNG, JPEG, WebP and GIF data. It never follows image links or takes screenshots.

The 128 MiB limit covers one encoded request, including the conversation, tools and image data. Encoding adds about a third to the original image size. Device memory and model limits still apply. Saved history has a separate 64 MiB limit per chat. Try a smaller picture or start a new chat if needed.

## Stay in control

- Type `/goal` to check the goal. `/goal pause` stops new tool calls and model follow-ups for that goal. A request or tool already running may finish and use credits. A late reply cannot complete a goal you paused. The goal budget tracks uncached input and output used for the goal, including a request already in progress when you paused. The request that completes a goal counts toward its budget even when the terminal usage event follows the tool call. Reporting the result after completion can use additional credits. Use `/goal resume`, `/goal edit` or `/goal clear` to manage it while qcodex is running.
- Press **Esc** while **Working** to interrupt the current turn. **End session** stops the Linux guest. Completed file writes and charges remain. Check Files before retrying any interrupted request.
- For an ordinary question, type it at the qcodex prompt. Use `/quit` to return to Bash. Reopen the app for a fresh terminal after ending the session.
- If a file has changed in another app, check the latest copy in Files. Reopen qcodex before trying to edit it again.
- If a request stays pending, check **Account Management**, then **API keys** and the request history. Checking a charge does not repeat the model call.
- Your first model request creates a managed **qcodex** API key for this account. At the 20-key limit, check your active keys first. Revoking the managed key disables model access in this app. Reopening the terminal keeps that choice.

## Continue on another device

Sign in to the same account. Open qcodex and choose your starting model. Select **Manage saved chats**, check the title, folder and date, then choose **Resume** on the right chat. This opens a new terminal in the recorded WebOS folder when available. If qcodex asks which folder to use, check the location before continuing. It restores the messages without starting a goal or sending a model request. If the chat changed, go back and reopen the list.

**Use saved model and reasoning on resume** is on by default. It applies to the saved chat list and the Bash commands below. QCodex reads the model and reasoning level from the selected conversation after checking its revision. Older chats without a recorded choice use the current terminal settings. Starting a new chat still uses the terminal defaults.

To override a saved choice, clear the checkbox before opening the terminal or managing saved chats. Choose the starting model you want. If the saved model or reasoning level is unavailable, the chat waits for this explicit choice. Check `/model` before sending a request or resuming a goal. The chosen model determines the cost of the next request.

To choose a chat from Bash, select **Open terminal** and run one of the following commands.

| Command | What you get |
| --- | --- |
| `qcodex resume` | A numbered list from the current folder. Type a number and press Enter. |
| `qcodex resume --all` | Chats from other folders too. |
| `qcodex resume --last` | The newest chat from this folder. |
| `qcodex resume --all --last` | The newest chat across folders. |
| `qcodex resume ID` | The conversation with that ID. The native `codex resume ID` shortcut printed on exit uses the same resume command, folder and model settings in this terminal. |
| `qcodex --help` | The commands supported by the WebOS wrapper. |

The list uses titles, folders and dates. A new device fetches the full saved conversation only after you choose it. Type `/rename Garden project` in the conversation to choose a name yourself. Listing conversations, opening one and assigning your own name use no model credits.

The account saves chat history separately from your Files drive. Wait for saving to finish before closing. Programs running in the terminal end when the terminal closes.

### Continue a saved goal

1. Open the saved chat in the same account. An unfinished active goal reopens paused. Completed goals stay complete. Opening the chat, pressing Enter on an empty prompt and checking `/goal` do not start work.
2. Read `/goal` and review the files. The checkpoint includes the objective, status, budget, recorded usage and time. It cannot bring back running commands or unsaved changes in other apps.
3. Type `/goal resume` to continue a paused goal. This can use credits. A normal question gets its own reply and leaves the goal paused. Use `/goal clear` to remove the current goal. Clearing keeps messages, including earlier mentions of the goal, in the chat.

If another window changed the chat, copy any unsent text and reopen the saved chat before continuing. For older chats and interrupted saves with no confirmed goal checkpoint, review the messages and create a new goal if needed. The app never guesses an objective from the transcript.

To remove a saved conversation, select **Manage saved chats** on the opening screen. Use **Delete** beside the correct title and choose **Delete permanently**. Removing a saved chat leaves documents, API request history and billing receipts in place. Finish work in other windows before deleting it.

## How it fits together

This is a separate WebOS app. Terminal (ARM64) remains available on its own. Both apps import the same [terminal output and Files code](https://github.com/CC-David-CC/terminal-arm64/tree/93a251910dcba38985323d93699e2f4c29c54407). You can keep typing while output scrolls. Linux controls echo and **Ctrl+C** interrupts a running command in Bash. The dedicated disk includes Bash, Python, Git, ripgrep and the [pinned native qcodex fork](https://github.com/CC-David-CC/codex/tree/24deab8113c9e5a2ef5d57220731e29d87209405). The browser build applies a [small input change](guest/native/README.md#inputs-and-isolation) so the assistant can handle a run of keystrokes between screen updates. The WebOS wrapper uses the current folder and a browser bridge. There is no need to paste an API key into the guest.

Only public software goes into the app download cache. Saved chats live in your account. Your files stay on the Files drive. If WebOS offers an update, wait for your conversation to finish saving before you reload. See the [WebOS edition and cache guide](https://github.com/CC-David-CC/WebOS/blob/webos/qcodex-credit/deploy/PUBLIC-APP-CACHE.md).

See [building the Linux guest](guest/GUEST.md), [the local bridge](guest/BRIDGE.md), [service setup and verification](server/README.md) and [how the Responses API handles chat names](https://github.com/CC-David-CC/litellm/blob/90df145d78b7229726e85afe3f9003830447953c/webos/README.md#structured-answers-and-qcodex-chat-names).

### Flip a PNG in PhotoCraft

> Flip /workspace/Pictures/Board.png horizontally and save as Mirror.png.

Give both names in the same request, including the folder of the original.
Quote names containing spaces. The browser opens an independent PhotoCraft
project, flips the full canvas, verifies the pixels and checks the saved PNG
in Files. An existing destination stays untouched. A separate project file
is only needed if you also want to preserve editable layers or undo history.
Use Save As in PhotoCraft for that.

The signed browser registers `mcp__photocraft__flip_copy` when both
PhotoCraft and Files are available. Supported inputs are still 8-bit
RGB and RGBA PNGs up to 16 MiB, 4,096 pixels per side and 4,194,304
pixels total. Embedded profiles are limited to the verified editor profile.
If a save is uncertain, check Files before requesting another copy.
The operation cannot edit an existing project or follow another window.

The [signed browser checks](docs/browser-qcodex-179.md) used a real ARM64 guest, model and account. The PhotoCraft checks verified a mirrored 96 × 64 PNG, a separate two-layer project and the project’s exported preview. Physical phones still need testing.

## VectorCraft horizontal SVG copies

Ask QCodex to flip a simple drawing into a new file.

> Flip /workspace/Pictures/Flag.svg horizontally and save as Copy.svg.

Both an ordinary message and a new goal in this conversation can specify
the source path and the destination name. The model selects
`mcp__vectorcraft__flip_copy` and supplies both arguments. Browser checks
bind the operation to the submitted pair. Name the original by full path
and choose a different filename in the same folder.

This tool supports simple drawings made of solid rectangles on an
integer artboard. Use the editor directly for more complex work. A saved
SVG copy and the editable VectorCraft project are separate. If the
result is uncertain, check Files before trying again.

## CADCraft measured DXF drawings

> Create a metric drawing with an 80 by 50 mm rectangle starting at
> (10, 10). Add a circle at (50, 35) with radius 10 mm. Undo and redo
> the circle. Fit the drawing, save it as Documents/Panel.dxf, reopen it
> and check both shapes.

The browser offers five tools from CADCraft’s own registry through
`mcp__cadcraft`. With `new_drawing`, set `metric` to true for millimetres
or false for inches. Use `open` with an account-relative DXF path, or Files
for a name that may have several matches. Inspect a linked drawing with
`inspect_drawing` before editing. The result shows a count and at most
five topmost entities. Coordinates use the drawing’s current units.
Confirm units independently when reopening an existing drawing.

The hosted subset of `execute` supports `rectang` with opposite absolute
corners, `circle`, `line`, `dimlinear`, `zoom` with mode `extents`,
`u` and `redo`. A writer can undo its own uninterrupted edits. Human
changes require a fresh inspection. With `save`, supply a new relative
DXF path for a blank drawing or copy. Omit it to update the linked
file. Reopen after a confirmed save. Check Files after any uncertain
outcome to avoid duplicating a drawing or an edit.

### Convert a vector PDF to an editable 2D drawing

> Convert page 2 of Documents/Sheet.pdf to a full-size drawing in
> millimetres. The title block says 1:2. Check the plate is 120 by
> 60 mm. Change only REV A to REV C. Save as Documents/Plate.dxf,
> reopen it and check the plate and revision. Leave the PDF alone.

Use a fresh, empty metric drawing. For this request, call `execute` with

```json
{"command":"pdfimport","params":{"path":"Documents/Sheet.pdf","page":2,"printedScale":"1:2","expectedSizeMm":[120,60]}}
```

Use a relative Files path and a page number starting at 1. The browser
accepts PDFs up to 16 MiB. Copy the printed paper-to-model scale as
written. A 1:2 plot doubles in size. A 2:1 plot halves in size. A numeric
`scale` is a direct multiplier for callers that already converted the ratio.
Use only one of these options. Omitting both preserves paper size.

Supply `expectedSizeMm` only for a known closed outline. CADCraft checks
the width and height of a closed polyline or circle before inserting it.
Each side must be within 0.05 mm or 1%, whichever is smaller. A mismatch
leaves the drawing unchanged. Check `pdf.verifiedSizeMm` and the actual
width and height in `measurements.closedBounds`. A bounding box alone
cannot establish that a curve is circular. A scan needs separate tracing.
Text may use a substitute font. Outlined letters stay as paths. Check
`pdf.warningCount` and the import flags for approximations or omissions.

Use `texts` with `{"contains":"REV A"}`. A single exact plain-text match
on this fresh import supplies an edit handle. Use that handle with
`textedit` and `{"handle":"…","text":"REV C"}`. Stop if the label is
ambiguous or another person edited the drawing. Save to a new relative DXF
path. Reopen and inspect the saved file. Check `texts` for REV C and
require `labels.uniqueExact` to be true. Check that REV A is gone. A
saved label check returns no edit handle.

The names, order and input schemas in `cadcraft-tools.json` match the
five selected native tools from CADCraft `2877c11c` in
`crates/mcp/src/tools.rs`. Compare those fields with tools/list when
changing that pin. The descriptions cover the browser commands and formats. The isolated tests use a scripted provider and temporary files. Signed ARM64 checks separately created a measured DXF, undid and redid the circle, saved once and reopened the file. A new chat measured both shapes without writing.

## OpenCADStudio in the browser

Use `mcp__opencadstudio` for a drawing in OpenCADStudio. The app owns
`web/workspace-tools.json`. This package carries the same five definitions
in `opencadstudio-tools.json`. Compare both files before refreshing the app
pin. This is the embedded DXF interface. The desktop OCS process and its
session controls remain separate.

Ask for a new drawing in millimetres, an 80 by 50 rectangle starting at
(10, 10), and a circle of radius 10 centred at (50, 35). Ask to undo and
redo the circle, fit, save to a new DXF and check the reopened result.
With `new_drawing` the metric option defaults to true. For `execute`,
`rectang` takes absolute corners `p1` and `p2`. Use `circle` with
`center` and `radius`, `u` or `redo` for your own recent edits and
`zoom` with mode `extents`. Use `inspect_drawing` to check insertion
units, the object count and up to eight entities. Changes made by hand
require a fresh inspection. Use the editor itself to undo those changes.

For `open`, give the exact relative DXF path. For `save`, give a new
path to create a copy or omit the path to update the linked drawing.
A confirmed save ends the current link. If saving is interrupted, check
Files before doing anything else. A drawing still open in the editor
may have unsaved changes. To test persistence, close it and reopen it
through Files. Choose **Open With → OpenCADStudio** for a DXF because
the default remains CADCraft.

The isolated integration test in `tests/cadcraft-mcp.integration.mjs`
covers the shared short names and independent grants. Set
`OPENCADSTUDIO_MCP_NAMESPACE` to a captured synthetic 0.179 group to
compare CLI projection against the browser descriptors. The CLI omits
some size constraints. The original checks still apply in the browser.
