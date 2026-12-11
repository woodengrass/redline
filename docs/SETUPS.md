# Connect your coding agent

Last updated: 2026-12-11

Start the app normally. Register Redline once with the agent that will edit the project. The entry point is `node dist/cli.js mcp [project-directory]`. With no directory argument, the stdio server uses its current working directory. No setup command needs to run in the reviewed repository.

Run `npm ci && npm run build` in the `woodengrass/redline` checkout, then replace `/absolute/path/to/redline` in the examples with its path. Register the built CLI directly; this fork does not publish to npm.

**OpenCode V2** — merge into `~/.config/opencode/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": { "servers": { "redline": {
    "type": "local", "command": ["node", "/absolute/path/to/redline/dist/cli.js", "mcp"]
  } } }
}
```

No timeout setup is needed. OpenCode's [default MCP execution limit](https://opencode.ai/docs/mcp-servers/#timeouts) is 12 hours.

**Claude Code** — user-scope registration:

```sh
claude mcp add --scope user --transport stdio redline -- node /absolute/path/to/redline/dist/cli.js mcp
```

Equivalent MCP configuration (merge the server entry, for example in a Claude Code `.mcp.json`):

```json
{ "mcpServers": { "redline": { "type": "stdio", "command": "node", "args": ["/absolute/path/to/redline/dist/cli.js", "mcp"] } } }
```

According to the [Claude Code MCP reference](https://code.claude.com/docs/en/mcp#time-limits-on-mcp-tool-calls), stdio calls time out after 30 minutes without a response or progress, and progress resets that idle timer. Redline sends progress when the client provides a progress token. A per-server `timeout` in milliseconds in `.mcp.json` caps the whole call even with progress; without it, Claude Code uses `MCP_TOOL_TIMEOUT` (about 28 hours if unset). If your client is running without progress, launch Claude Code with `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT=0` to disable its idle limit.

In interactive Claude Code, long MCP calls in the main conversation [move to a background task](https://code.claude.com/docs/en/mcp#automatic-backgrounding-of-long-tool-calls) after about two minutes, and the result arrives when the call finishes. To stay idle during review, tell Claude to wait for that result.

Ask your existing agent to open Redline on the app URL and wait for feedback. It calls `open_review` and `wait_for_batch`. Redline does not start an agent, manage a model or require a terminal inside the page.
