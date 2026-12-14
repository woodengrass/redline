import type { Note, StoredNote } from '../shared/types.ts';

import { pageKey } from '../shared/page.ts';
import { launcherPlace, launcherVars } from '../shared/place.ts';
import { screenshot as builtInShot, stopTabCapture } from './capture.ts';
import { h, inFrame, Life } from './dom.ts';
import { captureErrors } from './errors.ts';
import { shieldApp } from './shield.ts';
import { CSS } from './styles.ts';
import { transport, noteCommands, NoteRequestError, type LiveConnection, type LiveQuery } from './transport.ts';
import { gatedFeed } from './feed.ts';
import { answer } from './live.ts';
import { ICON, type Ctx, type Layers, type Mode, type UiParts, type ViewState } from './context.ts';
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
import { draftStore, storage } from './draft-store.ts';
import { createWork, currentPageUrl } from './work.ts';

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
  const keyNow = () => pageKey(currentPageUrl(), config.pageKey);
  const shield = shieldApp(host, life, shadow);
  const store = storage(ns);
  life.add(stopTabCapture);

  const app = config.app ?? '';
  const drafts = draftStore(ns, app);
  const state: ViewState = { open: false, mode: 'idle', panel: false, scope: 'page', showDone: false, ...drafts.viewStore.read() };
  // Resume only modes whose state survives a reload.
  if (!['idle', 'text', 'comment', 'edit'].includes(state.mode)) state.mode = 'idle';

  ui.style.setProperty('--launcher', `${launcherPx(config.launcherSize)}px`);
  for (const [k, v] of Object.entries(launcherVars(launcherPlace(config.launcherPosition)))) ui.style.setProperty(k, v);
  const el = layers(config, t);
  ui.append(el.hl, el.hlLabel, el.pins, el.launcher, el.bar, el.panel, el.popLayer, el.tip, el.toast);
  el.launcher.addEventListener('click', () => ctx.setOpen(true));

  const work = createWork(app, drafts, (...args) => ctx.toast(...args), () => ctx.busy, () => ctx.page);
  const base = {
    config, transport, store, life, shield, host, shadow, ui, el,
    app, work, draftStore: drafts,
    errors, t, ns,
    shoot: (mark: Parameters<Ctx['shoot']>[0]) => builtInShot(host, mark),
    state, savedNotes: [] as StoredNote[], version: '', draft: null, page: keyNow(), focusId: null, busy: false,
    persist: () => drafts.viewStore.write(state),
  };

  const services = core(() => ctx, keyNow, state, config);
  const ctx: Ctx = Object.assign(base, services, {} as UiParts);
  const parts = {
    ...toastPart(ctx), ...reviewPart(ctx), ...barPart(ctx), ...pinsPart(ctx), ...draftPart(ctx),
    ...panelPart(ctx), ...textPart(ctx), ...sketchPart(ctx), ...dragPart(ctx), ...visualEditor(ctx),
  } satisfies Omit<UiParts, 'syncLoop'>;
  Object.assign(ctx, parts);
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
function core(context: () => Ctx, keyNow: () => string, state: ViewState, config: OverlayConfig) {
  let requested = 0, latestResponse = 0;

  async function poll(force = false) {
    const ctx = context();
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
      // Removing the hovered pin or card does not dispatch mouseleave.
      if (!ctx.draft) ctx.hideHl();
      ctx.el.tip.style.display = 'none';
      ctx.savedNotes = data.notes;
      ctx.draftStore.reconcile(data.notes);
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

  const notes = noteCommands(async (command, request) => {
    const ctx = context();
    const { kind } = command;
    const original = kind === 'revise' && command.changes.afterValues && !command.changes.discardEdit &&
      ctx.savedNotes.find(n => n.id === command.opened.id && n.revision === command.opened.revision);
    try {
      const saved = await request();
      if (original && saved) ctx.editRevised(original, saved);
    }
    catch (e) {
      await refreshOnConflict(e);
      const error = kind === 'setDone' && e instanceof NoteRequestError && e.status === 409
        ? 'This note changed. Review the latest instruction and try again.' : errorMessage(e);
      ctx.toast(ctx.t(kind === 'remove' ? 'deleteFailed' : kind === 'message' ? 'sendFailed' : 'updateFailed', { error }), true);
      return false;
    }
    await poll(true);
    return true;
  });

  // Monorepos: every app's notes come back from the store; this app only pins and numbers its own.
  const pageNotes = (p = context().page, a = context().app) => context().savedNotes.filter(n => n.page === p && (n.app ?? '') === a);
  const numberOf = (n: Note) => pageNotes(n.page, n.app ?? '').indexOf(n as StoredNote) + 1;
  const openCount = () => context().savedNotes.filter(n => !n.done).length;

  // An autofocused field would swallow the single-key shortcuts (C, T, S, N). Only text fields
  // are blurred (a focused menu item keeps focus), and quietly, so an open combobox stays open.
  function releaseTextFocus() {
    const ctx = context();
    const a = document.activeElement;
    if (a instanceof HTMLElement && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) ctx.shield.quietly(() => a.blur());
  }

  function setOpen(v: boolean) {
    const ctx = context();
    if (!v && !ctx.work.before('close', () => setOpen(false))) return;
    state.open = v;
    if (v) releaseTextFocus();
    if (!v) { ctx.cancelDraft(); state.mode = 'idle'; state.panel = false; ctx.hideHl(); }
    ctx.persist(); ctx.renderAll();
  }

  function setMode(m: Mode) {
    const ctx = context();
    if (!ctx.work.before('switchMode', () => setMode(m))) return false;
    if (ctx.draft) ctx.cancelDraft();
    if (m !== 'idle' && !state.open) { state.open = true; }
    state.mode = state.mode === m ? 'idle' : m;
    if (state.mode === 'sketch') ctx.startSketch();
    ctx.hideHl(); ctx.persist(); ctx.renderAll();
    return true;
  }

  function renderAll() {
    const ctx = context();
    if (ctx.life.ended) return;
    checkPage();
    ctx.review.renderScope();
    ctx.renderLauncher(); ctx.renderBar();
    ctx.syncEditor();
    ctx.renderPanel(); ctx.syncPanel();
    ctx.syncLoop(ctx.renderPins());
  }

  // A new page key means a new notes file and pin set.
  function checkPage() {
    const ctx = context();
    const p = keyNow();
    if (p === ctx.page) return false;
    ctx.work.before('navigate');
    ctx.page = p;
    return true;
  }

  return { poll, notes, pageNotes, numberOf, openCount, releaseTextFocus, setOpen, setMode, renderAll, checkPage };
}

/** Keep visible pins in place and the agent's live tab address up to date. */
function startLoop(ctx: Ctx) {
  const { life, state } = ctx;
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  let hasPins = false;
  let raf = 0;
  let lastScroll = -Infinity;
  let scrolling = false;
  const reposition = (event: Event) => {
    const isScroll = event.type === 'scroll';
    if (isScroll) lastScroll = performance.now();
    const rootScroll = isScroll && (event.target === document || event.target === window);
    scrolling = rootScroll && (!raf || scrolling);
    if (raf || !hasPins && !ctx.draft) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      ctx.renderPins(scrolling ? 'scroll' : 'layout');
      if (ctx.draft?.el && !ctx.draft.sketch && !ctx.busy) ctx.showHl(ctx.draft.el, null, ctx.draft.type === 'text' ? 'text' : '');
    });
  };
  life.add(() => cancelAnimationFrame(raf));
  life.on(window, 'scroll', reposition, true);
  life.on(window, 'resize', e => { reposition(e); if (state.panel) ctx.syncPanel(); });
  const stall = {
    probe: () => ctx.transport.config(),
    stalled: () => { console.warn(`[redline] ${ctx.t('tooManyStreams')}`); ctx.toast(ctx.t('tooManyStreams'), true, 20_000); },
  };
  const t = ctx.transport;
  let conn: LiveConnection | null = null, sent = '';
  const where = (): LiveQuery => {
    const { pathname, search } = currentPageUrl();
    return { page: ctx.page, path: pathname + search, title: document.title };
  };
  const feed = ctx.config.live && !inFrame() ? gatedFeed({
    open(up) {
      const query = where();
      const c: LiveConnection = t.live(query, {
        up,
        ask: a => c.reply(a.req, answer(a, ctx.errors, ctx.bindings)),
      });
      conn = c; sent = JSON.stringify(query);
      return () => { c.close(); if (conn === c) conn = null; };
    },
    resumed: () => void ctx.poll(), stall,
  }) : null;
  function publishLocation() {
    if (!conn) return;
    const query = where(), next = JSON.stringify(query);
    if (next !== sent) { sent = next; conn.moved(query); }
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
        // Scrolling already positions pins. Resample stationary neighbors once
        // it settles, including controls that did not scroll with the page.
        if (hasPins && performance.now() - lastScroll > 100) ctx.renderPins('layout');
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
