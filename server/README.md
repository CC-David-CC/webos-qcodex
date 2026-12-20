# Operating qcodex

## Request size and available credit

Ordinary model requests leave an omitted `max_output_tokens` unset on all three GPU routes. The worker fits the reply to the remaining shared 400,000-token context after tokenizing input. The service accepts explicit integer output ceilings from 1 through 400,000. The signed relay limits recognized automatic titles to 512 tokens, preserving any smaller explicit limit.

The meter checks the actual input and current available credits before authorizing generation. It can reduce the output grant to what the account can fund. A reservation can temporarily affect concurrent requests. Settlement posts completed usage and releases unused credit. No gateway estimate from request bytes or balance is needed.

For a busy GPU the signed-in relay can wait 2, 4, 8 and 14 seconds before additional admission attempts within a 40-second budget. It requires a 429 with the expected retry delay, a `tier_busy` code and a settled, zero-cost row matching the dedicated account key, request ID and retry key. It reuses the same body, identity and idempotency key. The CC panel shows the final result of this model request. Refused attempts remain separate zero-cost rows in the API ledger. Connection errors, interrupted streams and other failures are final. Public API admission is unchanged.

A rejected conversation needs to be corrected before retrying. For a recognized HTTP 400 from the Responses validator, the relay returns a short location in `X-WebOS-Qcodex-Error`. A tool mismatch might appear as `Responses input[5].function_call_output.call_id` in the terminal. The index starts at zero. This identifies the sixth input item. Compare the tool call with its result. An unpaired `agent.goal_objective` represents context and requires no tool ID.

The header carries only the protocol, an index from 0 through 4095, a known item kind and an optional `call_id` field name. The browser verifies those values independently. Tool arguments, prompts and raw service errors stay out of the hint. Unknown codes and earlier viewers keep the generic error. These failures never enter the waiting queue or retry loop.

The guest, browser and server accept up to 128 MiB per encoded request. Validate both the incoming envelope and the attributed API body. The viewer and server limit streamed replies to 32 MiB each. Embedded PNG, JPEG, WebP and GIF images are allowed in user content and paired native `view_image` results. The gateway uses the shared image validator before requesting a key. The relay never downloads image URLs or accepts file IDs. The history limit remains 64 MiB per chat.

Check both an omitted limit and an explicit limit through the deployed Responses adapter. Test an actual goal and title with a new signed-in account. Compare the request limits with the meter orders and the settled charges with the CC panel. A credit refusal must leave no hold, automatic retry or posted charge for that request. Keep the inference rates and worker configuration unchanged.

WebOS owns login, request authorization, the user's Files and billing. Use this package with the matching WebOS parent and Desktop pins. The app has no public login form and no public command executor. Guest commands run in the browser.

## Services

The signing gateway uses its existing authenticated FileGateway for the `qcodex` resource. A registered user opens a run in one signed-in session. The same session can list, read, save and delete its chat records and request charge receipts. A model call also requires a fresh signed authorization for its exact bytes. The browser sends that single-use ticket to the same origin's `POST /api/qcodex/responses`. The server verifies the digest and session again and streams the response from `https://api.ksu.codes/v1/responses`. It allows the single configured GPU model, text and client-side tools. The guest receives neither a WebOS session nor a provider key.

The first model call provisions a service-managed API identity labeled `qcodex` for that account. Opening Bash and browsing saved chats do not provision one. The owner, verifier and request ledger remain in the existing inference schema. The separate `webos_qcodex.billing_key` relation marks the managed identity by key ID so a user-created key with that name remains independent. The broker never accepts a guest-supplied account, provider, billed amount or retry key. Credits and rates are handled by the existing API. A request may finish billing after cancellation.

The history schema keeps account threads, individual rollouts, and the ordered native records in separate tables. Complete JSONL records round-trip as bytes, including line endings. A list reads metadata only. Loading a saved rollout checks the recorded digest. Appends require the previous digest and identical existing bytes. A second device cannot silently replace the first device's changes. The current limits are 64 MiB per rollout, 4,096 rollouts and 1 GiB total per account. Deleting a saved chat does not erase inference billing records or documents.

A conversation name is separate from its rollout. The native CLI can request one paid structured answer to name a new chat. The user can also rename it for free. Rename and deletion require both the current content digest and the current name version. Reopening a chat restores its name locally without submitting a model request.

## Saved goals and browser restarts

Use `install.sql` for a new schema. To upgrade an existing chat store, back up the database and gateway configuration, then run this once as the migration owner before installing the matching relay. Supply the same database and runtime role as the existing gateway.

```sh
psql -X -v ON_ERROR_STOP=1 -v runtime="$GATEWAY_INFERENCE_ROLE" -d "$DATABASE_NAME" -f upgrade-goals.sql
```

The migration creates two relations in one transaction. A rollout owns zero or one `goal_revision` rows and a revision owns zero or one `goal` rows. A missing revision means no checkpoint has been confirmed. A revision without a goal records a clear. Delete cascades from the owner-scoped rollout. The runtime role cannot delete revision rows directly. Keep these relations on rollback and keep a version-aware broker for existing clients. Use a fresh terminal after changing the gateway.

The signed relay checks account, selected rollout, content digest, name generation and goal revision. `history-goal` also binds a mutation ID to the update for acknowledgement retries. A new typed goal event suspends the old snapshot until a matching checkpoint covers the appended prefix. Ordinary appends advance the covered prefix. Reopening an unconfirmed prefix restores history alone. A stale client must reload before changing the saved state. Never merge state from other rollouts by title, folder or a reused thread ID.

The browser selects a single verified native row for the thread. The pinned guest creates its own SQLite schema. The profile checks both migrations, restores only that row, discards its local continuation deferrals and converts a running goal to paused on open. The profile never uploads a database, credentials, queued work or permissions. Numeric fields travel as canonical decimal strings to preserve signed 64-bit values. On quiet resume for paused, blocked and usage-limited goals the final CLI argument is an empty string. In 0.179 this suppresses the default Resume menu without submitting a prompt. Recheck this contract when changing the CLI.

Run the JavaScript history tests and Python profile, broker and history-store tests against disposable PostgreSQL. Before release, exercise fresh browser processes with the actual guest. Verify no resume menu, no action on empty Enter or `/goal`, one explicit `/goal resume`, durable completion and clear, and no provider attempt from a stale window. Only test with synthetic data. Keep database backups, request payloads and transcripts outside the web root.

## Install on a split deployment

1. Confirm that the existing public inference service owns model requests, recovery and settlement. Check that the signing gateway, both chat services and the model all use the intended API and database. Keep public inference on its existing listener.
2. Back up the database and service configuration under the deployment lock. Use a migration owner that can reference the existing `webos_identity.account` and `webos_inference.api_key` tables. Apply the additive schema once in the shared database. The runtime role here is the gateway's existing inference account role.

```sh
psql -X -v ON_ERROR_STOP=1 -v runtime="$GATEWAY_INFERENCE_ROLE" -f install.sql
```

3. Install the matching private Python package as `webos_qcodex` beside the gateway's `run_development.py`. Keep it out of the static web root. The gateway uses its existing PostgreSQL service and active-session check. It verifies the required database permissions at startup.
4. For the split deployment, set `WEBOS_INFERENCE_ACCOUNTS_ONLY=1` **only on the signing gateway**. This prevents an extra inference lifecycle from recovering the public API's active requests. The public API process and its workers retain their settings. A combined development server that genuinely owns inference uses the original default.
5. Provision a stable random 32-byte credential named `qcodex-key` via the signing service's credential manager. Restrict access and include it in the operator's protected recovery plan. Keep it out of the repository, logs, browser, guest image and environment variables. Set `WEBOS_QCODEX=1` only when the private package and schema are ready.
6. Test the exact staged viewer and service. Verify backup hashes and a rollback that retains account-only mode on the split gateway. Under the shared lock and a quiet window, start the updated gateway before switching both viewer roots. Check sign-in, ordinary Files, both chats, the separate ARM64 launcher, user access and final API receipts. On failure restore the preceding viewer and gateway as a pair and preserve data. A rollback to a pre-qcodex deployment also removes the new qcodex route.

A revoked key remains revoked when the user reopens the app. Replacing the service credential without migrating the corresponding verifiers blocks existing managed identities. Preserve the original credential for recovery. Deliberate rotation needs a separate verified migration covering active and revoked identities.

## Local checks

Use the matching WebOS parent checkout, Node 24, Python with the WebOS backend dependencies and a PostgreSQL 18 tool directory. Run from the WebOS root as an unprivileged user. The database tests initialize a private socket-only cluster in a temporary directory and remove it on completion.

```sh
node --test apps/qcodex/tests/*.test.mjs
python3 -B apps/qcodex/tests/selection-browser.py
(cd apps/qcodex/guest && python3 -B test_transport.py)
sandbox=$(mktemp -d)
ln -s "$PWD/apps/qcodex/server" "$sandbox/webos_qcodex"
export PYTHONPATH="$sandbox:$PWD/scripts:$PWD/apps/qcodex/tests"
export PG_BIN=/path/to/postgresql/18/bin
QCODEX_TEST_LARGE=1 python3 -B -m unittest discover -s apps/qcodex/tests -v
unlink "$sandbox/webos_qcodex"
rmdir "$sandbox"
```

Use `tests/history-browser.py` with Playwright, Chromium, an unpacked runtime and the pinned guest image for the separate browser history test. The production acceptance check additionally needs the interactive native CLI, a synthetic account and a metered model call. Keep any resulting private test documents, transcripts and receipts outside the source tree.

## WordCraft compatibility

The browser and signed service use the same WordCraft catalog. From the
qcodex repository, set `WORDCRAFT_MCP_CATALOG` to the generated
`wordcraft/mcp-tools.json` from the reviewed web build. Check the registry
before pairing a viewer and gateway.

```sh
export WORDCRAFT_MCP_CATALOG
python3 tools/wordcraft_catalog.py "$(dirname "$WORDCRAFT_MCP_CATALOG")" /dev/stdout | cmp - server/wordcraft_catalog.py
node --test tests/*.test.mjs tests/wordcraft-mcp.integration.mjs
```

Package `server/wordcraft_catalog.py` and `server/__init__.py` together.
Keep the catalog hash in `wordcraft-mcp.mjs` aligned with the exact
served bytes. A missing or different catalog suppresses WordCraft
discovery. The other browser tools stay available.

The signed relay accepts the complete `mcp__wordcraft` namespace.
Only paired `render_page` and `screenshot` calls can return inline images
in this group. Keep `mcp__files__open_document` distinct from
`mcp__wordcraft__open_document` even though both use the same picker.
A tool declaration does not establish a link. The browser matches a
completed call to its live request and checks the current writer.

## Check GridCraft against the native registry

Package `server/gridcraft_catalog.py` alongside the WordCraft catalog and
the signed relay. In a checkout with sibling GridCraft and WordCraft
sources, point both catalog variables at the packaged JSON files.
Use a Node version with built-in fetch and Web Crypto.

```sh
export GRIDCRAFT_MCP_CATALOG WORDCRAFT_MCP_CATALOG
python3 tools/craft_catalog.py gridcraft "$(dirname "$GRIDCRAFT_MCP_CATALOG")" /dev/stdout | cmp - server/gridcraft_catalog.py
node --test tests/*.test.mjs tests/*.integration.mjs
```

For a captured guest declaration set `GRIDCRAFT_MCP_NAMESPACE` to the
namespace JSON as well. Run the signed Python tests including
`test_gridcraft_relay` in the service test environment.

The signed declaration has all 23 names in `mcp__gridcraft`.
Keep namespaces on every call. GridCraft writes a PNG for
`mcp__gridcraft__screenshot` and returns text. A WordCraft screenshot
can return an inline image. The six older GridCraft shortcuts remain
available from Bash, outside the model catalog. The browser checks
the selected window, linked file and current revision before editing.

## Pair DeckCraft with the signed service

Package the current `deckcraft_catalog.py`, `gridcraft_catalog.py`,
`wordcraft_catalog.py` and `__init__.py` as one service revision.
The current DeckCraft catalog has 27 entries including `undo_human_edit`.
A client on the earlier 26-entry catalog needs the updated pair.

```sh
export DECKCRAFT_MCP_CATALOG GRIDCRAFT_MCP_CATALOG WORDCRAFT_MCP_CATALOG
python3 tools/craft_catalog.py deckcraft "$(dirname "$DECKCRAFT_MCP_CATALOG")" /dev/stdout | cmp - server/deckcraft_catalog.py
node --test tests/*.test.mjs tests/*.integration.mjs
```

Set `DECKCRAFT_MCP_NAMESPACE` to replay the declaration captured from
the guest CLI. Include `test_deckcraft_relay` in the service suite. Only
`mcp__deckcraft__render_slide` and `mcp__deckcraft__screenshot` can return
inline images in this group. PNG export reports the verified destination.
The client consumes a matching inspected human edit ID once. Whether
the user asked for this undo is conveyed through model instructions.

## Verify the PdfCraft review

Use the 150 browser functions from the reviewed PdfCraft package
(`01c7b4b0`). Keep the three earlier editor catalogs. Include
`pdfcraft_catalog.py` and run `test_pdfcraft_relay` in the service suite.
Set `PDFCRAFT_MCP_CATALOG` to that component's `mcp-tools.json` and
`PDFCRAFT_MCP_NAMESPACE` to its matching CLI declaration.

```sh
python3 tools/craft_catalog.py pdfcraft "$(dirname "$PDFCRAFT_MCP_CATALOG")" /dev/stdout | cmp - server/pdfcraft_catalog.py
node --test tests/*.test.mjs tests/*.integration.mjs
```

Only `link_add` and `link_edit` in this group can declare a field named
`url` with the exact string type. The service does not fetch PDF links.
Inline image results are limited to `page_render`, `render_preview`,
`model_render`, `comment_image_preview` and `ui_screenshot`, matched
to the originating PdfCraft function and call ID. Treat `doc_save_copy`
as a create operation. It keeps the source binding and page view.

## Verify the SolidCraft review

Set `SOLIDCRAFT_MCP_CATALOG` to the packaged eight-tool registry and
`SOLIDCRAFT_MCP_NAMESPACE` to the corresponding ARM64 declaration.
Include `solidcraft_catalog.py` with all four earlier editor catalogs.
Run `test_solidcraft_relay` and the other service tests together.

```sh
python3 tools/craft_catalog.py solidcraft "$(dirname "$SOLIDCRAFT_MCP_CATALOG")" /dev/stdout | cmp - server/solidcraft_catalog.py
node --test tests/*.test.mjs tests/*.integration.mjs
```

Keep `mcp__solidcraft__execute` and `mcp__wordcraft__execute` distinct.
Correlate the namespace, function and call ID throughout the turn.
SolidCraft returns text in this profile. Tool declarations alone confer
no access to a document.

## Files audio conversion

The signed relay accepts `mcp__files` with exactly `open_document` or
with both `open_document` and `convert_audio`. A browser that lacks the
matching Files, Desktop or terminal component continues to use the
first form. Retained call history may contain a completed conversion.
Only a current matched browser operation can run it.

Keep the namespace and short function name for each declaration,
completion and tool receipt. Count a conversion as confirmed only
after the browser verifies the stored copy. The signed inference
service has no FFmpeg job and receives no audio payload from this
tool. The usual account file service handles reading and saving.

### PhotoCraft PNG copies

The complete `mcp__photocraft` group offers `flip_copy`. Bind the native
function call to the namespace, operation and exact arguments using the
same browser dispatch as Files. The return is one text receipt. The signed
relay has no image bytes, editor handles, browser storage credentials or
permission to carry out the edit itself. Update the viewer and editor with
the approved declaration before accepting new production work.

## VectorCraft tool identity

Preserve the `mcp__vectorcraft` namespace on `flip_copy`. PhotoCraft
has the same short function name. Each complete declaration has its
own signed entry and the relay checks the namespace, arguments and call
identity. The browser carries out the drawing operations and checks
the export with Files. Use the companion viewer and native editor
revisions for this review. No image bytes belong in model requests.

## CADCraft scope

Expect the five native tools on `mcp__cadcraft` as one complete group.
Keep `execute`, `save` and `open` distinct from the identically named
SolidCraft functions. The signed relay checks the group and the
matching completed call. Only the current browser writer can operate
on the bound DXF. No account path is resolved on the server. Test
account replay and incomplete tool groups with `test_cadcraft_relay.py`.

### OpenCADStudio in WebOS

The five approved `mcp__opencadstudio` functions share short names with
CADCraft. Each call must retain its own namespace and call ID. Only a
complete group is accepted. Geometry, live document checks and Files
access stay in the browser. No desktop OCS session or generic OCS
automation is exposed by this relay. Run `test_cadcraft_relay.py` with
both namespaces and verify the grouped request against a browser capture
before activation.
