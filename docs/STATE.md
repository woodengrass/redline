# State

Last updated: 2026-12-10

Redline now runs as a local reverse proxy. This branch is not an npm release. Earlier npm packages and historical framework integrations describe a different launch model.

| Working flow | Coverage |
|---|---|
| Static HTML injection; element and page comments, text suggestions, sketches, screenshots, mobile input and notes panel | `test/e2e/overlay.spec.ts`, `mobile.spec.ts`, `capture.spec.ts` |
| React/Vite HMR through the proxy WebSocket without losing the app counter | `test/e2e/review.spec.ts` |
| SSR SvelteKit review: stdio client opens proxy, waits for batch, posts progress, asks a question and finishes | `test/e2e/review.spec.ts` |
| Redirects, cookie headers, compressed pages and streaming SSE | `test/unit/proxy.test.ts` |
| Markdown round-trip, replies, note tools and attached screenshots | `test/unit/format.test.ts`, `mcp.test.ts` |

The dev server remains independent. The proxy and batch/question state live only in memory; saved notes and assets survive process exit. Browser target resolution uses runtime metadata and DOM locators. Framework-generated file locations are optional.

Strict application CSP can prevent a same-origin overlay script from running. Absolute HMR URLs explicitly hard-coded in a dev server's config may connect directly to that server. Only local, trusted HTTPS upstream certificates are supported. DOM captures can miss video, cross-origin tiles and WebGL; use tab capture where available. Chromium is the tested browser.

Phase 2 covers multi-target and region selection, browser-side direct edits and undo, annotation tools and draft survival across HMR. See [project goals](../GOALS.md).
