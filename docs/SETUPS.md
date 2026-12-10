# Connect your coding agent

Last updated: 2026-12-10

Start the app normally. Register Redline once with the agent that will edit the project. The stdio server runs in the project directory; you can also give `mcp` an explicit project directory. No setup command needs to run in the reviewed repository.

**OpenCode V2** — merge into `~/.config/opencode/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": { "servers": { "redline": {
    "type": "local", "command": ["npx", "-y", "@umage.ai/redline", "mcp"]
  } } }
}
```

**Claude Code** — user-scope registration:

```sh
claude mcp add --scope user --transport stdio redline -- npx -y @umage.ai/redline mcp
```

Equivalent MCP configuration (merge the server entry, for example in a Claude Code `.mcp.json`):

```json
{ "mcpServers": { "redline": { "type": "stdio", "command": "npx", "args": ["-y", "@umage.ai/redline", "mcp"] } } }
```

**Codex**: `codex mcp add redline -- npx -y @umage.ai/redline mcp`. Other clients use the same stdio command. For this unpublished branch, use `node` as the command and `["/absolute/path/to/redline/dist/cli.js", "mcp"]` as its arguments instead.

Ask your existing agent to open Redline on the app URL and wait for feedback. It calls `open_review` and `wait_for_batch`. Redline does not start an agent, manage a model or require a terminal inside the page.
