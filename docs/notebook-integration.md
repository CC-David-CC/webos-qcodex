# Notebook MCP integration

The browser provider discovers a compatible Notebook window and exposes its
native cell registry as `mcp__notebook__*`. QCodex maps one-based positions to stable cell IDs
and an opaque revision for each connected window. A stale edit is refused.
Reading a cell selects it for the agent without moving the human cursor.

## Worked browser example

Open Python Notebook and QCodex in the same workspace. Ask “Make a notebook
that sums 4, 8 and 12, run it, and save a copy called sums.ipynb.”

1. Call `mcp__notebook__list_windows` with `{}` and choose the returned window.
2. Call `mcp__notebook__connect_window` with `{"window": NUMBER}`.
3. Call `list_cells` with `{}` and check the empty first cell.
4. Call `read_cell` with `{"position":1}`, then immediately call
   `write_cell` with `{"position":1,"source":"values = [4, 8, 12]"}`.
5. Call `insert_cell` with `{"position":2,"source":"print(sum(values))"}`.
6. Call `run_all` with `{}` to restart Python and run from the top.
   Check that execution completed and `read_output` at position 2 gives 24.
7. Call `save_copy` with `{"filename":"sums.ipynb"}`. Check the receipt and
   open the copy from Documents in Files.

After a human edit, list the cells again. Read the target position immediately
before a write or deletion. Use `run_cell` for one cell in the existing kernel.
A run that stops on an error, timeout or still-running cell leaves later cells
unexecuted. Check the result before saving. Copies require signed persistent
storage and a new filename. Existing links continue to autosave to their original
path. To preserve a milestone, open a duplicate when continuing the
[seven-step project](https://github.com/CC-David-CC/codex/blob/d91dee4f/qcodex/examples/notebook/PROJECT.md).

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
plain text. To send a plot to a vision-capable model, call
`mcp__notebook__read_plot` with `{"position": 1, "index": 1}`,
after listing the cells. The one-based index selects a PNG output.
A real local JupyterLite/Pyodide integration test verified the rendered image
and its delivery through QCodex's MCP transport. On the live site, a synthetic
QCodex session using `qwen4-llm-49-gpu` created a Matplotlib graph, called
`read_plot` and correctly read a randomly chosen value from its image. This is
one visual test, not a guarantee of accuracy for every graph or model.

The provider requires the matching Notebook and Desktop changes and a viewer
profile that enables Notebook. It must be packaged together with the signed
service allowlist. The browser bridge currently requires an eligible selected
editable Python cell and an active Python kernel.

On December 22, 2026 the integration and worked guidance were deployed to
ksu.codes. The graph update is viewer release
`617134d65db1e56d10acab1f309d40b6fc387628a4752a76f871d01a59c10a8d`.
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
