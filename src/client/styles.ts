// All overlay CSS lives in the shadow root, so it can't leak into or be broken by the app.
export const CSS = /* css */ `
:host { all: initial; }
/* Never in a printout or a print-to-PDF: !important here beats the host's inline display (shadow context wins for important). */
@media print { :host, .rl { display: none !important; } }
* { box-sizing: border-box; }
/* Theme tokens on the host can be overridden by a page rule on the host tag. */
:host {
  --ink: #ff2d55; --ink-2: #ff6b85; --bg: #131316; --bg-2: #1c1c21; --bg-3: #26262d;
  --line: #34343c; --fg: #ececf1; --fg-2: #a3a3ad; --fg-3: #90909a; --ok: #3ecf8e;
  --on-ink: #151317; --ink-on-white: #c81d42; --done: #6e6e78; --on-done: #fff;
}
.rl {
  --pin-size: 24px;
  font: 13px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--fg); -webkit-font-smoothing: antialiased;
}
button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; }
kbd { font: 11px ui-monospace, SFMono-Regular, Consolas, monospace; padding: 1px 4px; border-radius: 4px; background: var(--bg-3); color: var(--fg-2); }

/* launcher */
.edit-surface, .edit-outlines { position:fixed; inset:0; }
.edit-surface { pointer-events:auto; touch-action:none; cursor:crosshair; outline:none; }
.edit-outlines, .edit-outlines svg { width:100%; height:100%; pointer-events:none; fill:none; }
.edit-outlines svg, .note-marks { stroke-linejoin:round; stroke-linecap:round; }
.note-marks { position:fixed; inset:0; width:100%; height:100%; pointer-events:none; fill:none; }
.selected-mark { filter:drop-shadow(0 0 4px var(--ink)); }
.gesture-feedback { position:fixed; background:var(--bg); color:var(--fg); border-radius:5px; padding:4px 8px; z-index:1; }
button.gesture-feedback { pointer-events:auto; }
.insertion-line { position:fixed; background:var(--ink-on-white); box-shadow:0 0 0 1px white; }
.move-badge { position:fixed; pointer-events:auto; cursor:move; touch-action:none; transform:translate(-50%,-50%); background:var(--ink-on-white); color:white;
  border-radius:5px; font:16px/20px system-ui; text-align:center; width:20px; }
.edit-workspace[aria-busy=true] .edit-surface { cursor:progress; }
.edit-menu { pointer-events:auto; position:fixed; background:var(--bg); color:var(--fg); border:1px solid var(--line); border-radius:8px; padding:6px; }
.edit-menu .edit-text ~ * { display:none; }
.edit-menu input.edit-text { width:320px; max-width:100%; }
.edit-menu { width:max-content; max-width:calc(100vw - 12px); overflow:auto; box-shadow:0 3px 16px #0005; }
.edit-menu .edit-row { max-width:354px; }
.edit-row { display:flex; flex-wrap:wrap; gap:5px; align-items:center; }
.edit-row:has(textarea) { flex-wrap:nowrap; }
.edit-menu .edit-row:has(textarea:not(:placeholder-shown)) { width:326px; max-width:100%; }
.edit-row[hidden], .edit-menu [hidden], .edit-row:empty { display:none; }
.edit-row + .edit-row:not(:empty) { margin-top:4px; }
.edit-grip { flex:none; padding:0 3px; color:var(--fg-2); font-weight:bold; cursor:grab; touch-action:none; user-select:none; }
.edit-grip:active { cursor:grabbing; }
.edit-menu input, .edit-menu select { min-width:0; max-width:165px; font:inherit; }
.edit-menu textarea { flex:1 1 210px; min-width:0; font:inherit; resize:none; max-height:calc(4lh + 6px); padding:2px; border:1px solid var(--line); }
.edit-menu input[type=color] { width:25px; height:20px; vertical-align:middle; padding:0; }
.colour-sample { position:fixed; max-width:140px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis;
  pointer-events:none; padding:6px 10px; border-radius:6px; box-shadow:0 0 0 2px var(--fg), 0 2px 8px #0005; }
.edit-colour { display:inline-flex; align-items:center; gap:3px; font-size:11px; line-height:1.2; }
.edit-colour label { display:inline-flex; align-items:center; gap:3px; cursor:pointer; }
@media (max-width:500px) {
  .edit-colour { flex-wrap:wrap; width:102px; }
  .edit-colour label { width:100%; }
}
.quick-colour { width:20px; height:20px; padding:0; border-radius:4px; border:1px solid #ffffff55; }
.quick-colour:hover, .quick-colour:focus-visible { outline:2px solid var(--fg); }
.edit-colour small { display:block; color:var(--fg-2); }
.edit-colour-chip { position:relative; flex:none; border-radius:3px; outline:1px solid var(--line);
  background:repeating-conic-gradient(#ddd 0% 25%, #888 0% 50%) 0 0 / 10px 10px; }
.edit-colour-chip > span { position:absolute; inset:0; border-radius:inherit; pointer-events:none; }
.edit-colour-chip > input { opacity:0; }
.edit-colour-chip:focus-within { outline:2px solid var(--ink); }
.revise-edit label { display:block; margin:5px 0; }
.revise-edit input[type=number] { width:75px; }
.resize-handle { position:fixed; pointer-events:auto; width:28px; height:28px; padding:0; cursor:nwse-resize; touch-action:none; }
.resize-handle::after { content:""; position:absolute; inset:50% auto auto 50%; transform:translate(-50%, -50%);
  width:10px; height:10px; background:var(--ink); border:2px solid white; }
@media (any-pointer:coarse) { .resize-handle { width:44px; height:44px; } }
.launcher {
  /* where: the launcherPosition option sets these (place.ts); a dragged launcher is placed inline instead */
  position: fixed; left: var(--l-left, auto); right: var(--l-right, 16px); top: var(--l-top, auto); bottom: var(--l-bottom, 16px); transform: var(--l-shift, none);
  width: var(--launcher, 32px); height: var(--launcher, 32px); border-radius: 50%;
  background: var(--bg); border: 1px solid var(--line); display: grid; place-items: center;
  box-shadow: 0 4px 16px rgba(0,0,0,.3); opacity: .7; transition: opacity .15s, transform .15s; pointer-events: auto;
}
.launcher:hover { opacity: 1; transform: var(--l-shift, translate(0, 0)) scale(1.06); }
.launcher svg { width: calc(var(--launcher, 32px) * .5); height: calc(var(--launcher, 32px) * .5); }
/* draggable (D51): the launcher whole, the toolbar by its icon; no page scroll starts on them */
.launcher.grab, .bar .brand.grab, .tools .brand.grab { cursor: grab; touch-action: none; user-select: none; }
.launcher.dragging, .bar.dragging, .bar.dragging .brand, .tools.dragging, .tools.dragging .brand { cursor: grabbing; transition: none; }
.tools .brand { display: flex; align-items: center; padding: 0 8px 0 6px; margin-right: 2px; border-right: 1px solid var(--line); }
.tools .brand svg { width: 15px; height: 15px; }
.launcher.dragging { opacity: 1; }
.badge { position: absolute; top: -4px; right: -4px; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 9px;
  background: var(--ink); color: var(--on-ink); font-size: 10.5px; font-weight: 700; display: grid; place-items: center; }

@keyframes rl-spin { to { transform: rotate(360deg); } }
.review { display: flex; min-width: 0; align-items: center; gap: 2px; }
.bar .review > button:first-child { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.bar .progress-toggle { min-width: calc(4ch + 24px); padding-inline: 5px; }
.progress-toggle [role=status] { min-width: 4ch; max-width: 18ch; overflow: hidden; text-overflow: ellipsis; font-size: 12px; }
.progress-detail, .pin-picker { color: var(--fg); background: var(--bg); border: 1px solid var(--line);
  border-radius: 9px; box-shadow: 0 8px 24px #0005; pointer-events: auto; }
[data-disclosure-fallback] { z-index: 5; }
[data-disclosure-fallback][hidden] { display: none; }
.progress-detail { width: min(360px, calc(100vw - 24px)); max-height: 45vh; overflow: auto;
  padding: 10px 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
.progress-detail[data-disclosure-fallback] { position: fixed; inset: 0; height: max-content; margin: auto; }
.review-question { position: fixed; bottom: 70px; right: 12px; padding: 12px; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; pointer-events: auto; }
.review-question label { display: block; margin-bottom: 6px; }
.review-question button { margin-left: 8px; }
/* toolbar */
/* Keep the actions together if the space beside the Notes panel cannot fit both groups. */
.bar {
  position: fixed; left: 8px; right: calc(8px + var(--panel-w, 0px)); width: fit-content; margin: 0 auto; bottom: calc(16px + var(--lift, 0px));
  max-width: calc(100vw - var(--panel-w, 0px) - 16px);
  display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 2px;
  padding: 4px; border-radius: 12px; background: var(--bg); border: 1px solid var(--line);
  box-shadow: 0 8px 30px rgba(0,0,0,.35); pointer-events: auto; white-space: nowrap;
}
.bar-modes, .bar-actions { display: flex; align-items: center; justify-content: center; gap: 2px; }
.bar-modes { min-width: 0; flex-wrap: wrap; }
.bar-actions { min-width: 0; }
.bar-actions > button { flex: none; }
.bar .brand { display: flex; align-items: center; padding: 6px; }
.bar .brand + button { font-weight: 650; padding-left: 4px; }
.end-review { pointer-events: auto; width: min(360px, 92vw); padding: 20px; border-radius: 12px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); }
.end-review::backdrop { background: #0006; }
.end-review strong { font-size: 16px; }
.end-review footer { display: flex; justify-content: end; gap: 8px; }
.bar .brand svg { width: 15px; height: 15px; }
.bar .sep { flex: none; width: 1px; height: 20px; background: var(--line); margin: 0 4px; }
.bar button { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 8px; color: var(--fg-2); }
.bar button:hover { background: var(--bg-3); color: var(--fg); }
.bar button.on { background: var(--ink); color: var(--on-ink); }
.bar button.on kbd { background: rgba(255,255,255,.2); color: var(--on-ink); }
.bar button:disabled { opacity: .4; cursor: default; background: none; color: var(--fg-2); }
.bar .count { background: var(--bg-3); color: var(--fg); border-radius: 9px; padding: 0 6px; font-size: 11px; font-weight: 650; }
.bar button.on .count { background: rgba(255,255,255,.25); color: inherit; }

/* hover highlight */
.hl { position: fixed; pointer-events: none; border: 2px solid var(--ink); border-radius: 3px; background: rgba(255,45,85,.07);
  box-shadow: 0 0 0 1px rgba(255,255,255,.5); transition: all .05s; }
.hl.text { border-style: dashed; }
.hl-label { position: fixed; pointer-events: none; padding: 2px 7px; border-radius: 5px; background: var(--ink); color: var(--on-ink);
  font: 600 11px ui-monospace, SFMono-Regular, Consolas, monospace; white-space: nowrap; max-width: 60vw; overflow: hidden; text-overflow: ellipsis; }

/* pins */
.pin-layer { position: fixed; inset: 0; pointer-events: none; }
.pin { position: fixed; width: var(--pin-size); height: var(--pin-size); padding: 0; border-radius: 12px 12px 12px 2px;
  background: var(--ink); color: var(--on-ink); font-size: 11px; font-weight: 750; display: grid; place-items: center;
  box-shadow: 0 2px 8px rgba(0,0,0,.35), 0 0 0 2px #fff; pointer-events: auto; cursor: pointer; transition: transform .12s; }
.pin:hover { transform: scale(1.12); }
.pin.cluster { border-radius: 50%; box-shadow: 0 2px 8px #0005, 0 0 0 2px #fff, 0 0 0 4px var(--ink); }
.pin-picker { position: fixed; inset: auto; margin: 0; overflow: auto; padding: 4px; }
.pin-picker button { display: flex; align-items: baseline; gap: 8px; width: 100%; min-height: 32px; text-align: left;
  padding: 6px 8px; overflow-wrap: anywhere; border-radius: 6px; }
.pin-picker button:hover, .pin-picker button:focus-visible { background: var(--bg-3); }
.pin-number { color: var(--ink-2); font-weight: 650; }
.pin.resolved { background: var(--ok); color: #0b2a1c; }
.pin.text::after, .pin.sketch::after { position: absolute; right: -7px; bottom: -6px; font-size: 9px;
  background: #fff; color: var(--ink-on-white); border-radius: 4px; padding: 0 3px; pointer-events: none; }
.pin.text::after { content: 'T'; }
.pin.sketch::after { content: '✎'; }
.tip { position: fixed; max-width: 300px; padding: 8px 10px; border-radius: 8px; background: var(--bg); border: 1px solid var(--line);
  box-shadow: 0 8px 24px rgba(0,0,0,.35); pointer-events: none; font-size: 12.5px; white-space: pre-wrap; }
.tip .by { margin-bottom: 3px; color: var(--fg-3); font-size: 11px; }
.tip .re { margin-top: 6px; padding-left: 8px; border-left: 2px solid var(--ok); color: var(--fg-2); }

/* popover */
.pop { position: fixed; width: min(360px, calc(100vw - 16px)); border-radius: 12px; background: var(--bg); border: 1px solid var(--line);
  box-shadow: 0 16px 48px rgba(0,0,0,.45); pointer-events: auto; overflow: hidden; }
.pop header { display: flex; align-items: center; gap: 6px; padding: 8px 10px; background: var(--bg-2); border-bottom: 1px solid var(--line); }
.pop header .what { flex: 1; min-width: 0; font: 600 11.5px ui-monospace, SFMono-Regular, Consolas, monospace; color: var(--ink-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pop header button { padding: 2px 7px; border-radius: 6px; color: var(--fg-2); font-size: 12px; }
.pop header button:hover { background: var(--bg-3); color: var(--fg); }
.pop header.grab { cursor: grab; touch-action: none; user-select: none; }
.pop.dragging, .pop.dragging header { cursor: grabbing; }
.pop textarea { display: block; width: 100%; min-height: 92px; max-height: 300px; resize: vertical; padding: 10px 12px; border: 0; outline: 0;
  background: transparent; color: var(--fg); font: inherit; font-size: 13.5px; }
.pop textarea::placeholder { color: var(--fg-3); }
.pop .diff { margin: 10px 12px 0; padding: 8px 10px; border-radius: 8px; background: var(--bg-2); font: 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; white-space: pre-wrap; max-height: 140px; overflow: auto; }
.pop .diff .del { color: #ff8a9d; text-decoration: line-through; }
.pop .diff .ins { color: #7ee2b0; }
.pop footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 10px; border-top: 1px solid var(--line); }
.pop footer label { display: flex; align-items: center; gap: 6px; color: var(--fg-2); font-size: 12px; cursor: pointer; }
.pop footer .btns { display: flex; gap: 8px; margin-left: auto; }
.pop footer .btn { white-space: nowrap; }
.btn { padding: 6px 12px; border-radius: 8px; background: var(--bg-3); color: var(--fg); font-weight: 550; }
.btn:hover { background: #31313a; }
.btn.primary { background: var(--ink); color: var(--on-ink); }
.btn.primary:hover { background: #ff4468; }
.btn:disabled { opacity: .5; cursor: default; }

/* sketch */
.edit-menu[hidden] { display:none; }
.rl-sketch-input { position: fixed; min-width: 160px; padding: 4px 8px; border-radius: 6px; border: 2px solid var(--ink); outline: 0;
  background: #fff; color: #111; font: 600 16px system-ui, sans-serif; pointer-events: auto; }
.tools { position: fixed; left: calc((100vw - var(--panel-w, 0px)) / 2); top: 16px; transform: translateX(-50%); display: flex; flex-wrap: wrap; justify-content: center; gap: 2px; white-space: nowrap; width: max-content; max-width: calc(100vw - var(--panel-w, 0px) - 16px); padding: 4px; border-radius: 12px;
  background: var(--bg); border: 1px solid var(--line); box-shadow: 0 8px 30px rgba(0,0,0,.35); pointer-events: auto; }
.tools button { padding: 6px 10px; border-radius: 8px; color: var(--fg-2); display: flex; gap: 6px; align-items: center; }
.tools button:hover { background: var(--bg-3); color: var(--fg); }
.tools button.on { background: var(--bg-3); color: var(--fg); box-shadow: inset 0 0 0 1px var(--ink); }
.tools button.done { background: var(--ink); color: var(--on-ink); }
/* colour: one swatch; the palette folds out under it */
.tools .colors { position: relative; display: flex; align-items: center; padding: 0 8px; margin: 0 2px; border-left: 1px solid var(--line); border-right: 1px solid var(--line); }
.tools button.sw { width: 20px; height: 20px; min-height: 0; padding: 0; border-radius: 50%; background: var(--c); box-shadow: inset 0 0 0 1px rgba(255,255,255,.3); transition: transform .1s; }
.tools button.sw:hover { background: var(--c); transform: scale(1.12); }
.tools button.sw.current[aria-expanded="true"], .tools .palette button.sw.on { box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--fg); }
.tools .palette { position: absolute; top: calc(100% + 10px); left: 50%; transform: translateX(-50%); display: flex; gap: 8px; padding: 8px 10px;
  border-radius: 12px; background: var(--bg); border: 1px solid var(--line); box-shadow: 0 8px 24px rgba(0,0,0,.35); animation: rl-fold .14s ease-out; }
@keyframes rl-fold { from { opacity: 0; transform: translateX(-50%) translateY(-6px) scale(.92); } }

/* text edit */
.ed { position: fixed; outline: 2px solid var(--ink); outline-offset: 2px; border-radius: 2px; pointer-events: auto; white-space: pre-wrap;
  overflow-wrap: break-word; caret-color: var(--ink); z-index: 1; }

/* panel */
.panel { position: fixed; top: 0; right: 0; bottom: 0; width: 380px; display: flex; flex-direction: column; background: var(--bg);
  border-left: 1px solid var(--line); box-shadow: -12px 0 40px rgba(0,0,0,.3); pointer-events: auto; }
.panel > header { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid var(--line); }
.panel > header h2 { margin: 0; flex: 1; font-size: 14px; font-weight: 700; }
.panel > header button { padding: 4px 8px; border-radius: 6px; color: var(--fg-2); }
.panel > header button:hover { background: var(--bg-3); color: var(--fg); }
.filters { display: flex; align-items: center; gap: 6px; padding: 8px 14px; border-bottom: 1px solid var(--line); color: var(--fg-2); font-size: 12px; }
.seg { display: flex; background: var(--bg-2); border-radius: 8px; padding: 2px; }
.seg button { padding: 3px 9px; border-radius: 6px; color: var(--fg-2); font-size: 12px; }
.seg button.on { background: var(--bg-3); color: var(--fg); }
.filters label { margin-left: auto; display: flex; gap: 5px; align-items: center; cursor: pointer; }
.list { flex: 1; overflow: auto; padding: 8px 10px 16px; }
.group { margin: 12px 4px 6px; color: var(--fg-3); font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: .06em; }
.empty { padding: 32px 16px; text-align: center; color: var(--fg-3); }
.card { position: relative; margin: 6px 0; padding: 10px 12px; border-radius: 10px; background: var(--bg-2); border: 1px solid transparent; }
.card:hover { border-color: var(--line); }
.card.focus { border-color: var(--ink); }
.card.done { background: var(--bg); }
.card .top { display: flex; align-items: center; gap: 8px; }
.card .num { width: 20px; height: 20px; flex: none; border-radius: 10px 10px 10px 2px; background: var(--ink); color: var(--on-ink); font-size: 10.5px; font-weight: 750; display: grid; place-items: center; }
.card.done .num { background: var(--done); color: var(--on-done); }
.card.resolved { border-color: rgba(62,207,142,.45); }
.card.resolved .num { background: var(--ok); color: #0b2a1c; }
.card .acts a.out { padding: 2px 6px; border-radius: 5px; color: var(--fg-2); font-size: 12px; text-decoration: none; }
.card .acts a.out:hover { background: var(--bg-3); color: var(--fg); }
.card .loc { flex: 1; min-width: 0; font: 11.5px ui-monospace, SFMono-Regular, Consolas, monospace; color: var(--fg-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card .acts { display: flex; gap: 2px; opacity: 0; transition: opacity .1s; }
.card:hover .acts, .card.focus .acts, .card:focus-within .acts { opacity: 1; }
.card .acts button { min-width: 28px; min-height: 28px; padding: 2px 6px; border-radius: 5px; color: var(--fg-2); font-size: 12px; }
.card .acts button:hover { background: var(--bg-3); color: var(--fg); }
.card button:focus-visible, .card textarea:focus-visible, .zoom-close:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.card .body { margin-top: 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.card .body.muted { color: var(--fg-3); font-style: italic; }
.card .diff { margin-top: 6px; font: 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; white-space: pre-wrap; }
.card .diff .del { color: #ff8a9d; text-decoration: line-through; }
.card .diff .ins { color: #7ee2b0; }
.card .change-summary { font: inherit; }
.card .colour-swatch { display: inline-block; width: 1em; height: 1em; vertical-align: -.13em; border-radius: 3px; border: 1px solid var(--line); }
.card .shot { display: block; max-width: 100%; margin-top: 8px; padding: 0; border-radius: 6px; cursor: zoom-in; }
.card .shot img { display: block; max-width: 100%; max-height: 140px; border-radius: 6px; border: 1px solid var(--line); }
.card .reply { margin-top: 8px; padding: 6px 9px; border-left: 2px solid var(--ok); background: rgba(62,207,142,.07); border-radius: 0 6px 6px 0; color: var(--fg); white-space: pre-wrap; }
.card .reply::before { content: attr(data-who); display: block; font-size: 10.5px; font-weight: 700; color: var(--ok); text-transform: uppercase; letter-spacing: .05em; }
.card .msg { margin-top: 6px; padding: 6px 9px; border-radius: 8px; background: var(--bg-3); white-space: pre-wrap; overflow-wrap: anywhere; }
.card .msg .by { margin-bottom: 2px; color: var(--fg-3); font-size: 10.5px; }
.card .msg.agent { border-left: 2px solid var(--ok); }
.card .msg.owner { border-left: 2px solid var(--ink); }
.card .reply-row { display: flex; gap: 6px; align-items: flex-end; margin-top: 6px; }
.card .reply-row textarea { min-height: 34px; margin-top: 0; }
.card .acts select { font: inherit; font-size: 11.5px; color: var(--fg-2); background: var(--bg); border: 1px solid var(--line); border-radius: 5px; padding: 1px 4px; }
.card .meta { margin-top: 6px; color: var(--fg-3); font-size: 11px; }
.card .meta .stale { color: #e8a33d; }
.card textarea { width: 100%; min-height: 70px; margin-top: 6px; padding: 8px; border-radius: 6px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); font: inherit; resize: vertical; outline: 0; }
.panel > footer { padding: 10px 14px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 8px; }
.panel > footer .file { color: var(--fg-3); font: 11px ui-monospace, SFMono-Regular, Consolas, monospace; }
.panel > footer .row { display: flex; gap: 8px; align-items: center; }
.panel > footer label { color: var(--fg-2); font-size: 12px; display: flex; gap: 6px; align-items: center; cursor: pointer; }

/* zoomed image */
.zoom { position: fixed; inset: 0; margin: 0; padding: 0; border: 0; width: 100%; height: 100%; max-width: none; max-height: none; background: rgba(0,0,0,.8); display: grid; place-items: center; pointer-events: auto; cursor: zoom-out; }
.zoom img { max-width: 92vw; max-height: 92vh; border-radius: 8px; box-shadow: 0 20px 60px rgba(0,0,0,.6); }
.zoom-close { position: absolute; top: 12px; right: 12px; background: var(--bg); color: var(--fg); }

/* toast */
.toast { position: fixed; z-index: 4; left: calc((100vw - var(--panel-w, 0px)) / 2); bottom: max(calc(64px + var(--lift, 0px)), var(--toast-above, 0px)); transform: translateX(-50%); padding: 8px 14px; border-radius: 9px; background: var(--bg);
  border: 1px solid var(--line); box-shadow: 0 8px 24px rgba(0,0,0,.35); pointer-events: none; font-size: 12.5px; }
.toast.err { border-color: var(--ink); color: #ffb3c0; }
.toast.act { display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 14px; pointer-events: auto; max-width: calc(100vw - 16px); }
.toast.act .msg { min-width: 0; }
.toast.act .btn { padding: 4px 10px; font-size: 12.5px; white-space: nowrap; }
.toast.act .x { padding: 4px 7px; border-radius: 6px; color: var(--fg-2); }
.toast.act .x:hover { background: var(--bg-3); color: var(--fg); }
.toast.wait { display: flex; align-items: center; gap: 8px; }
.toast.wait::before { content: ''; flex: none; width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--line); border-top-color: var(--ink); animation: rl-spin .8s linear infinite; }
@keyframes rl-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .toast.wait::before { animation-duration: 2.4s; } }
.busy { position: fixed; inset: 0; cursor: progress; pointer-events: auto; }

/* touch: bigger targets, no keyboard hints, actions always visible */
@media (pointer: coarse) {
  .launcher { width: 44px; height: 44px; }
  .launcher svg { width: 22px; height: 22px; }
  .bar kbd, .tools kbd { display: none; }
  .bar button, .tools button { min-height: 40px; padding: 6px 12px; }
  .tools button.sw { width: 30px; height: 30px; min-height: 0; padding: 0; }
  .tools .palette { gap: 10px; padding: 10px 12px; }
  .toast { bottom: max(calc(76px + var(--lift, 0px)), var(--toast-above, 0px)); }
  .rl { --pin-size: 28px; }
  .pin { border-radius: 14px 14px 14px 2px; font-size: 12px; }
  .pin-picker button { min-height: 40px; }
  .pop header button { padding: 6px 10px; }
  .pop textarea, .card textarea { font-size: 16px; }
  .btn { padding: 9px 14px; }
  .card .acts { opacity: 1; }
  .card .acts button { padding: 6px 9px; font-size: 14px; }
  .seg button { padding: 7px 10px; }
  .pop footer input, .filters input, .panel > footer input { width: 18px; height: 18px; }
}
@media (hover: none), (pointer: coarse) {
  .card .acts { opacity: 1; }
  .card .acts button { min-width: 40px; min-height: 40px; }
  @media (max-width: 560px) {
    .card .top { display: grid; grid-template-columns: auto minmax(0, 1fr); row-gap: 4px; }
    .card .acts { grid-column: 1 / -1; justify-content: flex-end; flex-wrap: wrap; }
  }
}

/* phones: fit everything inside the viewport */
@media (max-width: 560px) {
  .bar { bottom: calc(max(12px, env(safe-area-inset-bottom)) + var(--lift, 0px)); }
  .bar .brand + button + .sep { display: none; }
  .bar kbd { display: none; }
  .bar button.back.named { padding: 6px 8px; }
  .bar button.back.named span:not(.arrow) { display: none; }   /* "← Agent" is ← on a phone; its label says where */
  .bar button { padding: 6px 9px; }
  .toast { max-width: calc(100vw - 24px); white-space: normal; text-align: center; overflow-wrap: anywhere; }
  .tools { top: max(8px, env(safe-area-inset-top)); }
  .tools button { padding: 6px 9px; }
  .pop { width: calc(100vw - 16px); }
  .pop textarea { max-height: 30vh; }
  .panel { width: 100vw; border-left: 0; }
  .filters { flex-wrap: wrap; }
  .tip { max-width: calc(100vw - 16px); }
  .rl-sketch-input { max-width: calc(100vw - 8px); }
}
`;
