# State

Last updated: 2026-12-22

The coding agent starts Redline's local reverse proxy with `open_review` over stdio MCP. Historical framework integrations describe a different launch model.

| Working flow | Coverage |
|---|---|
| Replacement fields leave the target visible. Notes previews replacement text on input and restores the saved value on Escape. | `test/e2e/notes.spec.ts` |
| IME confirmation is separate from Enter shortcuts; Chrome composition through Chinese batch delivery, keyCode 229 and Safari event ordering | `test/e2e/notes.spec.ts`, `ime-enter` rule |
| Static HTML injection; element and page comments, text suggestions, sketches, screenshots, mobile input and notes panel | `test/e2e/overlay.spec.ts`, `mobile.spec.ts`, `capture.spec.ts` |
| React/Vite HMR through the proxy WebSocket without losing the app counter | `test/e2e/review.spec.ts` |
| Next.js 16 HMR through a loopback IP URL without losing the app counter; dev-overlay font loads | `test/e2e/review.spec.ts`; Chrome 158 on a Next.js 16 dev site |
| SSR SvelteKit review: stdio client opens proxy, receives a batch from the Notes panel, posts progress, asks a question, then finishes and waits again with the result still visible | `test/e2e/review.spec.ts` |
| Pins sample nearby controls and cluster when they cannot separate. Root scrolling translates pins together when possible. A new placement during root scroll can reuse samples younger than 500 ms across viewport crossings and target reconciliation. Pins recheck neighbors after scrolling settles, on stationary refresh, on resize and on inner scroll. At 320 px a Save draft pin leaves Delete clear without measuring offscreen controls. Narrow touch cards give the target label its own row with 40px action buttons below; the toolbar keeps Notes and Close reachable with truncated progress. Cluster lists and full progress work with and without native popovers. Done notes lose their pins and highlights even with Show done enabled. Pins and both card states meet 4.5:1 contrast. | `test/e2e/pins.spec.ts`, `accessibility.spec.ts`, `overlay.spec.ts`, `mobile.spec.ts`, `review.spec.ts` |
| Long stdio waits keep other tools responsive, send tokened progress and release on cancellation; batches and answers can arrive between calls | `test/unit/mcp.test.ts` |
| Reviewer close removes this app’s completed notes and assets, preserves open work, ends pending or subsequent waits and returns the tab to the app. Cancel keeps the review running. | `test/unit/mcp.test.ts`, `test/e2e/review.spec.ts` |
| Revision tokens protect delayed completions across batches and MCP restarts; finishing and agent questions are exclusive; delayed answers cannot satisfy a later question | `test/unit/mcp.test.ts` |
| Redirects, cookie headers, compressed pages and streaming SSE | `test/unit/proxy.test.ts` |
| Markdown round-trip, replies, note tools and attached screenshots | `test/unit/format.test.ts`, `mcp.test.ts` |
| Retrying a note create returns the existing note and keeps discussion; a reused ID with different content conflicts | `test/unit/mcp.test.ts`; redo through Chrome 159 and a stdio MCP proxy |
| Local MCP processes sharing one note store keep every acknowledged write. Lock acquisition recovers dead holders and cleans up dead waiters. Polls read complete pages during writes, replacement preserves file permissions, and identical create retries repair the index. | `test/unit/store-process.test.ts`; two stdio MCP proxies on one project |
| Compound selection and individual part removal, marquee, points/regions, label/pen/arrow/line, draft-preserving retargeting, instruction validation/focus, group reorder and revising/removing an edit | `test/e2e/overlay.spec.ts` |
| Contextual Undo, independent mark history and selection-only retarget gestures, including Cancel over an existing draft | `test/e2e/notes.spec.ts` |
| Mark-only pins, full drawing previews and direct Redraw with single-step undo | `test/e2e/notes.spec.ts` mark pin |
| Sketch and Edit share a canvas, colour palette and mark history. Uncaptioned marks block Submit. Sketch revisions update document coordinates, SVG and capture, including imported viewport-only sketches. | `test/e2e/notes.spec.ts`, `overlay.spec.ts`, `mobile.spec.ts`, `test/unit/format.test.ts` |
| Marquee excludes clipped log rows, hidden and covered elements, and sends the visible outer card once | `test/e2e/notes.spec.ts` |
| Word-sized marquee with live count, empty-region recovery, parent selection, small moves, explicit bulk replacement, blank deselection and drawing-only Notes labels. Resize reports visible bounds and supports focused arrows; submitted values keep fractions. | `test/e2e/notes.spec.ts` canvas gestures |
| Reorder previews insertion, accepts gaps, uses arrows and earlier/later controls, explains mixed groups and scrolls nested lists by wheel or held drag | `test/e2e/notes.spec.ts`, `overlay.spec.ts`, `preview.spec.ts` |
| Comment, held sketch gesture, sketch label, reply and held nudge protection; mobile draft focus, app-wide draft checks and submission, multiline retargeting, revisions before and after completion, tab conflicts, exclusive note editors across routes, zoom refresh and revised captures | `test/e2e/notes.spec.ts`, `test/unit/format.test.ts` |
| Draft and gesture transitions through both submits, reload, SPA navigation, Open page, mode switch and close; held two-tab commands and answers, including repeated prompts; a late review status leaves the newer question and its typed answer intact | `test/e2e/notes.spec.ts`, `test/unit/mcp.test.ts` |
| Type-checked work policies and revision-bearing commands; ast-grep checks storage, HTTP, edit history, navigation and native Popover boundaries in CI | `npm run check`, `test/rules/` |
| Browser text on repeated labels, colours, changed-target pins, movement summaries, move/nudge, resize, delete, undo/redo; HMR and full reload; mixed batch and preview retirement | `test/e2e/review.spec.ts`, `notes.spec.ts` |
| Preview anchors survive source normalization and revisions; edits follow IDs through recycled React nodes, preserve replacement markup, and move by the requested distance from percentage and `calc()` offsets | `test/e2e/notes.spec.ts` |
| Raw legacy Markdown replays once and survives undo/rewrite. Each Undo restores the preceding reorder; app-inserted siblings stay in place. Pins, outlines and `note_dom` share preview identity through legacy compaction, replacement, React reuse and SvelteKit HMR. Read-only comments match main’s locator behavior across previewed text, source adoption, reload, HMR, reordered sections, navigation and node reuse. SVG targets can be pinned, outlined and inspected. | `test/e2e/preview.spec.ts` |
| Nested text replacements give the inner target first claim on shared text nodes. Text replay preserves SVG and hidden descendants and uses pre-preview names to keep ARIA-labelled targets bound. Unchanged reconciliation leaves the app DOM alone. | `test/e2e/preview.spec.ts` |
| Scaled and transitioning movement agrees with saved values, summary and PNG; scaled resize follows screen distance and saves CSS dimensions. Undo restores inline priorities. Zoom, picker and inline editor catch up after a held poll and 304. | `test/e2e/preview.spec.ts`, `notes.spec.ts` |
| Text previews preserve framework-owned nodes through Fast Refresh; drag, nudge and colour undo work with CSS transitions; transparent backgrounds can be replaced with the picker's initial grey | `test/e2e/preview.spec.ts` |
| Chromium's native colour picker previews the whole selection; accepting saves one edit and screenshot, including before Submit or leaving Edit. Escape restores the previous colours, including transparent backgrounds. | `test/e2e/review.spec.ts` |
| Transparent, translucent and mixed colour swatches | `test/e2e/overlay.spec.ts` |
| Keyboard repeats preview and save on release; queued gestures retain their own positions in screenshots | `test/e2e/overlay.spec.ts` |
| Pending adjustments merge by bound element and property, including across resize, re-picks and multi-selection. Undo steps through gestures and pencil values after reload, caption revisions and discussed reversions. Repeated sibling moves preserve stacked Undo and custom instructions. Sketch cannot hide Edit drafts or revisions from Submit. Queued and delivered edits stay separate from new gestures. | `test/e2e/notes.spec.ts`, `overlay.spec.ts`, `preview.spec.ts`, `review.spec.ts` |
| Draggable menu leaves the click-to-focus resize handle reachable, fits wrapped instructions and reserves room for native colour controls on desktop and at 390 px, with a live sample for oversized selections. Page and recent swatches save directly through edit history. | `test/e2e/overlay.spec.ts`, `notes.spec.ts` |
| Pending Next.js edits replay after React hydration | Delayed React hydration in `test/e2e/review.spec.ts`; Chrome 158 on a Next.js 16 dev site |
| Closed overlays skip outline observation and fast refresh on pages without pins; SPA navigation and HMR still update pins and pending previews | `test/e2e/review.spec.ts` |
| DOM screenshots load the renderer on demand and preserve inline SVG backgrounds without requesting their internal fragments; tab capture skips that renderer | `test/e2e/capture.spec.ts` |

The dev server remains independent. OpenCode and Claude Code can wait for batches and answers in a single tool call. The proxy and batch/question state live only in memory; saved notes and assets survive process exit. Browser target resolution uses runtime metadata and DOM locators. Framework-generated file locations are optional.

Saved Markdown notes retain unrecognized anchor fields when rewritten, including metadata from retired integrations and legacy `file` and `revision` fields. The API computes its own file path and revision token.

Strict application CSP can prevent a same-origin overlay script from running. Absolute HMR URLs explicitly hard-coded in a dev server's config may connect directly to that server. Only local, trusted HTTPS upstream certificates are supported. DOM captures can miss video, cross-origin tiles and WebGL; use tab capture where available. Chromium is the tested browser.

Direct edits replay against DOM locators. Legacy and current previews keep their page-local binding while the live element still has evidence of the same identity. Ambiguous replacements suspend the preview; indistinguishable items may require re-selection. Read-only comments use main’s saved-locator resolution. Drawings are anchored to document coordinates, so a responsive layout change may move content relative to them. See [review gestures](USAGE.md).
