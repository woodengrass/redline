import type { Note } from '../shared/types.ts';

import { pageKey } from '../shared/page.ts';
import { launcherPlace, launcherVars } from '../shared/place.ts';
import { screenshot as builtInShot, stopTabCapture } from './capture.ts';
import { h, inFrame, Life, safely, storage } from './dom.ts';
import { captureErrors } from './errors.ts';
import { shieldApp } from './shield.ts';
import { CSS } from './styles.ts';
import { httpTransport, type LiveConnection, type LiveQuery, type StoredNote } from './transport.ts';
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
  const transport = httpTransport();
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
  // Sketches and extension modes don't survive a reload (their state, or the extension, is gone).
  if (state.mode === 'sketch' || state.mode.startsWith('ext:')) state.mode = 'idle';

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
  startLoop(ctx);

  await ctx.poll(true);
  ctx.renderAll();
  if (state.open) ctx.releaseTextFocus();   // reopened after a reload: the page's autofocus ran meanwhile
}

/** The launcher's size in px: a named size, or a number (also as text, from .NET) within 20–64. */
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

  async function poll(force = false) {
    try {
      const data = await ctx.transport.load(force || !ctx.version ? undefined : ctx.version);
      if (!data || ctx.life.ended) return;
      ctx.version = data.version;
      ctx.notes = data.notes as StoredNote[];
      config.dir = data.root;
      ctx.renderAll();
      loadFailed = '';
    } catch (e) {
      // Polling goes on quietly (a restarting dev server); `error` fires once per streak, and again
      // if the reason changes (signed out → workspace gone).
      const msg = (e as Error)?.message ?? String(e);
      if (msg !== loadFailed) { loadFailed = msg; fail('load', e); }
    }
  }
  let loadFailed = '';

  function fail(op: string, e: unknown, id?: string): Error {
    const error = e instanceof Error ? e : new Error(String(e));
    return error;
  }

  /* ---------- store calls from the UI (v4): one place for the events, errors and reload ---------- */
  async function updateNote(id: string, patch: Partial<Note>) {
    try { await ctx.transport.update(id, patch); }
    catch (e) { ctx.toast(ctx.t('updateFailed', { error: fail('update', e, id).message }), true); return false; }
    await poll(true);
    return true;
  }
  async function removeNote(id: string) {
    try { await ctx.transport.remove(id); }
    catch (e) { ctx.toast(ctx.t('deleteFailed', { error: fail('remove', e, id).message }), true); return false; }
    await poll(true);
    return true;
  }
  async function sendMessage(id: string, body: string) {
    if (!ctx.transport.message) return false;
    try { await ctx.transport.message(id, body); }
    catch (e) { ctx.toast(ctx.t('sendFailed', { error: fail('message', e, id).message }), true); return false; }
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
    state.open = v;
    if (v) releaseTextFocus();
    if (!v) { ctx.cancelDraft(); state.mode = 'idle'; state.panel = false; ctx.hideHl(); }
    ctx.persist(); ctx.renderAll();
  }

  function setMode(m: Mode) {
    if (ctx.draft) ctx.cancelDraft();
    if (m !== 'idle' && !state.open) { state.open = true; }
    state.mode = state.mode === m ? 'idle' : m;
    if (state.mode === 'sketch') ctx.startSketch();
    ctx.hideHl(); ctx.persist(); ctx.renderAll();
  }

  function renderAll() {
    if (ctx.life.ended) return;
    ctx.renderLauncher(); ctx.renderBar(); ctx.renderPanel(); ctx.renderPins(); ctx.syncPanel();
    ctx.syncEditor();
  }

  // Route changes (and setPageKey): a new page key means a new notes file and pin set.
  function checkPage() {
    const p = keyNow();
    if (p === ctx.page) return false;
    ctx.page = p;
    if (ctx.draft && !ctx.draft.sketch) ctx.cancelDraft();
    renderAll();
    return true;
  }

  return { poll, fail, updateNote, removeNote, sendMessage, pageNotes, numberOf, openCount, releaseTextFocus, setOpen, setMode, renderAll, checkPage };
}

/** Pins follow scrolling; route changes and the store are watched (change feed, then polling). */
function startLoop(ctx: Ctx) {
  const { life, state } = ctx;
  let raf = 0;
  const reposition = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      ctx.renderPins();
      if (ctx.draft?.el && !ctx.draft.sketch && !ctx.busy) ctx.showHl(ctx.draft.el, null, ctx.draft.type === 'text' ? 'text' : '');
    });
  };
  life.add(() => cancelAnimationFrame(raf));
  life.on(window, 'scroll', reposition, true);
  life.on(window, 'resize', () => { reposition(); ctx.syncPanel(); });
  life.every(() => { if (!ctx.checkPage()) ctx.renderPins(); }, 500);
  const stall = {
    probe: () => ctx.transport.config(),
    stalled: () => { console.warn(`[redline] ${ctx.t('tooManyStreams')}`); ctx.toast(ctx.t('tooManyStreams'), true, 20_000); },
  };
  const t = ctx.transport;
  let conn: LiveConnection | null = null, sent = '';
  const where = (): LiveQuery => ({ page: ctx.page, path: location.pathname + location.search, title: document.title });
  const feed = ctx.config.live && t.live && !inFrame() ? gatedFeed({
    open(up) {
      const c: LiveConnection = t.live!(where(), {
        up,
        ask: a => c.reply(a.req, answer(a, ctx.errors)),
      });
      conn = c; sent = JSON.stringify(where());
      return () => { c.close(); if (conn === c) conn = null; };
    },
    resumed: () => void ctx.poll(), stall,
  }) : null;
  if (feed) life.add(() => feed.stop());
  let lastPoll = 0;
  life.every(() => {
    feed?.update();
    // Client-side routing: the live page's key and path follow.
    if (conn && JSON.stringify(where()) !== sent) { sent = JSON.stringify(where()); conn.moved(where()); }
    if (document.hidden) return;
    const every = state.open ? 2000 : 6000;
    if (Date.now() - lastPoll >= every) { lastPoll = Date.now(); void ctx.poll(); }
  }, 1000);
}
