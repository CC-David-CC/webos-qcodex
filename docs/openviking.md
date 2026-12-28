# Optional OpenViking notes for browser QCodex

This is an opt-in service for a signed-in account. An operator must enable both the viewer backend and the matching QCodex package. Browser notes are independent of Linux desktop notes, AI Chat attachments and the workspace file list.

In an enabled WebOS terminal run `qcodex`. Ask “Remember that Harbor leaves from pier 11 at 17:29.” Start a fresh chat and ask “What time does Harbor leave and from where?” Explicitly ask “Check my saved notes for Harbor” if needed. Ask to change the departure time and verify the saved text. Ask to forget just that note when finished.

The signed catalog offers `mcp__openviking` with eight actions. Use `remember` for an explicit fact or `write` for a named note, `find` and `search` for semantic retrieval, `grep` for literal text, `list` to browse, `read` for the exact content and version, and `forget` to delete one version. A note holds up to 360 Unicode code points. An overlong write is refused without truncation. Chat history is separate. The selected model sees any results returned in its chat.

## Host requirements

The host supplies a reviewed OpenViking service on loopback port 19133 with trusted account isolation, the expected native MCP actions, versioned writes and synchronous vector-only indexing. The server never accepts an account or backend URL from the model. The host derives an opaque account from the verified owner, tenant and a stable secret. Treat changes to the tenant or secret as a data migration.

Keep `WEBOS_QCODEX_MEMORY` unset to disable this capability. For an isolated test set it to `1` and supply the normal service secrets `WEBOS_OV_KEY`, `WEBOS_OV_SECRET` and `WEBOS_OV_TENANT` through the host. Set `WEBOS_QCODEX_MEMORY_LOCKS` to an absolute private directory shared by the local workers. The locking assumption is one host and one writer path per namespace. Do not enable across independent hosts without distributed deletion guards. No secret enters a browser descriptor.

The owner and login must match an active run. Commands have single-use operation IDs. If a response is lost, read the note before making another change. The connector checks the version on edit and deletion. It verifies the result of each write. A failed indexing confirmation can leave text stored. Use `read` to check.

## Verification

Run `node --test tests/openviking-mcp.test.mjs` and the service tests in `tests/test_openviking.py` with the standard QCodex broker fixtures. Exercise all eight actions in an ARM64 terminal against disposable accounts. Check same-owner recall in a new run, different-owner isolation, replay denial, stale writes and deletion, logout and exact 360/361 character boundaries, including a non-BMP character. Test a new question with no mention of memory and check the result independently from the service. This scope does not include public rollout or changes to billing.
