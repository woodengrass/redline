# Commands and defaults

Last updated: 2026-12-11

| Input | Meaning |
|---|---|
| `redline open <dev-server-url>` | Open a standalone review from the current app directory. Ctrl+C stops forwarding. |
| `redline mcp [project-directory]` | Serve tools over stdin/stdout. Default working directory: current directory. |
| URL | `http:` or `https:` on localhost, `127.0.0.1` or `[::1]`. The initial path, query and fragment are preserved. |
| Proxy address | `http://127.0.0.1` on a free port. |
| Browser | System opener; `BROWSER` may name a browser executable. |
| Notes directory | `.redline/` at the nearest Git root, else in the working directory. In a monorepo the app folder distinguishes page files. |
| Batch / question wait | One call waits for the submission or answer. Redline sends MCP progress every 15 seconds if the caller provided a progress token. After 11 hours without a result it returns a retry instruction; a client may cut off the call sooner. |
| Overlay | Alt+Shift+R; draggable launcher; DOM screenshots by default. Tab capture is available from the notes panel when the browser supports it. |
