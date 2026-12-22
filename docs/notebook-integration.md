# Notebook MCP integration candidate

The browser provider discovers a compatible Notebook window and exposes its
native cell registry as `mcp__notebook__*`. Cells have stable IDs and an opaque
revision. List cells before editing and use the newest revision for each call.
The Notebook command does not deliberately move the human's selection. The
existing Notebook save and autosave behavior applies; this candidate does not
add a separate MCP save-copy operation.

The provider requires the matching Notebook and Desktop changes and a viewer
profile that enables Notebook. It must be packaged together with the signed
service allowlist. This branch is a development candidate, not evidence of a
live deployment. The browser bridge currently requires an eligible selected
editable Python cell and an active Python kernel.

`tests/notebook-mcp.test.mjs` exercises the transport with a simulated Desktop.
`tests/notebook-jupyter-integration.py` uses a real local JupyterLite kernel and
the QCodex transport with a simulated Desktop connection. It requires a prepared
native Notebook adapter and Playwright environment. Set `NOTEBOOK_INTEGRATION_ROOT`
to a directory containing `notebook` and `webos-qcodex` checkouts, and set
`NOTEBOOK_DESKTOP_ADAPTER` to the prepared adapter directory. The test creates a
synthetic notebook in the integration root; it does not establish live-site or
account Files acceptance.
