# Connect your coding agent

Last updated: 2026-12-11

Start the app normally. Register Redline once with the agent that will edit the project. The stdio server runs in the project directory; you can also give `mcp` an explicit project directory. No setup command needs to run in the reviewed repository.

Run `npm ci && npm run build` in the Redline checkout, then replace `/absolute/path/to/redline` in the examples with the path to that checkout.

**OpenCode V2** — merge into `~/.config/opencode/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": { "servers": { "redline": {
    "type": "local", "command": ["node", "/absolute/path/to/redline/dist/cli.js", "mcp"]
  } } }
}
```

**Claude Code** — user-scope registration:

```sh
claude mcp add --scope user --transport stdio redline -- node /absolute/path/to/redline/dist/cli.js mcp
```

Equivalent MCP configuration (merge the server entry, for example in a Claude Code `.mcp.json`):

```json
{ "mcpServers": { "redline": { "type": "stdio", "command": "node", "args": ["/absolute/path/to/redline/dist/cli.js", "mcp"] } } }
```

**Codex**: `codex mcp add redline -- node /absolute/path/to/redline/dist/cli.js mcp`. Other clients use the same stdio command.

Ask your existing agent to open Redline on the app URL and wait for feedback. It calls `open_review` and `wait_for_batch`. Redline does not start an agent, manage a model or require a terminal inside the page.
