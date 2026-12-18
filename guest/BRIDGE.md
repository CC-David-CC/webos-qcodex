# qcodex in the WebOS ARM64 guest

Install `qcodex` at `/usr/local/bin/qcodex` (0755) on the dedicated guest disk with Python 3, the fork's launcher, models and thinking policy in `/usr/local/lib/qcodex/launcher`, and its native CLI at `/usr/local/lib/qcodex/runtime/bin/codex`. The image marker `/etc/webos-qcodex-guest` contains `qcodex-arm64-v1` followed by LF. The guest checks for two 9p mounts, one for Files at `/workspace` and the other for native history at `/opt/webos-qcodex-home/sessions`. See [the disk recipe](GUEST.md).

The launcher uses the native client's Responses provider on a transient 127.0.0.1 port with a constant public placeholder. It selects `qwen4-llm-49-gpu`, enables goals, disables provider retries and update checks and trusts `/workspace` inside the VM. Guest CLI work runs automatically with `--yolo`. All WebOS Files on the signed-in account are writable. Use this entry point only in the isolated browser guest.

In the guest PTY run `qcodex` interactively or use `qcodex resume` to choose a saved chat. The host's `webos_resume list` returns only IDs, titles, folders and dates. The wrapper filters by directory unless given `--all` or a specific ID. The host resolves the chosen ID to a recorded path and checks the account and saved revision on read. Only this chat and this guest's newly written records are visible on the sessions mount. The index is a snapshot at terminal startup. Reopen the app to refresh it. Opening a chat does not restore a running background job.

## Conversation names

The native CLI can make a separate paid request to name a new conversation. Type `/rename Garden plan` in the CLI to change its name yourself. Saving a name and restoring a saved name do not require a model call. If the CLI supplies no name, the picker uses the first message or goal.

`webos_resume select ID` returns the selected ID and its saved name, which can be null. On a fresh guest, the CLI reads names for paginated chats from its local metadata store. The launcher restores a saved name through the native `app-server --stdio` interface before opening the interactive CLI. This short-lived process receives only initialization and `thread/name/set` over private pipes. It never starts a turn. Initial loading has a 120-second timeout. The interactive client uses its own embedded server with `--no-daemon`.

The launcher watches complete new records in the guest's native `session_index.jsonl`, starting after restoration. It sends `webos_resume name ID` a single JSON string or null on standard input. A final check runs when the CLI exits. WebOS checks the open or newly created thread, the saved content digest and the current name version. A name belongs to its account's thread, independently of the ordered conversation records. A stale window must reopen the saved conversation to pick up a newer name.

## Registered command

Register webos_responses in Unkernel. The guest starts /run/kw/bin/webos_responses with no arguments per POST /v1/responses. Read a single UTF-8 JSON line from stdin through EOF, at most 128 MiB including LF. Each stdout line is a separate JSON object terminated by LF. Never log the input.

~~~json
{"v":1,"requestId":"b94ddc44-1d20-4f6d-8804-46b90987c468","thread":null,"turn":null,"body":{"model":"qwen4-llm-49-gpu","input":[{"role":"user","content":"Say hello"}],"stream":true,"store":false}}
~~~

Example transport frames from the synthetic streaming fixture, shown as NDJSON. They decode to two SSE fragments. Real model data must retain the original Responses event stream through the response.completed event, including tool calls. Never translate it into Chat Completions format on the guest.

~~~json
{"status":200}
{"data":"ZGF0YTogSGVsbG8K"}
{"data":"CmRhdGE6IFtET05FXQoK"}
{"done":true}
~~~

The status object may have a requestId UUID. Each data value is standard padded base64 of 1–8192 raw bytes. Send at most 32 MiB of decoded response data in total. Preserve byte order and honor backpressure. On failure before output, use HTTP status 400–599 with data frames for a sanitized JSON error. End with done and exit code 0. Fatal transport failures must close the stream. Disconnects and the 900-second deadline terminate the helper. Wire its AbortSignal to upstream cancellation and enforce deadlines in the host as well.

## Desktop command

The browser also registers `/run/kw/bin/webos` in this guest. The initial Bash process adds that folder to the native CLI command path and supplies instructions in its disposable home. This registration is exclusive to the signed-in qcodex app. Desktop actions start enabled. The guest can search the filtered launcher list and open an app. Opening an editor and linking it are separate steps that can both run without a confirmation dialog. Use `webos open` or `webos windows` to identify the exact window, then `webos use NUMBER` to link it. Only one editor can be linked at a time. A user can also choose **Edit together** from **Apps**.

Each edit must present the current link and pass the editor's owner, window and file version checks. Closing the link with **×**, exiting qcodex, replacing the document or changing conversations invalidates the link. The guest commands `webos release LINK` and `webos stop` cannot close it. Esc and Ctrl+C go to the terminal. The guest can recover from a rejected preview when the host verifies the same document and selection before any edit ran. Uncertain results still stop editing. These commands provide no general-purpose host execution interface. The guest's access to the account's Files is separate.

## Scope and checks

Any guest process can invoke these commands. Markers and the local placeholder cannot establish authorization. The signed-in host checks command arguments and message framing. The server validates the payload, restricts tools and inputs, and binds each request to a current signed-in run through a short-lived, single-use ticket for the exact request digest. Only the server selects the endpoint, metered account, authoritative IDs and wallet receipt. Guest thread and turn UUIDs are hints. Credentials remain outside the VM. Model requests can include file contents and tool output. Disclose charges, automatic command execution and file effects before connecting. Ending the session stops future work. Earlier writes and charges remain.

Run `python3 -B test_transport.py` for local HTTP and error handling checks. Test the compiled guest separately in a real browser, including an interrupted call, a saved file and a second guest that selects a single saved conversation.
