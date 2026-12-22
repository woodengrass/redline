# Decisions

Last updated: 2026-12-22

Active decisions retained below. Earlier framework, hosting, source-writer, package and agent-management decisions are superseded by D73–D75; their original text is in Git history.

## D2 — Markdown is the source of truth, with JSON anchors in HTML comments; D3 — `.redline/` is gitignored (2026-10-13)
- **Decision:** one `.md` per page; each note is a `### [ ]` heading, a `<!-- redline {json} -->` anchor, the body and a `> ` reply. No separate JSON store. **Why:** agents read, grep, diff and edit it directly; humans can read it. The format is modelled on an earlier in-house slide-review tool (a REVIEW.md checklist with sketches, applied by an agent skill), where it had already proven itself. **D3:** Feedback is a local work queue: the proxy creates `.redline/.gitignore` so its files stay untracked.

## D8 — DOM screenshots by default, tab capture opt-in (2026-10-13)
- **Decision:** modern-screenshot renders the viewport (page and inner scroll offsets recreated); a panel toggle switches to `getDisplayMedia`. **Why:** no prompt in the common case; tab capture is pixel-perfect (WebGL, maps) but Chrome asks once per page load.
## D12 — Toggle with Alt+Shift+R; single-letter keys only while the overlay is open (2026-10-13)
- **Decision:** a global chord (`hotkey` option) opens and closes the overlay; `C`/`T`/`S`/`N`/`Esc` only while it's open and focus isn't in a field; a launcher button by default (`launcher: false`). **Why:** the slide-review tool's bare letters collided with typing and app shortcuts.

## D14 — Shield the app from the overlay's own events (2026-10-15)
- **Decision:** `shieldApp` (`src/client/shield.ts`) hides overlay input from the app: bubble listeners are cut at the host, document capture listeners at `window` (our pointerdown/pointerup/keydown are re-dispatched as non-composed copies inside the shadow root; with a closed root the real target comes from the shadow root: focused element for keys, `elementFromPoint` for pointers), and app blur/focusout/pointerout towards the overlay are hidden. Opening the overlay only blurs text fields, quietly. **Why:** dropdowns, popovers and comboboxes close on any outside press, focus move or Escape, so reviewers couldn't comment on them. Alternatives: an iframe toolbar (window blur still closes Headless UI menus) or a "comment in 3 s" timer (clumsy; still a fallback for CSS `:hover` menus, which no event shield can keep open). **Revisit if:** an app listens on `window` in the capture phase before Redline loads, or a kit dismisses on `click` in the capture phase without a preceding pointerdown.
## D15 — Saving a note returns to idle (2026-10-15)
- **Decision:** after saving a comment or text note the mode goes back to idle (sketch already did); cancelling keeps the mode, which usually means re-picking. **Why:** staying in comment mode made the next tap another note instead of using the app (open a menu, navigate); `C` starts the next one. **Revisit if:** people batch many comments in a row and ask for a "keep mode" option.
## D17 — Monorepos: one `.redline/` at the repo root, notes tagged per app (2026-10-15)
- **Decision:** root stays the nearest `.git`. Each handler derives `app` from its dev server folder relative to root (`apps/web`). The server stamps it on new notes, page files get an app prefix (`apps-web--index.md`), INDEX.md gains an App column, and the overlay pins/numbers only its own app's notes. **Why:** agents usually run at the repo root and need one inbox; repo-relative source paths also cover shared packages. A `.redline/` per app would split the inbox and need per-app guides. Single-app repos keep their old file names.
## D18 — No hint line above the toolbar; extras in tooltips (2026-10-15)
- **Decision:** no per-mode hint over the page; buttons show their keys, tooltips carry Alt+click = parent, Shift+click = whole page, Ctrl+Z, Esc, and the popover's **↑ Parent** / **Page** cover touch. **Why:** it repeated the key labels and sat over the app. **Revisit if:** new users miss the modifiers (then a one-time tip).
## D73 — A loopback proxy is the only launch model
Run alongside any local HTML-serving dev server. No project dependencies or build changes: forward app traffic, inject the overlay only into HTML, preserve live reload. Runtime framework information and DOM locators replace compiler stamps. Supersedes D1, D5, D7, D10, D23, D43, D48 and D60.

## D74 — One local tool and one markdown store
Remove framework integrations, .NET, the remote hub, embedding, customization and extension APIs, source writers, voice, terminal/bridge packages and promotional apps. Keep annotations, markdown and screenshots. Supersedes D6, D19–D21, D24–D26, D30–D36, D40–D47, D49–D54, D60–D64 and D70–D71 wherever they prescribe those features.

## D75 — The existing coding session listens over stdio MCP
An explicit page submission wakes the agent with a versioned batch. Progress, questions, answers and completion go through that same session. The agent edits the source and finishes; the page reloads. No agent subprocess or model management. Supersedes D16/D22 setup, D37, D53–D59 and D66–D69 session management; retains D65's live-page queries. D78 supersedes the original short bounded wait.

## D76 — Additive batch fields; one instruction can span elements and document space
Keep version 1 and the primary `target` for existing notes and pins. Add `targets`, `regions`, `drawings` and per-target `changes`; no parallel draft file or source patches. Use document coordinates so scrolling during selection does not mix coordinate systems.

## D77 — Replay intent, release only submitted previews
The browser composes unfinished changes in markdown order over the page's own nodes and inline declarations. Re-resolve replaced nodes after DOM mutations; restore the underlying declaration or nodes when a preview is discarded. Finishing marks submitted differences as preview-finished before reloading; this is independent of checking the note or replying. An edit made after submission remains live. Edit mode stays active across a series of gestures; D15 still applies to the individual comment/text suggestion shortcuts.

## D78 — Let the agent idle in one stdio MCP call (2026-12-11)
Source: user

Keep a single blocking call until the reviewer submits a batch or answers a question. Use standard MCP progress when the request provides a token; do not use client-specific push. Retry is a fallback for unusually long waits or a client cutoff. Release cancelled or disconnected waits and keep submissions and answers received between calls while the proxy is open. Supersedes the short bounded wait in D75.

## D79 — Support OpenCode and Claude Code for review waits (2026-12-11)
Source: user

OpenCode is the primary client. Codex is out of scope because it has its own native browser-annotation feature.

## D80 — Reviews run only through the coding agent's stdio MCP connection (2026-12-11)
Source: user

Keep `node dist/cli.js mcp [project-directory]` as the sole entry point. The agent opens the proxy with `open_review`; the browser sends the batch through MCP. Retire standalone launch, the manual clipboard handoff and its browser exercise script. Replace the former panel action with **Submit batch**, sharing the toolbar's submission behavior, disabled states and tooltip.

## D81 — Present one HTTP hostname for loopback dev servers (2026-12-11)

Next.js 16.4.5 can reject HMR and fonts when it sees a numeric loopback origin. Send `localhost` in the upstream Host and translate only the review's own Origin and Referer to match. Keep the selected address for the connection and TLS identity, and translate redirects to either upstream spelling. This works without framework routes or changes to the reviewed project's allowlist.

## D82 — Load the DOM screenshot renderer on the first DOM capture (2026-12-11)

Serve the esbuild-split DOM renderer from the same loopback origin as the overlay. Pages that only browse, or only use native tab capture, do not download it. Keep the tab capture permission request in the direct user gesture; a first-use module fetch must not delay `getDisplayMedia`.

## D83 — Run overlay refresh work only where it is needed (2026-12-11)

Observe app layout only while live edit mode has element targets. Keep the pending-edit observer running when the toolbar is closed. Use same-document navigation events where supported and keep route polling on older browsers. Refresh pin geometry when there are pins to resolve, including when the launcher displays them with the toolbar closed. Closed toolbars still leave the page available to MCP queries and saved-note polling.

## D84 — Save one colour edit per native picker adjustment (2026-12-12)

Keep the browser's native picker. Preview intermediate values without saving. Where the browser exposes the open state, save after an outside press, Enter or an explicit work transition accepts the change; a bare close cannot distinguish Escape. Fall back to a final `change` or blur otherwise. Submit and mode switches wait for the save. The saved edit retains the values from before the adjustment.

## D85 — Retargeting suspends the unfinished selection (2026-12-12)

Keep one new-note draft in the tab while editing a saved note. **Update note** and **Cancel** return to that draft. Switching directly between saved notes asks before discarding the current edit. A saved retarget revision reopens the same note if an agent has already closed it, keeping its discussion.

## D86 — Releasing the arrow keys commits a movement gesture (2026-12-12)

Preview repeats as one movement until the held arrows are released. Queue each gesture separately and start its capture independently of the network save. Later input can queue during capture, but its position cannot enter an earlier screenshot.

## D87 — Keep the contextual controls accessible (2026-12-12)

Place the menu beside the visible selection if that leaves the resize handle, toolbar and Notes panel clear; otherwise dock it by the toolbar. A dragged menu keeps its position until that position is obstructed or the selection is cleared.

## D88 — Keep draft work in the tab and show the actual batch scope (2026-12-12)

Both Submit buttons count and send the current app's open notes across all its pages. The filter only changes the list. Preserve comments for the completion reload, keep unsent replies per note, and wait to reload when a draft still needs its live controls. Revisions need explicit save or cancel; discarding an entirely reverted edit retains its discussion as a closed comment. Human summaries belong to the browser; the batch keeps exact change values.

## D89 — Keep review actions together and expose crowded notes on demand (2026-12-12)

Let tool modes and review actions wrap as groups rather than scrolling the entire toolbar. Notes and Close keep their space; the status uses one line with the full message available on demand. Separate nearby pins in note order when there is room and use a count with a list when it would take too much space to show each pin.

## D90 — Complete only the delivered instruction (2026-12-12; superseded by D92)

Compare the `wait_for_batch` snapshot with the stored instruction, targets, annotations and changes inside the serialized mutation. Replies and completion flags are not instructions. Keep the agent's reply, but only close and retire a matching revision. Saving a revision after completion reopens it. This uses the existing batch rather than requiring agents or older markdown to supply a revision ID.

In a tab, the pencil and selection editor share one owner per note. Trying the other editor returns to the current draft. Removing the note releases its editor; discarding a reverted edit warns before losing an unsent reply.

## D91 — A pick owns its preview anchor (2026-12-12)
Source: user

Give each visual selection target a browser-only `anchorId`, preserved across gestures, saves, polling, revisions and compaction. For older notes, the note ID and target index supply a page-local key. Bind both to the resolved live node without adding DOM attributes. A connected node without a proven unique ID must still match its original label. A duplicate ID becoming unique does not prove identity; for weak locators, require compatible structure and original or known preview text, with no evidence pointing to a previously seen sibling. Suspend ambiguous previews and retry on mutations. Pins and `note_dom` use the same preview binding.

On reload, a bare saved ID selector records that the ID was unique when picked. An ID that is unique only now cannot take over a structurally anchored edit.

Keep the application's text nodes and descendants attached during a text preview, even for a multi-node replacement. Undo only restores parts still owned by the preview; an element already showing the requested value keeps its own DOM.

Supersedes the connected-anchor cache keyed by serialized locator data: normalization changes that key, and React can reuse a connected node for another item.

## D92 — Acknowledge the instruction and finish the batch by identity (2026-12-12)
Source: user

Require the delivered revision token on `update_note(done: true)` and match it against the stored instruction during the mutation. While a batch is active, it must contain that note and revision. Keep replies on mismatch; keep subsequent instructions open and their previews live. Replies, completion flags, screenshots and preview-only anchors do not change a revision. Compute the token without adding metadata to saved notes.

`finish_batch` identifies the batch by UUID and claims it before retiring matching previews; finishing and asking cannot overlap. The result stays visible while the agent waits again. Browser instruction saves, done toggles, discards and deletes require the displayed revision. Conflicts refresh the current notes and keep the draft. Serialize note reads with writes so a partial read cannot look like deletion.

The selection and pencil editors share one owner per app and note in a tab. Retargeting is available on the note's own page; it does not move the note between pages. Submit checks visual drafts across the app and offers to return to a draft on another route. Keep a pencil draft through SPA navigation; confirm before opening another page from Notes. An answer is tied to the question that displayed its form, even when the next question uses the same words.

## D93 — Settle work and identify commands at their boundaries (2026-12-12)
Source: user

One tab-local `work` owner decides each draft kind’s policy for both Submit buttons, completion reload, SPA navigation, Open page, mode switch and close. Live editors provide a reveal action. A route change that already happened cannot be refused; keep the originating page with the draft. `draftStore` owns session state, including selections keyed by app and page and editor ownership by app and note.

The first held sketch stroke is live work before a shape exists. Completion waits while the reviewer draws, then waits for the resulting sketch to be saved or cancelled.

Use typed commands with the observed note and revision. Parse browser requests into the same union and check inside the store queue. Keep discussion separate and retain D92 for MCP completion. Answers carry the question ID, including across retries.

Apply review refreshes in request sequence. A refresh for the same question preserves the answer field; a newly identified question starts with a blank field.

TypeScript checks the policy matrix and command identities. `npm run check` also runs ast-grep and its rule tests. In overlay source, `draft-store.ts` owns browser storage, `transport.ts` owns browser HTTP APIs even when the URL is indirect, and `work.ts` owns `Location`; readers use its detached `currentPageUrl()` snapshot. The rules reserve capability names in identifiers, dotted members, and literal bracket and destructuring keys. They do not resolve bindings or follow values through parameters, imports, computed keys or reflection. Other mechanisms such as browser-driven links and resource loads are outside these checks.

## D94 — Resolve and render the same preview snapshot (2026-12-12)
Source: user

Only page bindings resolve locator evidence for previews, pins, outlines and live queries, including SVG targets; direct mutation remains HTML-only. Carry the note ID and target index even for live queries; use D91’s pick identity when present. For legacy targets, key bound identity by note and locator evidence so compaction can change the target index without changing its binding. This supersedes D91’s use of the index as the legacy identity.

Text, inline declarations and sibling order each restore only what they still own. Plan visible text replacements per text node, with descendants claiming shared nodes first. Leave SVG and hidden descendants alone; use pre-preview text for binding labels, including referenced names, while a preview still owns those writes. An unchanged stack makes no further app DOM writes. Movement, resize, revision fields and summaries share transition-free layout probes. Resize converts the drag into CSS dimension changes using the movement projection.

Sibling order tracks the position of moved targets relative to surviving siblings, both to establish ownership and to detect targets that need restoring. Added siblings do not take ownership away from a preview. Undo returns the moved elements to surviving original neighbors and replays the remaining edits without moving app-added siblings.

Read-only comments use `b7c6270`’s saved locators and lookup inside page bindings. On-page saves describe the element at save time using its displayed text. Pins and outlines share main’s 1.5-second per-page locator cache; `note_dom` resolves the saved locator on each request. Comments never bind to a picked or resolved node or add fallback matching. Strict edit resolution still governs DOM mutations.

Normalize changed targets at both store entry points. Capture a requested preview stack, distinguishing a fresh image from a retained or unavailable one. A downloaded version is not an applied view version. Keep completion visible independently of the next waiter.

Use multiline instruction fields and compare picker choices against each target’s original colour, never a mixed or transparent stand-in. Native Popover access belongs to `disclosure.ts`; ast-grep checks method and property names (including destructuring), literal attribute names and selectors. It cannot trace methods supplied under different names, dynamically computed strings, or attributes in raw HTML.

Pin placement hit-tests candidate positions near visible anchors. Ordinary page scroll frames reuse the edit target snapshot and translate the sampled layout while anchors move together and pins still fit. Page reconciliation invalidates the edit target snapshot. **2026-12-22:** when scrolling needs a new placement, reuse document-space samples younger than 500 ms on the same page, including after a viewport crossing or target reconciliation. Sample expiry is checked only when placing pins, so steady translation does not force placement. Use fresh samples after scrolling settles and on stationary refreshes, inner scroll and resize: a control can move without its pin target moving. Sampling can miss small hit areas; if no slot clears, keep the marker reachable at its fallback.

## D95 — Serialize shared-store writes across local processes (2026-12-12)

Publish a nonempty lock directory and its unique PID-bearing owner in one rename. A process reaps only a confirmed dead owner; after acquiring the lock it also removes candidates of dead waiters. Removing an empty lock cannot remove a successor's nonempty lock. Stage page, index and asset writes under the owner on the same filesystem, preserve the destination's existing permission bits and rename each complete file into place. No separate service or runtime dependency.

Keep the in-process queue, but don't take the filesystem lock on polls or MCP reads. Each read sees complete files; the snapshot hashes the bytes and metadata of the same open file. A page and the generated index can be at different versions after an interrupted write. An identical create retry regenerates the index under the same lock. Hand edits and proxies on other hosts aren't participants in the lock.

The UUID distinguishes lock paths, not process lifetimes. A recycled live PID prevents cleanup; no process-start identity is checked. A later acquisition can reap a stale candidate once the PID is absent; a stale holder with a live PID can make an acquisition time out. Windows behavior for directory-lock and file-replacement renames is unverified; there is no Windows-specific fallback.

## D96 — The reviewer can end the review (2026-12-14)
Source: user

Hide completed notes from the page and default list. Show done is a panel filter only. D92 still protects later work. Replace the toolbar name with **Close Redline** and keep the logo as the drag handle. Confirm in the page with the open count. While a batch is queued or active, refuse close; while closing, refuse submission.

On confirmation remove this app’s done notes and assets under the store lock, keep open work, return the tab to the upstream app and stop the proxy. The outstanding or next `wait_for_batch` returns `closed: true` instead of a batch or retry. The agent stops waiting. Agent-side `close_review` still keeps saved notes.

## D97 — The annotation draft owns its gestures (2026-12-15)

Keep marks in drawing order with reversible insertions and removals in the tab’s selection. Split regions and drawings only for rendering and the existing note format. A saved note starts with regions followed by drawings; its existing marks are the revision baseline. Suspend the whole prior selection, including tool and history, while retargeting.

Use one context for the Undo label, shortcuts and available page tools. A drawing tool, draft instruction, mark history or retarget owns the canvas even when the last mark is undone. Exhausting this history never falls through to page edits. Text fields keep native undo.

## D98 — Marquee picks exposed components (2026-12-15)

Check positive, enclosed HTML boxes in document order. Require CSS visibility and a browser hit on the component or its descendants below the overlay. Try the centre and four inset points; this can miss narrow exposed strips and follows browser pointer hit testing. Skip the entire subtree of a selected component. Bind these picks once for the outlines, removal menu and saved targets.

## D99 — Save the instruction, undo the gesture (2026-12-15)

`editHistory` owns live edit creation and adjustment. A gesture updates the pending change for the same pick or proven live element and property, even across unrelated edits. Keep the original before, latest after and note identity. Drop reverted changes, compact targets and preserve discussion. When moving a sibling again, use the preview’s relative order to express the resulting group together; individually overwriting a position earlier in the stack can produce the wrong order.

Keep reversible instructions by app and page in the tab, outside Markdown and MCP. Include pencil value changes. Check saved revisions before replay; when history is unavailable, undo a saved edit as one step. D86 still captures each queued position; the latest image belongs to the combined note.
Keep sibling moves in order instead of collapsing a group with a custom instruction. A caption-only revision relinks matching history snapshots without adding a gesture. A discussed revert leaves a completed comment in history; Undo checks its revision and restores the edit in place.

The overlay sends all affected edits in one page update. The store checks observed revisions under the write lock and rejects changes to queued, active, finished or done edits. The submitting tab reserves the submitted IDs from the click through the status refresh. Subsequent gestures start another instruction; explicit pencil revisions still use D92. Types exclude live edits from ordinary draft creation. Ast-grep reserves `createEdit` and `updateEdits` for transport and the history owner.

## D100 — Preview the gesture that release will commit (2026-12-15)

Extend D98: accept enclosed text ranges in exposed rows and controls. Keep viewport boxes for one drag, invalidating on scroll. Use the same candidate calculation for outlines and release. A marquee returns to Select; an empty box becomes a region only on request. Only Point adds a point. Blank Select clears element picks without discarding annotation history.

Commit even small nonzero move previews. Double-click narrows to the hit element before creating the text preview; replacing several targets requires the explicit action. Click or tab to focus the resize handle for held arrows; a drag returns focus to the canvas. Round the visible size for display only.

Reorder requires one parent for the entire selection. Show the insertion edge and destination label without mutating app order during drag. Use the same sibling insertion for gaps, direct drops, arrows and earlier/later actions. Preserve direct drops past a sibling in the direction of travel.

## D101 — Select the ink, replace one mark (2026-12-15)
Use document-space mark bounds when there is no element to pin. Render the complete note on hover and keep the selected preview while Notes is open. Hit-test strokes and labels on click, leaving the canvas in charge of drags. Redraw replaces the mark in place as one D97 step; no vector handles.

## D102 — One drawing canvas, two entry points (2026-12-15)
Keep S as the quick sketch entry with Done, optional capture and a containing-element hint. Use Edit’s document coordinates, palette, gestures and D97 history for both. Retain D93’s live protection through the sketch caption. In either mode a drawing is enough to save without prose, but Submit blocks on unsaved ink, including on another route. Bare element picks still need instructions.

Save structured drawings with optional ink colour `c` alongside sketch assets. Reopen them in the selection editor and regenerate the SVG on revision. Read older Redline SVG ink paths and labels with the saved scroll offset; materialize those marks in Markdown only on revision. Never inject an asset as live markup.

## D103 — Keep the selection visible during colour adjustment (2026-12-15)
Extend D87 to reserve both vertical and horizontal alignments from the actual input anchors, preferring a free side. The browser controls the final popup position. When space runs out, sample the first potentially obscured target’s text and colours while adjusting. Keep D84 for the full picker. Offer up to three direct choices per property from the last two accepted colours in this tab for this app and a bounded sample of page text and background colours. A shortcut commits through D99 without opening the picker.

## D104 — Enter belongs to the input method first (2026-12-16)
Use `ctx.shield.isEnter` for overlay shortcuts. D14 sees the original key before the shadow copy and can also intercept implicit form submission. The `ime-enter` ast-grep rule reserves raw Enter checks for the shield.
