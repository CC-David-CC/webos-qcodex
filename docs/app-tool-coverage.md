# Browser QCodex tool checks on 27 December 2026

The signed viewer `aa3cde433752` on [ksu.codes](https://ksu.codes/) uses
QCodex 0.179 and includes the [Notebook project interface](notebook-integration.md).
The full registry contains 290 app and service tools. Another 13 belong to the
terminal client. The actual menu changes with the task.

## What ran

| Group | Registered | Distinct names called in recorded live chats |
| --- | ---: | ---: |
| Notebook | 12 | 12 |
| WordCraft | 20 | 6 |
| GridCraft | 23 | 5 |
| DeckCraft | 27 | 6 |
| Files | 2 | 1 |
| Catalog | 4 | 2 |
| Desktop | 5 | 1 |
| PdfCraft | 150 | 0 |
| SolidCraft | 8 | 0 |
| PhotoCraft | 27 | 0 |
| VectorCraft | 1 | 0 |
| CADCraft | 5 | 0 |
| OpenCADStudio | 5 | 0 |
| Weather | 1 | 0 |
| Total | 290 | 33 |

The live column counts distinct tool names from four signed synthetic chats,
including retries and refusals. The [per-tool table](app-tool-coverage.csv)
includes observed call counts. A preliminary recording was interrupted after
two saves. Its calls are excluded. A zero means this run supplied no live
evidence for that tool. The 13 terminal tools received synthetic history checks
only. No real thread administration was requested.

The relay tests in `tests/test_complete_app_menu.py` check every registered
name against the signed service decoder using synthetic call and reply pairs.
Unregistered app functions must be rejected. Browser transport checks used
the providers' schemas, one-use requests, replay attempts and unknown fields.
The provider suite uses synthetic hosts and writers. For example, the PDF tests
verify requests reach the expected writer, while the writer simulates editor
responses. These results do not certify 150 PDF editing operations on live files.
The Jupyter integration also runs Python in real local JupyterLite with simulated
Desktop and Files. The browser suite passed 335 tests and the Notebook reference
suite passed 24 tests.

## Live checks and limitations

The signed browser used CPU rendering, the ARM64 terminal and
`qwen4-llm-49-gpu` with reasoning set to None. The tests shared a synthetic
account. No private documents were involved.

* WordCraft saved one paragraph and Files reopened it. The downloaded DOCX
  contained the requested text.
* GridCraft wrote Orders and 12 into A1 and B1. The downloaded XLSX held
  those values in the first worksheet.
* DeckCraft created a one-slide presentation. Its downloaded PPTX contained
  the requested title. Initial GridCraft and DeckCraft attempts were blocked by
  the WordCraft link. Use **Close editor link** in QCodex before switching to
  another document. Saving can also release a link.
* Browser Python produced a Matplotlib graph with a random value. The model
  called `read_plot` and reported 72. The rendered image and an independent
  kernel read agreed. A temporary cell ran, returned 36 and was removed.
* The [seven-step project](https://github.com/CC-David-CC/codex/blob/d91dee4f/qcodex/examples/notebook/PROJECT.md)
  used new filenames. A fresh browser opened a byte-identical working copy of
  version three to protect the milestone from autosave. The checker validated
  all seven downloads, including persistent cell identity, unchanged sources,
  execution order, outputs and empty-input recovery. The final count was 3,
  the sum was 36 and the average was 12.

| Tool calls including recovery | First three | Last four | Total |
| --- | ---: | ---: | ---: |
| Recorded browser chats | 20 | 70 | 90 |
| Desktop handoff trial | 18 | 31 | 49 |

Browser calls by checkpoint were 9, 4, 7, 21, 18, 19 and 12. These are single
observations. The browser includes window discovery and connection. The second
session returned eight unconfirmed tool calls during edits and reruns. QCodex
reconnected and inspected the notebook. Never blindly repeat an unconfirmed
edit. Compare the current cells with the intended change first.

The final files do not prove that the assistant followed every requested
intermediate action. For example, the fourth turn inserted a cell before
the requested initial clean rerun. An undefined browser startup warning and
a Jupyter asset API 404 appeared during testing. Neither prevented the saved
checks from passing. The recorded browser profiles were closed after the test.
