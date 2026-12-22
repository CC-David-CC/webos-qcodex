# Notebook MCP integration candidate

The browser provider discovers a compatible Notebook window and exposes its
native cell registry as `mcp__notebook__*`. Cells have stable IDs and an opaque
revision. List cells before editing and use the newest revision for each call.
The Notebook command does not deliberately move the human's selection. The
existing Notebook save and autosave behavior applies; this candidate does not
add a separate MCP save-copy operation.

## Worked browser example

Open Python Notebook and QCodex in the same WebOS workspace. A request such as
“Make a notebook that sums 4, 8 and 12, run it, and report the result” can use
the following sequence. Replace the placeholders with values returned by the
preceding calls.

1. Call `mcp__notebook__list_windows` with `{}` and choose the returned window.
2. Call `mcp__notebook__connect_window` with `{"window": NUMBER}`.
3. Call `mcp__notebook__list_cells` with `{}` and use its first cell ID and revision.
4. Call `mcp__notebook__write_cell` with `{"id": "FIRST_ID", "revision": "REVISION", "source": "values = [4, 8, 12]"}`.
5. Call `mcp__notebook__insert_cell` with `{"revision": "NEW_REVISION", "position": 2, "type": "code", "source": "print(sum(values))"}`.
6. Call `mcp__notebook__run_cell` for each returned cell ID in order, passing the latest revision. If a call reports `running`, wait before reading the result.
7. Call `mcp__notebook__read_output` with the second cell ID and latest revision. The expected text is `24`.

If the notebook changes, list it again and inspect the affected cells before
continuing. The human can save a new notebook using **File → Save to My files**.
An already linked notebook uses its existing autosave behavior. The native
desktop prototype has a separate [worked example](https://github.com/CC-David-CC/codex/tree/qcodex/notebook-mcp/qcodex/examples/notebook)
and its own local-file save operation.

For a graph lesson, ask QCodex to plot plant height against time, label the
axes and explain the trend. One example cell is:

```python
import matplotlib.pyplot as plt

hours = [0, 1, 2, 3]
height_cm = [2, 4, 6, 8]
plt.plot(hours, height_cm, marker="o")
plt.xlabel("Time (hours)")
plt.ylabel("Plant height (cm)")
plt.title("Plant growth")
plt.show()
```

The PNG is displayed for the person in Notebook. `read_output` returns bounded
plain text. The proposed `read_plot` tool returns the selected PNG as an MCP
image for a vision-capable model; it requires the latest cell revision. An
isolated real JupyterLite/Pyodide test drove the complete MCP path and verified
the rendered image. On the live site, a model-driven QCodex session wrote and
ran the graph cell. A separate live browser test used the deployed output
filter and verified that the PNG rendered. Those live observations were not
combined into one completed end-to-end visual test. The `read_plot` update is
a development candidate until it is deployed and tested with a vision model.

The provider requires the matching Notebook and Desktop changes and a viewer
profile that enables Notebook. It must be packaged together with the signed
service allowlist. The browser bridge currently requires an eligible selected
editable Python cell and an active Python kernel.

On December 22, 2026 the integration and worked guidance were deployed to
ksu.codes. The graph update is viewer release
`c0e11604efafc85c2bb134204c6909094f576f40d4424f7313bf8f1dc094227a`.
A registered synthetic QCodex session on the preceding integration release
made eight paired Notebook calls and read back `24` from a two-cell project.
Separately, the current release saved a synthetic `.ipynb` through the File
menu, downloaded it from Files and reopened it in Notebook. The model-created
project was not itself saved during that test. A fresh browser QCodex terminal
was also checked for the worked guidance.

The live browser emitted a nonfatal unhandled `undefined` error during
Notebook startup; the editor initialized and the save and reopen test passed.
The prior billing test harness's fixed 400,000-token combined-grant assertion
did not pass for the synthetic model run. Account charges reconciled; the grant
limit behavior needs separate qualification.

Two synthetic R730 graph-test requests reached completed worker execution but
remained unsettled without a worker receipt when checked. The service owner was
notified; no manual accounting changes were made.

`tests/notebook-mcp.test.mjs` exercises the transport with a simulated Desktop.
`tests/notebook-jupyter-integration.py` uses a real local JupyterLite kernel and
the QCodex transport with a simulated Desktop connection. It requires a prepared
native Notebook adapter and Playwright environment. Set `NOTEBOOK_INTEGRATION_ROOT`
to a directory containing `notebook` and `webos-qcodex` checkouts, and set
`NOTEBOOK_DESKTOP_ADAPTER` to the prepared adapter directory. The test creates a
synthetic notebook in the integration root; it does not establish live-site or
account Files acceptance.
