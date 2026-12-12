# Redline contributor guide

Last updated: 2026-12-12

Read [GOALS.md](GOALS.md) for scope. Redline is a local visual review tool. The running agent opens a proxy and waits over stdio MCP. The app under review has no Redline dependency or configuration.

This is the `woodengrass/redline` fork. Keep `origin` (`woodengrass/redline`) as the only remote. Never push or open pull requests, issues, or releases against upstream `umage-ai/redline`. Always pass `--repo woodengrass/redline` to `gh` for repository operations, even though the local default already points to the fork.

## Docs map

| File | Subject | Cap |
|---|---|---|
| [docs/STATE.md](docs/STATE.md) | Current capabilities, tests and gaps | 150 |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Numbered decisions and supersessions | 200 |
| [docs/LEARNINGS.md](docs/LEARNINGS.md) | Gotchas and guarding tests | 200 |
| [docs/SETUPS.md](docs/SETUPS.md) | Registering the local MCP server | 200 |
| [docs/OPTIONS.md](docs/OPTIONS.md) | Commands and defaults | 150 |
| [docs/FRAMEWORKS.md](docs/FRAMEWORKS.md) | Runtime target evidence | 150 |
| [docs/USAGE.md](docs/USAGE.md) | Reviewer workflow, tools and batch data | 200 |
| [skill/SKILL.md](skill/SKILL.md) | Agent contract for applying notes | 120 |

Keep docs current in the same change as behavior: update STATE and the relevant user-facing pages, record new choices in DECISIONS, and non-obvious failures and guards in LEARNINGS. Date touched docs. Markdown changes also update `src/server/format.ts`, the skill and format tests.

## Project Commands

```sh
npm ci                      # use the Node version in .nvmrc for development and tests
npm run build               # dist/cli.js, dist/client.js and the lazy DOM capture chunk
npm run dev                 # rebuild on source changes
npm run typecheck
npm run lint                # scan source with the ast-grep rules in rules/
npm run test:rules          # run accepting and rejecting snippets in test/rules/
npm test                    # unit tests and documentation checks
npm run check:docs
npm run test:e2e            # rebuild and test Chrome through the proxy
fnm exec --using=24 npm run check  # types, lint, rule tests, unit, docs, build, e2e
node dist/cli.js mcp [project-directory]
```

E2e uses an unmodified static page, Vite React and SvelteKit (ports 5199–5201). `PW_PORT_OFFSET` moves the upstream ports. `PW_CHROMIUM=1` uses Playwright's bundled browser. Proxies use ephemeral ports.

CI runs `npm run check` on every pull request and push to `main`. Wait for the `check` job with `gh pr checks <number> --repo woodengrass/redline --watch --fail-fast`. After changing a CI action reference, regenerate the lockfile with `gh actions-lock .github/workflows/ci.yml`.

## Architecture and invariants

- `src/cli.ts` starts `src/mcp.ts` on stdio. Stdout carries only JSON-RPC. MCP calls can overlap: a waiting call must not block other messages.
- `src/server/proxy.ts` owns the loopback listener and upgrade forwarding. Stream non-HTML bodies, including SSE. Only HTML responses are buffered for injection. Bind and validate the local Host; `/__redline/` is reserved for the overlay.
- `src/server/handler.ts` owns the note and page endpoints. Mutations need `x-redline: 1`. `review.ts` owns pending batches, questions, progress and completion; `live.ts` lets open tabs answer console/DOM queries.
- `src/server/store.ts` serializes read–modify–write mutations in `.redline/`. `format.ts` keeps markdown round-trippable: hand-edited checkboxes and replies survive the next overlay write.
- `src/client/mount.ts` assembles the overlay in an open shadow root. `anchor.ts` describes/re-resolves elements, `shield.ts` isolates picking and typing, `draft.ts` saves comments/text/sketches, `review.ts` handles batch submission and questions. Pick on pointerup so disabled controls work.
- The browser records intent; only the connected coding agent changes project source. No source-stamp transforms, framework setup, terminal management, cloud backend or embedding API.
