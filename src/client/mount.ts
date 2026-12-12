import type { Note, NoteUpdateRequest, StoredNote } from '../shared/types.ts';

import { pageKey } from '../shared/page.ts';
import { launcherPlace, launcherVars } from '../shared/place.ts';
import { screenshot as builtInShot, stopTabCapture } from './capture.ts';
import { h, inFrame, Life, storage } from './dom.ts';
import { captureErrors } from './errors.ts';
import { shieldApp } from './shield.ts';
import { CSS } from './styles.ts';
import { transport, NoteRequestError, type LiveConnection, type LiveQuery } from './transport.ts';
import { gatedFeed } from './feed.ts';
import { answer } from './live.ts';
import { ICON, type Ctx, type Layers, type Mode, type ViewState } from './context.ts';
import type { OverlayConfig } from './options.ts';
import { translator, type Translate } from './strings.ts';
import { toastPart } from './toast.ts';
import { reviewPart } from './review.ts';
import { barPart } from './bar.ts';
import { pinsPart } from './pins.ts';
import { panelPart } from './panel.ts';
import { draftPart } from './draft.ts';
import { textPart } from './text.ts';
import { sketchPart } from './sketch-tools.ts';
import { dragPart } from './drag.ts';
import { installInput } from './input.ts';
import { visualEditor } from './visual-editor.ts';

const DEFAULTS: OverlayConfig = { hotkey: 'alt+shift+r', launcher: true, draggable: true, dir: '.redline' };

export async function mount() {
  const ns = 'redline';
  const life = new Life();
  let fetched: Partial<OverlayConfig> = {};
  try { fetched = await transport.config(); } catch { /* defaults */ }
  const config: OverlayConfig = { ...DEFAULTS, ...fetched };
  const t = translator();

  const { host, shadow, ui } = createHost(life);
  const errors = captureErrors().list;
  const keyNow = () => pageKey(location, config.pageKey);
  const shield = shieldApp(host, life, shadow);
  const store = storage(ns);
  life.add(stopTabCapture);

  const state = store.session<ViewState>({ open: false, mode: 'idle', panel: false, scope: 'page', showDone: false });
  // Resume only modes whose state survives a reload.
  if (!['idle', 'text', 'comment', 'edit'].includes(state.mode)) state.mode = 'idle';

  ui.style.setProperty('--launcher', `${launcherPx(config.launcherSize)}px`);
  for (const [k, v] of Object.entries(launcherVars(launcherPlace(config.launcherPosition)))) ui.style.setProperty(k, v);
  const el = layers(config, t);
  ui.append(el.hl, el.hlLabel, el.pins, el.launcher, el.bar, el.panel, el.popLayer, el.tip, el.toast);
  el.launcher.addEventListener('click', () => ctx.setOpen(true));

  // Filled in below: core actions here, the rest by each part.
  const ctx = {
    config, transport, store, life, shield, host, shadow, ui, el,
    app: config.app ?? '',
    errors, t, ns,
    shoot: mark => builtInShot(host, mark),
    state, notes: [] as StoredNote[], version: '', draft: null, page: keyNow(), focusId: null, busy: false,
    persist: () => store.saveSession({ open: state.open, mode: state.mode, panel: state.panel, scope: state.scope, showDone: state.showDone }),
  } as Partial<Ctx> as Ctx;

  Object.assign(ctx, core(ctx, keyNow));
  Object.assign(ctx, toastPart(ctx), reviewPart(ctx), barPart(ctx), pinsPart(ctx), panelPart(ctx), draftPart(ctx), textPart(ctx), sketchPart(ctx), dragPart(ctx));
  Object.assign(ctx, visualEditor(ctx));
  installInput(ctx);
  ctx.syncLoop = startLoop(ctx);

  await ctx.poll(true);
  ctx.renderAll();
  if (!ctx.restoreDraft() && state.open) ctx.releaseTextFocus();   // the page's autofocus ran meanwhile
}

/** The launcher's size in px: a named size, or a number (also as text) within 20–64. */
export function launcherPx(v: OverlayConfig['launcherSize']): number {
  if (v === 'small') return 26;
  if (v === 'large') return 40;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? +v : NaN;
  return Number.isFinite(n) ? Math.max(20, Math.min(64, Math.round(n))) : 32;
}

/** The host element on <html> with its shadow root; put back if the app replaces <html>'s children. */
function createHost(life: Life) {
  const host = document.createElement('redline-root');
  host.setAttribute('style', 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block;');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.append(h('style', {}, CSS));
  const ui = h('div', { class: 'rl' });
  shadow.append(ui);
  const attach = () => { if (!life.ended && !host.isConnected) document.documentElement.append(host); };
  attach();
  const mo = new MutationObserver(attach);
  mo.observe(document.documentElement, { childList: true });
  life.add(() => { mo.disconnect(); host.remove(); });
  return { host, shadow, ui };
}

function layers(config: OverlayConfig, t: Translate): Layers {
  return {
    launcher: h('button', { class: 'launcher', title: t('launcherTitle', { hotkey: config.hotkey }) + (config.draggable ? ` · ${t('dragLauncher')}` : ''), html: ICON }),
    hl: h('div', { class: 'hl', style: 'display:none' }),
    hlLabel: h('div', { class: 'hl-label', style: 'display:none' }),
    pins: h('div'),
    tip: h('div', { class: 'tip', style: 'display:none' }),
    bar: h('div', { class: 'bar' }),
    panel: h('div', { class: 'panel' }),
    popLayer: h('div'),
    toast: h('div', {class: 'toast', style: 'display:none'}),
  };
}

/** Notes, open/close, modes and the page key. */
function core(ctx: Ctx, keyNow: () => string) {
  const { state, config } = ctx;
  let requested = 0, latestResponse = 0;

  async function poll(force = false) {
    const request = ++requested;
    const since = force ? undefined : ctx.version || undefined;
    try {
      const data = await ctx.transport.load(since);
      if (request < latestResponse || ctx.life.ended) return;
      latestResponse = request;
      if (!data) {
        if (since !== ctx.version) await poll(true);
        return;
      }
      ctx.version = data.version;
      ctx.notes = data.notes;
      config.dir = data.root;
      ctx.renderAll();
    } catch {
      // A failed poll cannot replace the last complete snapshot.
      latestResponse = Math.max(latestResponse, request);
    }
  }

  const errorMessage = (e: unknown) => e instanceof Error ? e.message : String(e);
  async function refreshOnConflict(error: unknown) {
    if (error instanceof NoteRequestError && (error.status === 409 || error.status === 404)) await poll(true);
  }

  async function updateNote(id: string, patch: NoteUpdateRequest) {
    try { await ctx.transport.update(id, patch); }
    catch (e) {
      await refreshOnConflict(e);
      const toggle = patch.done !== undefined && patch.body === undefined;
      const error = toggle && e instanceof NoteRequestError && e.status === 409
        ? 'This note changed. Review the latest instruction and try again.' : errorMessage(e);
      ctx.toast(ctx.t('updateFailed', { error }), true);
      return false;
    }
    await poll(true);
    return true;
  }
  async function removeNote(id: string, revision: string) {
    try { await ctx.transport.remove(id, revision); }
    catch (e) { await refreshOnConflict(e); ctx.toast(ctx.t('deleteFailed', { error: errorMessage(e) }), true); return false; }
    await poll(true);
    return true;
  }
  async function sendMessage(id: string, body: string) {
    try { await ctx.transport.message(id, body); }
    catch (e) { ctx.toast(ctx.t('sendFailed', { error: errorMessage(e) }), true); return false; }
    await poll(true);
    return true;
  }

  // Monorepos: every app's notes come back from the store; this app only pins and numbers its own.
  const pageNotes = (p = ctx.page, a = ctx.app) => ctx.notes.filter(n => n.page === p && (n.app ?? '') === a);
  const numberOf = (n: Note) => pageNotes(n.page, n.app ?? '').indexOf(n as StoredNote) + 1;
  const openCount = () => ctx.notes.filter(n => !n.done).length;

  // An autofocused field would swallow the single-key shortcuts (C, T, S, N). Only text fields
  // are blurred (a focused menu item keeps focus), and quietly, so an open combobox stays open.
  function releaseTextFocus() {
    const a = document.activeElement;
    if (a instanceof HTMLElement && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) ctx.shield.quietly(() => a.blur());
  }

  function setOpen(v: boolean) {
    const colourSave = !v && ctx.finishColour();
    if (colourSave) { void colourSave.then(saved => { if (saved) setOpen(false); }); return; }
    if (!v && keepDraft('closing Redline')) return;
    state.open = v;
    if (v) releaseTextFocus();
    if (!v) { ctx.cancelDraft(); state.mode = 'idle'; state.panel = false; ctx.hideHl(); }
    ctx.persist(); ctx.renderAll();
  }

  function keepDraft(action: string) {
    if (ctx.busy) return true;
    const focus = ctx.draftFocus();
    if (!focus) return false;
    focus();
    ctx.toast(`Save or cancel your draft before ${action}.`, true);
    return true;
  }

  function setMode(m: Mode) {
    const colourSave = ctx.finishColour();
    if (colourSave) { void colourSave.then(saved => { if (saved) setMode(m); }); return false; }
    if (keepDraft('switching modes')) return false;
    if (ctx.draft) ctx.cancelDraft();
    if (m !== 'idle' && !state.open) { state.open = true; }
    state.mode = state.mode === m ? 'idle' : m;
    if (state.mode === 'sketch') ctx.startSketch();
    ctx.hideHl(); ctx.persist(); ctx.renderAll();
    return true;
  }

  function renderAll() {
    if (ctx.life.ended) return;
    checkPage();
    ctx.review.renderScope();
    ctx.renderLauncher(); ctx.renderBar(); ctx.renderPanel(); ctx.syncPanel();
    ctx.syncLoop(ctx.renderPins());
    ctx.syncEditor();
  }

  // A new page key means a new notes file and pin set.
  function checkPage() {
    const p = keyNow();
    if (p === ctx.page) return false;
    ctx.page = p;
    if (ctx.draft && !ctx.draft.sketch) ctx.cancelDraft();
    return true;
  }

  return { poll, updateNote, removeNote, sendMessage, pageNotes, numberOf, openCount, releaseTextFocus, setOpen, setMode, renderAll, checkPage };
}

/** Keep visible pins in place and the agent's live tab address up to date. */
function startLoop(ctx: Ctx) {
  const { life, state } = ctx;
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  let hasPins = false;
  let raf = 0;
  const reposition = () => {
    if (raf || !hasPins && !ctx.draft) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      ctx.renderPins();
      if (ctx.draft?.el && !ctx.draft.sketch && !ctx.busy) ctx.showHl(ctx.draft.el, null, ctx.draft.type === 'text' ? 'text' : '');
    });
  };
  life.add(() => cancelAnimationFrame(raf));
  life.on(window, 'scroll', reposition, true);
  life.on(window, 'resize', () => { reposition(); if (state.panel) ctx.syncPanel(); });
  const stall = {
    probe: () => ctx.transport.config(),
    stalled: () => { console.warn(`[redline] ${ctx.t('tooManyStreams')}`); ctx.toast(ctx.t('tooManyStreams'), true, 20_000); },
  };
  const t = ctx.transport;
  let conn: LiveConnection | null = null, sent = '';
  const where = (): LiveQuery => ({ page: ctx.page, path: location.pathname + location.search, title: document.title });
  const feed = ctx.config.live && !inFrame() ? gatedFeed({
    open(up) {
      const location = where();
      const c: LiveConnection = t.live(location, {
        up,
        ask: a => c.reply(a.req, answer(a, ctx.errors, ctx.previewTarget)),
      });
      conn = c; sent = JSON.stringify(location);
      return () => { c.close(); if (conn === c) conn = null; };
    },
    resumed: () => void ctx.poll(), stall,
  }) : null;
  function publishLocation() {
    if (!conn) return;
    const location = where(), next = JSON.stringify(location);
    if (next !== sent) { sent = next; conn.moved(location); }
  }
  function routeChanged() {
    if (ctx.checkPage()) ctx.renderAll();
    publishLocation();
  }
  life.on(navigation, 'currententrychange', () => queueMicrotask(routeChanged));
  if (feed) {
    const title = new MutationObserver(publishLocation);
    title.observe(document.head, { subtree: true, childList: true, characterData: true });
    life.add(() => { title.disconnect(); feed.stop(); });
  }

  let pinsTimer: ReturnType<typeof setInterval> | undefined;
  let notesTimer: ReturnType<typeof setInterval>;
  let notesDelay = 0;
  function pollNotes() {
    routeChanged();
    feed?.update();
    if (!document.hidden) void ctx.poll();
  }
  function syncLoop(pins: boolean) {
    hasPins = pins;
    // Older browsers lack same-document navigation events for pushState/replaceState.
    if (hasPins || !navigation) {
      pinsTimer ??= setInterval(() => {
        if (!navigation) routeChanged();
        if (hasPins) ctx.renderPins();
      }, 500);
    } else {
      clearInterval(pinsTimer);
      pinsTimer = undefined;
    }
    const delay = state.open ? 2000 : 6000;
    if (delay !== notesDelay) {
      clearInterval(notesTimer);
      notesDelay = delay;
      notesTimer = setInterval(pollNotes, delay);
    }
  }
  life.add(() => { clearInterval(pinsTimer); clearInterval(notesTimer); });
  syncLoop(false);
  return syncLoop;
}
