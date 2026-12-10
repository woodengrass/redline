# Goals

## Goals
- A visual interface for vibe coding: the user works directly on the running web page and the tool carries the intent to a coding agent precisely, so the user does not translate screen problems into prose or switch between browser and agent.
- Selection: hover highlight, click, multi-select (non-adjacent), marquee select, free regions not bound to elements; several targets can share one instruction.
- Direct edits applied live in the browser only (text, delete, move, resize, text/background colour, reorder, batch, undo/redo), recorded as before/after; the agent writes them into source.
- Annotation: point, rectangle, freehand, arrow/line, text; compound notes; an input box appears right next to the selection.
- Many edits and notes per page, each viewable/editable/undoable, submitted to the agent in one batch as structured data; results re-shown after the agent finishes; pending work survives HMR.
- Agents: OpenCode first; attach to the user's existing agent session over MCP (listen mode) instead of starting one; wake it, show its status, answer its questions in the page; keep MCP open for Claude Code, Codex and others.
- Started by the agent when needed (`redline open <url>` / MCP tool): a local proxy in front of any dev server injects the overlay. Any framework, no project changes, light footprint.

## Non-goals
- Writing source code itself (no source parser or rewrite engine), a full CSS editor, layer manager, vector drawing tool, component library, site builder or Figma replacement.
- Building an agent or managing models; cloud accounts, remote stores, multi-user collaboration.
- Any editing feature that costs more effort than telling the agent.
- Framework plugins, .NET, the embedded overlay package, extension API, agent terminal panel, voice (removed 2026-12-10).

## Constraints
- Local first, no third-party cloud services. Chromium first, keep Safari/Firefox working.
- Minimal floating toolbar, no large permanent sidebar, contextual options, shortcuts; common actions in 1–5 s; no HTML/CSS knowledge needed.
- Notes stay in the project's `.redline/` (gitignored).
