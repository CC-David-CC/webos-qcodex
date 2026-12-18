# qcodex for WebOS

Use the interactive qcodex CLI in a separate ARM64 Linux terminal in your browser. You can start in a project, ask for work in plain language, watch the commands run and return to the conversation later.

## Try it with a new file

1. Sign in to WebOS. Open **Apps**, then **Programming**, then **qcodex**.
2. Read the access and cost notice. Choose **Open terminal** to open Bash. Starting qcodex can take a minute or more. WebOS downloads the Linux disk in compressed pieces as they are needed. The browser can keep them between visits and discard them to free space. For a small Linux shell without the assistant, use the original **Terminal (ARM64)**.
3. In the terminal, run these commands one line at a time.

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

## What can it change?

**Commands run automatically** in this guest. qcodex starts with `--yolo`. Both you and the assistant can read, create, change and delete files anywhere in **your WebOS Files**, including folders outside the one where you started. Keep a separate copy before asking it to change important files. The terminal has no general Undo for shell commands.

`/workspace` is the top of your Files drive. Use `pwd` to see where you are, `ls` to list items and `cd` to change folders. Paths with spaces need quotes. Use `/tmp` for disposable work. Files outside the mounted drive and saved chat history disappear with the guest. Your computer's own drive and the WebOS server's files are outside this guest.

**Bash is free to open.** The model is `qwen4-llm-49-gpu`. Model requests use the signed-in account's credits. One goal can require multiple requests. qcodex can also ask the model to name a new conversation. That request appears as **Chat title** in the CC breakdown. Reading a file in an assistant task can put its contents into a model request and a saved conversation. Keep secrets out of the terminal and prompts.

The assistant can run programs, read terminal output, check files and run tests. It cannot see your screen or the contents of other windows.

Before a request starts, the service checks whether your balance covers the input and the longest possible reply for that step. The browser normally requests room for up to 8,192 output tokens per step and 512 for a chat title. This check can exceed the final cost. A rejected request can cost 0 CC even if earlier steps used credits. Check the **CC** panel before retrying.

## Stay in control

- Type `/goal` to check the goal. Use `/goal pause`, `/goal resume`, `/goal edit` or `/goal clear` to manage it while qcodex is running.
- Press **Esc** to interrupt a turn. **End session** stops the Linux guest. Completed file writes and charges remain. Check Files before retrying any interrupted request.
- For an ordinary question, type it at the qcodex prompt. Use `/quit` to return to Bash. Reopen the app for a fresh terminal after ending the session.
- If a file has changed in another app, check the latest copy in Files. Reopen qcodex before trying to edit it again.
- If a request stays pending, check **Account Management**, then **API keys** and the request history. Checking a charge does not repeat the model call.
- Your first model request creates a managed **qcodex** API key for this account. At the 20-key limit, check your active keys first. Revoking the managed key disables model access in this app. Reopening the terminal keeps that choice.

## Continue on another device

Sign in to the same account. Open qcodex, choose **Open terminal**, and run one of the following in Bash.

| Command | What you get |
| --- | --- |
| `qcodex resume` | A numbered list from the current folder. Type a number and press Enter. |
| `qcodex resume --all` | Chats from other folders too. |
| `qcodex resume --last` | The newest chat from this folder. |
| `qcodex resume --all --last` | The newest chat across folders. |
| `qcodex resume ID` | The conversation with that ID. The native `codex resume ID` shortcut printed on exit also works in this terminal. |
| `qcodex --help` | The commands supported by the WebOS wrapper. |

The list uses titles, folders and dates. A new device fetches the full saved conversation only after you choose it. Type `/rename Garden project` in the conversation to choose a name yourself. Listing conversations, opening one and assigning your own name use no model credits.

The account stores chat records separately from your Files drive. Running programs end with the terminal. Check the goal and current files before asking for more work.

To remove a saved conversation, select **Manage saved chats** on the opening screen. Use **Delete** beside the correct title and choose **Delete permanently**. Removing a saved chat leaves documents, API request history and billing receipts in place. Finish work in other windows before deleting it.

## How it fits together

This is a separate WebOS app. Terminal (ARM64) remains available on its own. The dedicated disk includes Bash, Python, Git, ripgrep and the [pinned native qcodex fork](https://github.com/CC-David-CC/codex/tree/24deab8113c9e5a2ef5d57220731e29d87209405). The WebOS wrapper uses the current folder and a browser bridge. There is no need to paste an API key into the guest.

Only public software goes into the app download cache. Saved chats live in your account. Your files stay on the Files drive. If WebOS offers an update, wait for your conversation to finish saving before you reload. See the [WebOS edition and cache guide](https://github.com/CC-David-CC/WebOS/blob/webos/qcodex-credit/deploy/PUBLIC-APP-CACHE.md).

See [building the Linux guest](guest/GUEST.md), [the local bridge](guest/BRIDGE.md), [service setup and verification](server/README.md) and [how the Responses API handles chat names](https://github.com/CC-David-CC/litellm/blob/90df145d78b7229726e85afe3f9003830447953c/webos/README.md#structured-answers-and-qcodex-chat-names).
