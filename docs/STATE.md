# State

Last updated: 2026-12-12

The coding agent starts Redline's local reverse proxy with `open_review` over stdio MCP. Historical framework integrations describe a different launch model.

| Working flow | Coverage |
|---|---|
| Static HTML injection; element and page comments, text suggestions, sketches, screenshots, mobile input and notes panel | `test/e2e/overlay.spec.ts`, `mobile.spec.ts`, `capture.spec.ts` |
| React/Vite HMR through the proxy WebSocket without losing the app counter | `test/e2e/review.spec.ts` |
| Next.js 16 HMR through a loopback IP URL without losing the app counter; dev-overlay font loads | `test/e2e/review.spec.ts`; Chrome 158 on a Next.js 16 dev site |
| SSR SvelteKit review: stdio client opens proxy, receives a batch from the Notes panel, posts progress, asks a question and finishes | `test/e2e/review.spec.ts` |
| Pins leave nearby controls clear when space allows and cluster when they cannot separate. At 320 px the toolbar shows truncated progress and keeps Notes and Close reachable. Cluster lists and full progress work with and without native popovers. Pin and card text meet 4.5:1 contrast in open and done states. | `test/e2e/accessibility.spec.ts`, `overlay.spec.ts`, `mobile.spec.ts`, `review.spec.ts` |
| Long stdio waits keep other tools responsive, send tokened progress and release on cancellation; batches and answers can arrive between calls | `test/unit/mcp.test.ts` |
| Revision tokens protect delayed completions across batches and MCP restarts; finishing and agent questions are exclusive | `test/unit/mcp.test.ts` |
| Redirects, cookie headers, compressed pages and streaming SSE | `test/unit/proxy.test.ts` |
| Markdown round-trip, replies, note tools and attached screenshots | `test/unit/format.test.ts`, `mcp.test.ts` |
| Compound selection and individual part removal, marquee, points/regions, label/pen/arrow/line, draft-preserving retargeting, instruction validation/focus, group reorder and revising/removing an edit | `test/e2e/overlay.spec.ts` |
| Comment, sketch label, reply and held nudge protection; mobile draft focus, app-wide submission, revisions before and after completion, tab conflicts, exclusive note editors across routes, zoom refresh and revised captures | `test/e2e/notes.spec.ts`, `test/unit/format.test.ts` |
| Browser text on repeated labels, colours, changed-target pins, movement summaries, move/nudge, resize, delete, undo/redo; HMR and full reload; mixed batch and preview retirement | `test/e2e/review.spec.ts`, `notes.spec.ts` |
| Preview anchors survive source normalization and revisions; edits follow IDs through recycled React nodes, preserve replacement markup, and move by the requested distance from percentage and `calc()` offsets | `test/e2e/notes.spec.ts` |
| Native colour picker previews the whole selection; closing saves one edit and screenshot before Submit or leaving Edit, and Escape cancels | `test/e2e/review.spec.ts` |
| Transparent, translucent and mixed colour swatches | `test/e2e/overlay.spec.ts` |
| Keyboard repeats preview and save on release; queued gestures retain their own positions in screenshots | `test/e2e/overlay.spec.ts` |
| Draggable contextual tool menu stays in view and leaves the larger resize hit target reachable | `test/e2e/overlay.spec.ts` |
| Pending Next.js edits replay after React hydration | Delayed React hydration in `test/e2e/review.spec.ts`; Chrome 158 on a Next.js 16 dev site |
| Closed overlays skip outline observation and fast refresh on pages without pins; SPA navigation and HMR still update pins and pending previews | `test/e2e/review.spec.ts` |
| DOM screenshots load the renderer on demand and preserve inline SVG backgrounds without requesting their internal fragments; tab capture skips that renderer | `test/e2e/capture.spec.ts` |

The dev server remains independent. OpenCode and Claude Code can wait for batches and answers in a single tool call. The proxy and batch/question state live only in memory; saved notes and assets survive process exit. Browser target resolution uses runtime metadata and DOM locators. Framework-generated file locations are optional.

Saved Markdown notes retain unrecognized anchor fields when rewritten, including metadata from retired integrations.

Strict application CSP can prevent a same-origin overlay script from running. Absolute HMR URLs explicitly hard-coded in a dev server's config may connect directly to that server. Only local, trusted HTTPS upstream certificates are supported. DOM captures can miss video, cross-origin tiles and WebGL; use tab capture where available. Chromium is the tested browser.

Direct edits replay against DOM locators, not component state. A pick stays bound to its live element while its recorded identifiers match. When that element is replaced, an ambiguous locator suspends the preview; indistinguishable items may require re-selection. Drawings are anchored to document coordinates, so a responsive layout change may move content relative to them. See [review gestures](USAGE.md).
