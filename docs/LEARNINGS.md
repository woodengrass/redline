# Learnings

Last updated: 2026-12-23

## L3 — Clicking some buttons opened no popover
- **Cause:** browsers fire no `click` on disabled form controls. Pointer events still fire. **Fix:** pick on `pointerup` (button 0); keep blocking `click` and the rest. **Guard:** `overlay.spec.ts` "disabled buttons can be picked".
## L15 — On a phone the page can't be scrolled in comment/text mode
- **Cause:** the capture listener called `preventDefault()` on `touchstart`, which cancels scrolling. **Fix:** `touchstart`/`touchmove` are only hidden from the app (passive, `stopImmediatePropagation`). A scroll fires `pointercancel`, so only a tap reaches the `pointerup` that picks.
- **Guard:** `mobile.spec.ts` "a finger can still scroll the page while picking". Note: CDP `Input.synthesizeScrollGesture` didn't scroll the page at all here; the test uses raw `Input.dispatchTouchEvent`.
## L17 — Shield gotchas: dispatched clicks re-run activation; own blurs must pass
- Re-dispatching a copy of `click` runs activation behaviour again, so a checkbox toggled twice. `click` is only cut at the host bubble phase, never copied.
- The "focus went to body right after pressing the overlay" rule first swallowed the overlay's *own* editor blur, so tapping outside a text edit stopped finishing it. It now skips events from the overlay.
- **Guard:** `overlay.spec.ts` "an open dropdown stays open…" (checkbox step) and `mobile.spec.ts` "text mode: tapping outside…".
## L36 — The red highlight stayed on screen after saving a comment, drifting as the page scrolled
- **Cause / fix:** the scroll handler (`reposition`) redraws the highlight for `draft.el`, still set while `saveDraft` awaits the screenshot and POST, and after saving nothing hid it again. `reposition` skips while `busy`; a successful save hides it. **Guard:** `overlay.spec.ts` "the highlight goes away after saving, even if the page scrolls while saving". It flaked on CI until it waited for the textarea's focus (set a tick after the click): earlier keys are mode keys, `s` opened sketch.
## L49 — Tab capture: another note's pin in the screenshot on a big or slow page
- **Cause / fix:** the overlay was hidden, then a fixed ~170 ms wait; the stream runs at 5 fps and a slow page paints late, so the video still held an old frame. Now waits for a frame captured after the hide (`requestVideoFrameCallback`, max 800 ms). **Guard:** `capture.spec.ts` "tab capture" (Chrome `--auto-accept-this-tab-capture`; caught the old code 1 run in 3).

## L50 — The editor can cover its first target or move its own handle out of reach
The React fixture's first heading lay under the empty selection menu. After moving a full-width heading to the right, its bottom-right resize handle was outside the viewport. Park the empty menu by the toolbar and clamp the handle to the viewport. A stale click coordinate could also restore the menu below the viewport or cover the newly moved handle; derive placement from the visible selection and actual hit areas. Centre the menu above or below wide elements so it does not sit over the start of an adjacent row. `review.spec.ts` drags, resizes and reorders a full-width heading; `overlay.spec.ts` hit-tests the handle after a move and a nudge and checks reload at a smaller viewport.

## L51 — A screenshot requested `/%23g`
An inline SVG background contained quoted attributes and an internal `url(%23g)` reference. The DOM capture library stopped matching the outer data URL at an attribute quote and fetched the fragment as a relative image. Percent-encode the quotes in the cloned CSS image URLs before capture; the SVG still decodes to the same markup. `capture.spec.ts` checks that the saved screenshot keeps the gradient and makes no fragment request.

## L52 — Pending Next.js edits could invalidate SSR hydration
A cold load could fetch notes and replay their text over the server HTML before React had claimed it. A warm reload could hide the race. The Next.js boot markers identify the React region; replay waits for its target to have a committed fiber, even when hydration attaches it without a DOM mutation. `review.spec.ts` holds the hydration script during a reload, checks the original heading, then releases it and checks the pending preview.

## L53 — A cancelled MCP call can still consume the next submission
Ignoring `notifications/cancelled` left the old call waiting; it could take the next batch or answer even though the client was no longer listening. Release the waiter on cancellation, keep the queued data separate, and consume the result and write its reply in the same turn. The stdio tests in `mcp.test.ts` exercise replacement waits, data arriving between calls and cancellation during delivery.

## L54 — Next.js 16 rendered but blocked HMR and its dev-overlay font (2026-12-11)
Next.js 16.4.5 trusts `localhost` by default. When it was started without trusting `127.0.0.1`, it rejected that hostname in `Origin` on both `/_next/hmr` and `/__nextjs_font/geist-latin.woff2`, even on direct access. The earlier passing review supplied `localhost` to `open_review`. `review.spec.ts` uses a Next dev server bound as `localhost` and opens it through a numeric upstream URL; it checks that Chrome loads Geist and refreshes a changed source heading while keeping the counter.

## L55 — Closing the toolbar leaves pins and pending previews live (2026-12-11)
Pin targets can disappear and reappear on HMR, so geometry refresh depends on notes that could have pins, even when none currently resolve. Edit outlines have a separate observer from pending edits: stop the outline observer when the selection closes, but keep replay running for app DOM replacements and delayed hydration. `review.spec.ts` checks both the idle observers and the previews and pins across a route change and HMR with the toolbar closed.

## L56 — Saving a colour change could dismiss the native picker and save again (2026-12-12)
An intermediate `change` saved and rebuilt the input while Chrome still showed `:open`; removing it emitted another `change`. Chrome can also consume Escape on keydown and return only keyup to the page. Keep the input mounted while previewing and settle once after close, discarding a cancelled or unchanged choice. **Guard:** `review.spec.ts` sends intermediate `input` and `change` events through an open native picker, checks focus and both targets, then verifies one save, screenshot and undo; a second case checks the original colour and Escape.

## L57 — Screenshot-backed saves consumed keyboard repeats (2026-12-12)

Keydown began a save as soon as it moved the selection, and the save lock discarded later keydowns. Preview each repeat, use keyup at the shield's window boundary, and keep unposted gestures in the preview until the serial save reaches them. `overlay.spec.ts` holds the first POST and checks the second gesture is visible and both screenshots are recorded.

## L60 — Rebuilding the overlay can erase a draft or accidentally save it (2026-12-12)
Retarget only the comment header and highlight so the browser keeps its textarea, selection and checkbox. Reply text belongs to the note ID rather than the current card. The revision form saves explicitly: removing its focused editor no longer triggers a blur-driven PATCH. `notes.spec.ts` exercises those transitions plus the completion reload and both Submit buttons through the proxy.

## L61 — Revised edit assets must show which state they depict (2026-12-12)
Capture with the revised changes in the same live preview stack, then restore that stack until the patch succeeds. Later edits can mask the revised value; check the live values before taking a screenshot and label the retained image if the revision cannot be shown. `notes.spec.ts` inspects the PNG pixels with and without an overlapping edit. A body image labelled **original capture** is literal unless the anchor flags the matching screenshot path; `format.test.ts` covers Markdown written before that flag existed.

## L62 — A toolbar can fit the viewport while its controls are clipped (2026-12-12)

The old phone toolbar fit at 390 px, but Notes and Close fell outside its hidden horizontal scroll area. A Playwright tap can scroll a clipped button into view, so `mobile.spec.ts` also checks hit-testing before any tap. At 320 px the progress label itself shrank to zero; reserve space for it and let the Submit label truncate too. `accessibility.spec.ts` checks the visible status width, opens the full message, and hit-tests Notes and Close before clicking.

## L63 — Selecting a cluster note must reveal its card (2026-12-12)

A selected card can start in view and move below the visible Notes list once thumbnails above it load. Re-reveal it as thumbnails load unless the list has scrolled. `overlay.spec.ts` delays the thumbnails and checks that each cluster choice brings its matching card into view.

A pin can clear its own target and still cover another control, especially when controls wrap to the next row. Check the whole pin rectangle against nearby controls when trying slots; keep the cluster if the notes cannot fit separately. `accessibility.spec.ts` checks the Save draft pin against the disabled Delete control at 320 px.

Pin clusters and full progress use native popovers where supported. Their fallback shares outside-press dismissal and Escape handling and restores focus to the invoking button. `accessibility.spec.ts` removes the API before mount and exercises a single pin, a cluster choice, and full progress.

Use contrasting foregrounds on solid accent fills and distinguish done cards by their colors instead of fading the whole card. Parent opacity dims the text even when its CSS foreground token is unchanged. `accessibility.spec.ts` measures computed colors and accounts for opacity.

## L64 — An up-to-date notes response can still leave a stale panel (2026-12-12)

The poll updates its version while screenshot zoom is open, so the next request can return 304 even though the card was never repainted. Apply the skipped render when zoom closes and restore focus if the thumbnail still exists. `notes.spec.ts` marks a note done through MCP while its screenshot is zoomed.

## L65 — Completion can arrive on either side of Save (2026-12-12)

An ID-only retry can close the next instruction after the batch ends, after MCP restarts, or even after the agent receives the next batch. Check the delivered revision inside the store queue for completion and preview retirement. Claim finishing before awaiting preview writes so a question cannot take the batch midway through. `mcp.test.ts` covers the retries and overlap; `notes.spec.ts` covers both save orderings, two-tab conflicts and retarget ownership across routes. Keep polling in the same store queue: a read during a page rewrite can return zero notes and falsely close an editor, as reproduced in `format.test.ts`.

## L66 — A preview can invalidate its own text locator (2026-12-12)

A saved anchor can also change when the server normalizes its source path, and a React sort can reuse a connected node with a new test ID. Keep the pick's `anchorId` separately from its locators (D91). When re-resolving, a sibling with the old text is not evidence of identity; require an identifier or compatible structure and text. `notes.spec.ts` covers the normalized save, follow-up gesture, replacement markup, recycled React node and target compaction.

## L67 — CSS translate is not always a pixel offset (2026-12-12)

`50%` on a 200px box starts at 100px; treating the raw number as a pixel offset makes a 1px right nudge jump 49px left. Resolve the current offset through browser layout, preserve the original CSS in the note, and use the same geometry for movement summaries and revisions. `notes.spec.ts` checks the actual bounding-box displacement for percentage nudges, a panel revision, and `calc()` drags.

## L68 — Positional locators can undo and reapply their own reorder (2026-12-12)

Pre-`anchorId` notes lost their target as soon as the preview moved it, then found it again after restoring order. Bind legacy targets by note and locator evidence: reverting the first part can assign its old index to the second. Connected index-key nodes still need label evidence when IDs are absent, and a formerly duplicated ID cannot identify a replacement on its own even after reload. Let `note_dom` use that binding too; a text fallback can otherwise find the unedited twin. `preview.spec.ts` counts writes during a legacy reload, compacts a raw two-target note, sorts a React list, removes a duplicate through SvelteKit HMR and reload, and checks which live button MCP returns.

## L69 — Framework reconciliation still owns the text nodes (2026-12-12)

Assigning an element's `textContent` detached React's children; Fast Refresh tried to remove those same nodes and emptied the root. Write the individual text nodes and restore only text the preview still owns. `preview.spec.ts` changes parallel text nodes to a span through Vite and clicks the surviving counter.

## L70 — Transition frames and picker defaults aren't original values (2026-12-12)

Immediate layout probes of `transition: all` can all measure the same position. Disable transitions around probes and preview declaration writes, and compare inline values and priorities to decide whether Undo still owns a declaration. Use the CSS transition's end value for the original swatch. Compare each picker choice against the element's actual colour: the grey stand-in for transparent is a valid replacement. `preview.spec.ts` checks movement, swatch, inline restoration and grey over transparent.

## L71 — A draft or focused reply must not freeze Notes (2026-12-12)

Keep the pencil form and unsent replies while updating route actions and displayed revisions. A done toggle races a newer instruction just like Save or Delete. `notes.spec.ts` holds a browser toggle across a second revision and checks that it is rejected. The same suite verifies that Submit's scope matches its draft check, including a suspended retarget on another route. Keep an empty visual instruction field compact: a taller menu can cover the next pick, as the compound selection test in `overlay.spec.ts` showed.

## L72 — A new wait does not replace the result of the previous round (2026-12-12)

The reviewer may poll only after the agent calls `wait_for_batch` again. Keep the finish message until the agent starts the next batch. A delayed answer must include the ID of its original question, so it cannot answer an identical prompt from a later turn. `review.spec.ts` starts the next wait immediately; `mcp.test.ts` sends the previous answer after the new prompt opens.

## L73 — Starting a flush is not the same as finishing it (2026-12-12)

Closing with an arrow held started a save, then the busy flag stopped Close itself. Return the queue’s promise to `work.before` so it resumes the transition only after success. The `notes.spec.ts` matrix activates the controls without an incidental blur settling the gesture first. Its two-tab cases hold the original request until another tab has saved, so a missing revision check cannot hide behind a timely poll. The same barrier checks answers against both repeated and different prompts.

## L74 — Replaying old notes and deferred controls needs a second observation (2026-12-12)

Posting through today’s create endpoint normalizes targets before the browser sees them. Seed the old page file directly, then check the rewrite after undo. `preview.spec.ts` also triggers two reconciliations outside the observed app subtree so the trigger cannot count as a preview write. A native picker can close without input or blur: `notes.spec.ts` holds the changed poll and observes a 304 before dismissal, so another download cannot mask a skipped render.

## L75 — A preview can invalidate another text effect or its own name (2026-12-12)

Two element-level text effects can both restore and rewrite the same child node. Resolve names from text the app still owns, with preview-owned text projected back to its original value. Give descendant edits first claim on individual visible text nodes and apply the resulting plan once. `preview.spec.ts` bounds writes during edits and reload, triggers two more reconciliations and checks SVG titles and hidden labels stay intact.

## L76 — A single pin used to measure every control (2026-12-12)

Hit-test the candidate positions around visible pins instead of reading every control’s client rectangles on every scroll frame. `accessibility.spec.ts` keeps the entire adjacent Delete hit area clear at 320 px and counts zero button `getClientRects` calls across 24 frames with 1,200 offscreen buttons (previously 28,944).

## L77 — A native picker closing does not confirm its value (2026-12-12)

Chromium can consume Escape keydown and close before Redline sees keyup. When the native picker resets first, it reports the initial swatch; for a transparent selection this is grey. Commit only once a click, Enter or explicit work transition accepts the choice (D84). `review.spec.ts` lets rendering observe the close before releasing Escape and also exercises the trusted native reset on a transparent target.

## L78 — A comment uses the saved locator even if the original node survives (2026-12-12)

Three additions to main’s (`b7c6270`) comment resolution failed:

- Accepting agreeing CSS and XPath positions for duplicates still lost comments when source adopted previewed text or HMR removed a twin. Both locators can keep pointing to the same stale slot.
- Accepting agreeing positions for a lone candidate, or a sole peer at a vanished index, selected Clara after a list reversal, the wrong heading after section reorder, or Publish A after Publish B moved. The last candidate need not be the intended one.
- Keeping a connected, validated pick ahead of main’s lookup selected Clara when React reused a row with identical labels and stable parent IDs, a detached original row was recycled, or an original button regained its label under another parent. Node identity and label alone cannot distinguish those cases.

`preview.spec.ts` checks pins, outlines and stdio `note_dom` against main’s observed results. Main already handles previewed headings and a second identical Publish button across reload.

## L79 — A scroll frame need not rebind targets or hit-test their neighbors (2026-12-12)

On scroll, unambiguous pin positions can translate with their anchors. Run preview reconciliation before building the edit-pin snapshot; comments use main’s short locator cache. **2026-12-22:** reconcile the target snapshot and rerun placement as main does, keeping unexpired samples across reconciliation. Apply the age limit only when placing pins; on steady root scroll, translation can continue without hit testing until a new placement is needed or scrolling settles. `pins.spec.ts` checks crossings during mutations, that a crossing resamples an expired slot, CSSOM-only changes at rest, and steady scrolling without hit tests. `accessibility.spec.ts` checks that Delete stays clear.

**2026-12-23:** A cached placement can split a cluster that fresh hit tests keep together. Sample afresh when recomputing placement with a cluster list open or a pin keyboard-focused, so a temporary split cannot close the list or change the focused action. A pin that disappears or becomes a cluster may not dispatch `mouseleave`; clear its hover preview in pin reconciliation as well. `pins.spec.ts` exercises both cases with a fixed control revealed during scrolling.

## L80 — A failed redo response can hide a committed note (2026-12-12)

Retry with the same prepared request, including its capture. Check the ID across pages before writing assets. The saved creation fingerprint stays stable across discussion and instruction edits, independent of the revision token. `mcp.test.ts` covers identical replay and conflicts in content, page or capture. `store-process.test.ts` interrupts the index replacement and checks that an identical retry rebuilds it without duplicating the committed note.

## L81 — Separate MCP processes can acknowledge writes that overwrite one another (2026-12-12)

The JavaScript queue only orders work within one process. Keep the read, mutation and index rebuild inside the shared lock (D95). A separate `stat(path)` can describe a replacement rather than the bytes just read; use the same file handle for both. Replacing a file publishes the staged inode and its mode, so copy the destination's permission bits before rename. A killed waiter cannot remove its own candidate; the next lock holder can reap it after confirming its PID is gone. `store-process.test.ts` races writers, polls during writes, checks the replacement mode and kills both a holder and a waiter.

## L82 — A sketch is in progress before its first shape is committed (2026-12-12)

The live stroke is drawn from pointerdown but enters the shape list only at release. The work owner protects the held gesture and, after release, the resulting sketch. `notes.spec.ts` finishes a batch mid-drag, checks the saved SVG path, and observes the deferred reload.

## L83 — An answer-triggered refresh can overtake a status poll (2026-12-12)

Tie a repaint to its refresh sequence before changing the question or answer field. Checking only the question ID can turn an older response into an apparent new question. `notes.spec.ts` holds the old response and the poll after it so a later repaint cannot hide the loss.

## L84 — Screen pixels are not CSS dimensions under a scaled ancestor (2026-12-12)

Adding the raw pointer delta to the CSS size made a 30px drag grow a 1.5× scaled selection by 45px. Use the same measured projection for resize and movement. `preview.spec.ts` checks both the visible bounds and the recorded width and height.

## L85 — A new app sibling is not a new baseline for Undo (2026-12-12)

Comparing the whole child list invalidated an order preview when the app appended an unrelated sibling. Keep the original neighbors for targets that still have their previewed position relative to surviving siblings, and move only edit targets. A target can also end up at its original index after two reorders while crossing other siblings. Use relative order both to detect preview ownership and to decide what to restore. `preview.spec.ts` checks both Undo steps in a stack, and separately appends a fourth sibling and checks that replay stays quiet before Undo.

## L86 — MCP can deliver a batch before Playwright reports its Submit request (2026-12-13)

The batch proves the server received Submit, but the browser request event arrives through a separate channel. In the adjusted-colour test, wait for the specific Submit POST as well as the batch before asserting the exact save-then-submit request order.

## L87 — Shutdown must deliver the last response (2026-12-14)

Proxy shutdown destroys every socket. Let the close response carrying the upstream origin finish first. Keep the terminal result in the review session even after the listener stops: the agent may be between waits. `review.spec.ts` checks navigation and a pending wait; `mcp.test.ts` checks a later wait and the stopped listener.

Removing a hovered pin or card does not fire `mouseleave`. Clear transient highlights and tooltips when applying a new snapshot; `review.spec.ts` completes a note under the pointer before reload.

## L88 — A selection can be a comment, not an edit target (2026-12-15)

Canvas shortcuts used the last saved edit and all selected elements even while drawing. Cancel could restore the draft but not undo an independent delete. `notes.spec.ts` exhausts mark history over a saved reorder, then checks the delivered batch. Its two-button retarget also checks Backspace, Delete, nudge, drag, double-click and Cancel with a suspended draft.

## L89 — Clipping leaves layout boxes intact (2026-12-15)

Lines 6 and 7 have client rectangles inside Actions even though Logs stops painting above it. A rectangle test alone selected both, and hit testing alone would still accept zero opacity. `notes.spec.ts` checks the visible selection and MCP targets together, including invisible, empty and covered boxes.

## L90 — The last preview write can mask a corrected value (2026-12-15)

After drag, resize and three nudges the first Move could say 65px while the last still forced 18px. Combine by bound element and property when saving, not just in the panel or at submission. `notes.spec.ts` checks the revised live position, per-gesture undo/redo after reload, target compaction, batch values and the next edit after Submit. A gesture can start before Submit’s status refresh; without reserving those IDs the server correctly rejected a colour adjustment with 409.

`preview.spec.ts` moves Second, First, then Second again. Editing the first index in isolation let First’s later move win. Save the final group and keep the prior instructions for Undo. The separate app-append case still checks ownership of moved siblings. `notes.spec.ts` checks the exception: combining into the first note lost a sibling’s revised instruction. It also checks that caption changes and completed discussion comments don’t invalidate the latest gesture and send Undo to an older edit.

## L91 — The canvas receives events for many different targets (2026-12-15)
A row’s text is much narrower than its block. Measure a text range and hit-test there, still skipping covered rows. Reuse viewport boxes during a marquee. The canvas also intercepts wheel events, so resolve the scrolling ancestor below it. Filtering a mixed selection by the drop parent silently moved just one group; validate the whole group first. `notes.spec.ts` covers the word box, gap preview, nested scrolling and mixed selection.

Double-click previously used the first pick for the field and all picks for changes. A blank click appended a point. A small move preview fell below the release threshold. The canvas gesture cases check the actual text preview and batch, deselection and final position. They also check arrow-only labels and compare rounded resize output to fractional MCP values. Pointer capture sends the handle release to the canvas: `notes.spec.ts` clicks before resizing rather than assuming keyboard focus.

The taller menu over a wide heading covered Delete. Control-click then lost focus and the app saw Control keyup. Prefer a free side beside wide picks when the menu cannot fit above. `overlay.spec.ts` checks both the compound targets and app event isolation.

## L92 — A visible pin can still be under the canvas (2026-12-15)
Place the canvas before pins. Pointer capture keeps a drag crossing one on the canvas. The previous target-only filter discarded even a complete region and arrow. `notes.spec.ts` opens that pin in Edit, checks both paths, replaces the arrow, undoes and redoes it and checks the delivered batch.

## L93 — A drawing is work before it has a caption (2026-12-15)
Checking only instruction text or assuming Edit owns the current route let Submit skip ink and revisions behind Sketch. Deduplicate saved drafts by live editor ownership, not location. The old sketch shortcut filter rejected Meta before Undo and its viewport paths stayed fixed during scroll. `notes.spec.ts` checks blocked batches and delivery from Notes over Sketch, Meta undo/redo, wheel displacement after Space, revised SVG and coordinates for new and legacy sketches.

## L94 — A fitting menu can hide the work (2026-12-16)
An opaque replacement input at the button origin hid a correct DOM preview. `notes.spec.ts` checks both rectangles, then checks the actual button while typing and cancelling in Notes. The pencil previously applied values only at save; match its temporary preview to the opened revision so a concurrent update wins.
Explicit newlines missed soft wraps. `overlay.spec.ts` checks actual textarea overflow, both popup anchors at 1150 and 390 px and one-click colour saves. Chrome 159 opened a 234 × 252 panel above the phone button and heading, and left of the input’s right edge over Delete. `notes.spec.ts` checks both flips and a viewport-sized target’s live sample. Reserve the extra space at window click capture, before Chrome measures the field: the shield cuts native field clicks and reserving it permanently displaced the instruction over canvas targets. Rebuilding an open picker breaks L56.
## L95 — Enter can precede the confirmed characters (2026-12-16)
Chrome removed the field with phonetic input still pending. `notes.spec.ts` drives CDP composition through batch delivery and checks keyCode 229 and Safari’s compositionend-before-keydown order. Check the original key: copies can lose 229, and Safari can already report `isComposing: false`.
