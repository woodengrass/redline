# Commands and defaults

Last updated: 2026-12-10

| Input | Meaning |
|---|---|
| `redline open <dev-server-url>` | Open a standalone review from the current app directory. Ctrl+C stops forwarding. |
| `redline mcp [project-directory]` | Serve tools over stdin/stdout. Default working directory: current directory. |
| URL | `http:` or `https:` on localhost, `127.0.0.1` or `[::1]`. The initial path, query and fragment are preserved. |
| Proxy address | `http://127.0.0.1` on a free port. |
| Browser | System opener; `BROWSER` may name a browser executable. |
| Notes directory | `.redline/` at the nearest Git root, else in the working directory. In a monorepo the app folder distinguishes page files. |
| Listen / question timeout | 20 seconds; the tool returns a retry instruction. |
| Overlay | Alt+Shift+R; draggable launcher; DOM screenshots by default. Tab capture is available from the notes panel when the browser supports it. |
