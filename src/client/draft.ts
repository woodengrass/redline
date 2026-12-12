// The note being written: its popover, optional screenshot,
// and saving it with its target, screenshot and sketch.

import { describe, labelFor } from './anchor.ts';
import { startTabCapture, tabCaptureActive } from './capture.ts';
import { bboxOf, sketchFile } from './sketch.ts';
import { esc, h, inFrame, instructionField } from './dom.ts';
import { themeOf } from './page-dom.ts';
import type { Ctx, Draft, Part } from './context.ts';
import type { CommentSnapshot } from './draft-store.ts';
import { currentPageUrl } from './work.ts';

type Pop = HTMLElement & { _shot?: HTMLInputElement };

const PLACEHOLDER = { comment: 'placeholderComment', text: 'placeholderText', sketch: 'placeholderSketch' } as const;

export const draftPart: Part<'openDraft' | 'cancelDraft' | 'renderPop' | 'placePop' | 'restoreDraft'> = ctx => {
  const { el, state, config, t } = ctx;
  const popLayer = el.popLayer;
  ctx.work.track(() => {
    const d = ctx.draft, field = popLayer.querySelector('textarea');
    const label = d?.sketch?.unsavedLabel;
    const drawing = d?.sketch?.drawing;
    if (!d || !(drawing || label || field?.value.trim() || d.sketch?.shapes.length || d.to !== undefined ||
      d.editor && d.editor.innerText.trim() !== d.from)) return [];
    const reveal = () => {
      if (ctx.panelState().width >= innerWidth - 240) ctx.togglePanel(false);
      (label ?? field ?? d.editor ?? ctx.ui.querySelector<HTMLElement>('.tools .done'))?.focus();
    };
    return d.type === 'comment' ? [{ kind: 'comment', reveal, stash: stashDraft }]
      : [{ kind: drawing ? 'sketchGesture' : d.type, reveal }];
  });

  // Completion can reload immediately for comments, including their active selection.
  // An in-page text editor or sketch needs its live DOM, so defer its reload instead.
  function stashDraft() {
    const d = ctx.draft!, field = popLayer.querySelector('textarea');
    if (d.type !== 'comment' || !field) return false;
    const snapshot: CommentSnapshot = {
      draft: { x: d.x, y: d.y, pos: d.pos, whole: d.whole, origin: d.origin },
      target: d.target,
      body: field.value,
      screenshot: popLayer.querySelector<Pop>('.pop')?._shot?.checked ?? true,
      selection: [field.selectionStart, field.selectionEnd, field.selectionDirection],
    };
    return ctx.draftStore.saveComment(snapshot);
  }

  function restoreDraft() {
    const snapshot = ctx.draftStore.takeComment();
    if (!snapshot) return false;
    const { draft, target, body, screenshot, selection } = snapshot;
    openDraft({ type: 'comment', ...draft, target, el: target ? ctx.bindings.resolve(ctx.bindings.reference(target, 'draft', 0, true)) : null });
    const field = popLayer.querySelector('textarea')!;
    field.value = body;
    field.setSelectionRange(...selection);
    popLayer.querySelector<Pop>('.pop')!._shot!.checked = screenshot;
    return true;
  }

  function openDraft(d: Draft) {
    if (d.type === 'comment' && d.el && !d.target) d.target = describe(d.el, d.x, d.y);
    ctx.draft = d;
    renderPop();
    ctx.renderBar();
  }

  function cancelDraft() {
    const d = ctx.draft;
    if (!d || ctx.busy) return;
    d.editor?.remove();
    if (d.sketch) { d.sketch.destroy(); state.mode = 'idle'; ctx.persist(); }
    ctx.draft = null;
    ctx.renderTools();   // takes the sketch toolbar away
    popLayer.replaceChildren();
    ctx.hideHl();
    ctx.renderAll();
  }

  /* ---------- the popover ---------- */
  function targetLabel(d: Draft) {
    return d.type === 'sketch' ? t('sketchOf', { what: d.el ? labelFor(d.el) : t('sketchPage') })
      : d.el ? labelFor(d.el) : d.target ? d.target.name || d.target.text || t('notFoundOnPage') : t('wholePage');
  }

  function highlight(d: Draft) {
    if (d.el) ctx.showHl(d.el, null, d.type === 'text' ? 'text' : '');
    else ctx.hideHl();
  }

  function retarget(d: Draft, target: Element | null) {
    d.el = target; d.target = target ? describe(target, d.x, d.y) : undefined; d.whole = !target;
    const pop = popLayer.querySelector('.pop')!;
    pop.querySelector('header')!.replaceWith(popHeader(d, targetLabel(d)));
    highlight(d);
    pop.querySelector('textarea')!.focus({ preventScroll: true });
  }

  function popHeader(d: Draft, what: string) {
    const draggable = config.draggable;
    return h('header', draggable ? { class: 'grab', title: t('popDragTitle'), onpointerdown: (e: PointerEvent) => grab(e, d) } : {},
      h('span', { class: 'what', title: what }, (d.type === 'text' ? '✎ ' : d.type === 'sketch' ? '' : '💬 ') + what),
      d.type === 'comment' && d.el && d.el.parentElement && d.el.parentElement !== document.body
        ? h('button', { title: t('parentTitle'), onclick: () => {
          if (onOrigin(d) && d.el?.isConnected && d.el.parentElement) retarget(d, d.el.parentElement);
          else ctx.toast(t('notFoundOnPage'), true);
        } }, t('parent')) : null,
      d.type === 'comment' && !d.whole ? h('button', { title: t('pageTitle'), onclick: () => retarget(d, null) }, t('page')) : null,
    );
  }

  /**
   * Dragging the popover by its header (D69), to see what it covers. It stays where it was left until
   * the draft closes; the buttons in the header still click.
   */
  function grab(e: PointerEvent, d: Draft) {
    const head = e.currentTarget as HTMLElement, pop = head.closest<HTMLElement>('.pop');
    if (e.button !== 0 || !pop || (e.target as Element).closest('button')) return;
    const r = pop.getBoundingClientRect(), sx = e.clientX, sy = e.clientY;
    try { head.setPointerCapture(e.pointerId); } catch { /* already released */ }
    pop.classList.add('dragging');
    const move = (m: PointerEvent) => { d.pos = { x: r.left + m.clientX - sx, y: r.top + m.clientY - sy }; placePop(); };
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
      head.removeEventListener('pointercancel', up);
      pop.classList.remove('dragging');
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
    head.addEventListener('pointercancel', up);
    e.preventDefault();   // the text field keeps focus, no text selection
    e.stopPropagation();
  }

  function renderPop() {
    const d = ctx.draft!;
    highlight(d);
    const ta = instructionField({ placeholder: t(PLACEHOLDER[d.type]) });
    const shot = h('input', { type: 'checkbox', ...(ctx.store.get('shot', '1') === '1' ? { checked: true } : {}) }) as HTMLInputElement;
    shot.addEventListener('change', () => ctx.store.set('shot', shot.checked ? '1' : '0'));
    const save = h('button', { class: 'btn primary', onclick: () => saveDraft(ta.value) }, t('save'));
    ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveDraft(ta.value); }
      else if (e.key === 'Enter' && !e.shiftKey && d.type !== 'comment' && !ta.value.trim()) { e.preventDefault(); saveDraft(''); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelDraft(); }
    });
    const pop: Pop = h('div', { class: 'pop' },
      popHeader(d, targetLabel(d)),
      d.type === 'text' ? h('div', { class: 'diff', html: `<div class="del">${esc(d.from ?? '')}</div><div class="ins">${esc(d.to ?? '')}</div>` }) : null,
      ta,
      h('footer', {},
        h('label', { title: t('screenshotTitle') }, shot, t('screenshot')),
        h('span', { class: 'btns' }, h('button', { class: 'btn', onclick: cancelDraft }, t('cancel')), save),
      ),
    );
    pop._shot = shot;
    popLayer.replaceChildren(pop);
    placePop();
    setTimeout(() => ta.focus());
  }

  // Near the anchor point, inside the visible viewport. On phones the on-screen keyboard
  // shrinks only the visual viewport, so re-place when it opens or closes.
  function placePop() {
    const pop = popLayer.querySelector<HTMLElement>('.pop');
    const d = ctx.draft;
    if (!pop || !d) return;
    const vv = visualViewport;
    const top = vv?.offsetTop ?? 0, bottom = vv ? vv.offsetTop + vv.height : innerHeight;
    const W = pop.offsetWidth || 360, H = pop.offsetHeight || 200;
    if (d.pos) {   // dragged: where it was left, kept on screen
      const x = Math.max(8, Math.min(d.pos.x, innerWidth - W - 8)), y = Math.max(top + 8, Math.min(d.pos.y, bottom - H - 8));
      Object.assign(pop.style, { left: `${Math.round(x)}px`, top: `${Math.round(y)}px` });
      return;
    }
    let x = d.x + 14, y = d.y + 14;
    if (x + W > innerWidth - 8) x = Math.max(8, d.x - W - 14);
    if (x + W > innerWidth - 8) x = Math.max(8, innerWidth - W - 8);
    if (y + H > bottom - 8) y = Math.max(top + 8, bottom - H - 8);
    if (y < top + 8) y = top + 8;
    Object.assign(pop.style, { left: `${x}px`, top: `${y}px` });
  }
  ctx.life.on(visualViewport, 'resize', placePop);
  ctx.life.on(visualViewport, 'scroll', placePop);

  /* ---------- saving ---------- */
  async function saveDraft(text: string) {
    if (ctx.busy) return;
    const d = ctx.draft!;
    const body = text.trim();
    if (d.type === 'comment' && !body) { ctx.toast(t('writeFirst'), true); return; }
    const wantShot = (popLayer.querySelector<Pop>('.pop')?._shot?.checked) ?? true;
    ctx.busy = true;
    popLayer.style.display = 'none';
    ctx.hideHl();
    if (d.editor) d.editor.style.visibility = 'hidden';
    const stopNotice = ctx.savingNotice();
    let ok = false;
    try {
      const req = await buildRequest(ctx, d, body, wantShot);
      const saved = await ctx.transport.create(req);
      stopNotice();
      d.editor?.remove(); d.sketch?.destroy();
      ctx.draft = null;
      popLayer.replaceChildren();
      ctx.hideHl();   // a scroll while saving may have redrawn it (L36)
      ctx.toast(t('saved', { file: saved.file ?? config.dir }));
      state.mode = 'idle'; ctx.persist();   // one note per pick: the next tap goes to the app again (D15)
      ok = true;
    } catch (err) {
      stopNotice();
      ctx.toast(t('saveFailed', { error: err instanceof Error ? err.message : String(err) }), true, 5000);
      if (d.editor) d.editor.style.visibility = '';
    } finally {
      ctx.busy = false;
      popLayer.style.display = '';
      ctx.renderAll();
    }
    // After the toolbar shows idle and picking is free again: a slow reload must not leave a stale
    // "Comment" button that ignores the next tap.
    if (ok) await ctx.poll(true);
  }

  return { openDraft, cancelDraft, renderPop, placePop, restoreDraft };
};

function onOrigin(d: Draft) {
  return d.origin.url === currentPageUrl().href;
}

/** The POST body: the note with its target, page context, screenshot and sketch. */
async function buildRequest(ctx: Ctx, d: Draft, body: string, wantShot: boolean) {
  const canCapture = () => d.type !== 'comment' || onOrigin(d) && (!d.target || !!d.el?.isConnected);
  if (wantShot && canCapture() && ctx.store.get('tabcapture', '0') === '1' && !tabCaptureActive() && !inFrame()) await startTabCapture();
  const el = d.whole ? null : d.el ?? null;
  const target = el && (d.type !== 'comment' || d.origin.page === ctx.page) ? describe(el, d.x, d.y) : d.target;
  if (target && d.type === 'sketch' && d.sketch) {
    // pin at the sketch's top-right corner, relative to the anchor element
    const b = bboxOf(d.sketch.shapes)!, r = el!.getBoundingClientRect();
    target.fx = +(((b[0] + b[2]) - r.x) / (r.width || 1)).toFixed(3);
    target.fy = +((b[1] - r.y) / (r.height || 1)).toFixed(3);
  }
  if (target && d.type === 'text') { target.fx = 1; target.fy = 0; }
  let png: string | undefined;
  if (wantShot && canCapture()) {
    const vr = el?.getBoundingClientRect();
    png = await ctx.shoot({ box: vr && d.type !== 'sketch' ? [vr.x, vr.y, vr.width, vr.height] : undefined, sketch: d.sketch?.snapshot(), crop: d.type !== 'sketch' });
    if (!canCapture()) png = undefined;
  }
  const errors = ctx.errors();
  return {
    note: {
      type: d.type, ...d.origin,
      whole: !target || undefined, target,
      viewport: [innerWidth, innerHeight, Math.round(devicePixelRatio * 100) / 100] as [number, number, number],
      scroll: [Math.round(scrollX), Math.round(scrollY)] as [number, number], theme: themeOf(),
      from: d.from, to: d.to, errors: errors.length ? errors.slice(-5) : undefined, body,
    },
    screenshot: png,
    sketch: d.sketch ? sketchFile(d.sketch.shapes, innerWidth, innerHeight, document.title) : undefined,
  };
}
