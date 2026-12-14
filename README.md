# Redline

Last updated: 2026-12-15

Redline puts a visual editing toolbar on a running local web app. Try changes directly on the page, annotate several targets with one instruction, then submit everything together to the coding agent you're already talking to. The agent changes the source; the page shows its progress, questions and result.

Start your app normally. In your agent session, ask **“Open Redline on http://localhost:5173 and wait for my feedback.”** Register the [stdio MCP server](docs/SETUPS.md) once first. The agent opens a browser on a temporary loopback proxy. The app needs no dependency, plugin, rebuild or config change.

Build Redline from this checkout with `npm ci && npm run build`.

Click the launcher or press **Alt+Shift+R**. Press **C** to pin a comment, **T** to suggest replacement text, **S** to sketch, **N** to see notes. Save as many as you need, then choose **Submit batch** in the toolbar or Notes panel. Your original dev server remains available at its own URL. Closing the proxy leaves the saved markdown and images in `.redline/`.

**E** switches between browse and edit. Click, modifier-click or drag a marquee; add regions, arrows, lines, pen strokes and labels from the nearby menu. Double-click to type, drag to move, use arrows to nudge, drag the corner to resize, pick colours, reorder siblings or press Delete. Ctrl/Cmd+Z undoes a mark while annotating or a live edit otherwise; add Shift to redo. Repeated adjustments to one property share one pending note. These are browser previews until your agent implements them.

- [Agent setup](docs/SETUPS.md) · [Reviewer and agent workflow](docs/USAGE.md)
- [Frameworks and target information](docs/FRAMEWORKS.md) · [Commands and defaults](docs/OPTIONS.md)
- [Current scope and limitations](docs/STATE.md) · [Contributor guide](AGENTS.md)

MIT licensed.
