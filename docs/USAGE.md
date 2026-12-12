# Review the running app

Last updated: 2026-12-12

1. Ask the connected agent to open a local app URL. Use the browser tab opened on the proxy address.
2. Open the toolbar with the launcher or **Alt+Shift+R**. Press **C**, hover, then click to comment. Alt+click picks a parent; Shift+click picks the whole page. Type the instruction and Ctrl/Cmd+Enter to save.
3. **T** suggests replacement text. Enter confirms the edit for a note. **S** draws a sketch: box, arrow, pen or text, with colour and undo. Attach a screenshot if helpful. **N** lists notes; edit, reply, reopen or remove them there.
4. **Submit batch** in the toolbar or Notes panel sends the open notes across this app's pages, as they were at submission. The status changes from listening to working and both buttons are disabled while the agent works. Answer agent questions in the form on the page. Completion reloads the page and re-resolves pins against the actual app.

## Edit the page directly

Press **E** or click **Edit** to work on the page; press **E** again to browse. The app does not receive your editing gestures. The tool menu sits beside the selection when there is room and docks by the toolbar otherwise. Drag its dotted grip to move it out of the way.

| Gesture | Result |
|---|---|
| Hover, click | See bounds, select the element. Shift/Ctrl/Cmd-click toggles one target. |
| Drag from outside the selection, or choose **Marquee** and drag | Select fully enclosed elements. Hold Shift to add them. |
| Choose **Point**, **Region**, **Arrow**, **Line**, **Pen** or **Label** | Click or drag on the page. Type a label and press Enter. Drawings and regions join the current selection. |
| Type in **Instruction**, Enter or **Save** | One note for the entire selection. Save needs an instruction. Use the selection count menu to remove individual parts by name. Escape returns to the canvas without clearing your selection or instruction. |
| Double-click a selected element, type, Enter | Replace its text. Escape cancels the replacement. |
| Drag a selected element; arrow keys; Shift+arrow | Move the selection; nudge 1 px or 10 px. Hold to repeat and release to save the whole movement as one edit. |
| Drag the corner square | Resize the selection. |
| **Text colour**, **Background** | Swatches indicate transparent, partially opaque and mixed colours. Adjust the picker to preview a new colour on all selected elements; close it to save one edit. Escape cancels without leaving Edit mode, and opening and closing without adjusting saves nothing. |
| Delete | Remove selected elements. |
| **Reorder**, drag to a sibling | Move selected siblings together before/after the drop target. |
| Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z or Ctrl+Y on the canvas | Undo or redo a live edit; ordinary typing keeps the field's native undo. |

Changes appear on the real page immediately but do not write source. Each gesture creates a separate item. **Notes** shows before/after values; use the pencil to revise an item, the target button to extend or retarget a comment, or the delete button twice to discard one item and its preview. Retargeting shows **Update note** and **Cancel**. Either brings back your previous unfinished selection and instruction. Pending items reload from markdown; unfinished selections stay in this tab. Closing the toolbar leaves pins and pending previews on the page. If a component disappears, its preview waits until the locator can be resolved again.

## MCP tools

| Tool | Result |
|---|---|
| `open_review({url})` | Starts the proxy and opens the browser. Returns the browser URL. |
| `wait_for_batch({})` | Waits for the reviewer to submit a batch. One outstanding wait per review; other tools can still be called. |
| `report_progress({message})` | Shows progress on the page. |
| `ask_user({question})` | Displays a question and waits for `{answer}`. |
| `finish_batch({message})` | Shows the result, reloads the page once. |
| `close_review({})` | Stop the review proxy. Saved notes remain. Disconnecting stdio also closes the proxy. |
| `list_notes`, `get_note`, `update_note` | List markdown notes, read a note with its screenshot, or set its reply and done flag. Work without an open proxy too. |
| `note_dom`, `page_console`, `check_page` | Inspect the target or console in an open tab, or request a page and report its status and tab errors. |

Leave the wait open while reviewing. If it ends without a result, call `wait_for_batch` again or repeat the same `ask_user` question. Cancelling frees the wait immediately. A batch or answer received between calls stays queued as long as the review proxy is open.

`wait_for_batch` returns MCP `structuredContent` and the same JSON in a text content block. Shape: `{ "version": 1, "id": "<batch UUID>", "notes": [...] }`. Each item has its own `id`, `type`, `page`, `url`, `body`, optional `target`, `from`/`to`, screenshot/sketch paths and markdown file. Missing runtime info means unavailable. Clients should ignore unknown fields and support future note types.

Compound items add `targets`, document-space `regions` (`[x,y,width,height]`, zero-size for a point) and `drawings` (arrow/line endpoints, pen points, or positioned label text). `target` remains the first element for older readers. An `edit` has ordered `changes`: `{target: 0, property: "text", before: "Send", after: "Publish"}` addresses `targets[0]`. Movement is `translate`, size is `width`/`height`, colours are `color`/`background-color`, deletion is `display: none`, and `siblingIndex` is the zero-based element index under the same parent. Preserve the intent, using the app's components and styles.

Markdown under `.redline/pages/` stays authoritative. Asset paths are relative to the page file. Ticking `### [x]` and writing a `> ` reply by hand also updates the overlay. `finish_batch` reports the batch result; close individual notes with `update_note`.
