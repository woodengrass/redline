// Numbered pins, nearby note clusters, and their hover tooltip.

import type { Note } from '../shared/types.ts';
import { clip, resolve } from './anchor.ts';
import { closeDisclosure, initDisclosure, isDisclosureOpen, setDisclosureTarget, toggleFallbackDisclosure } from './disclosure.ts';
import { esc, h } from './dom.ts';
import type { Part } from './context.ts';

type Point = { x: number; y: number };
type Anchor = { note: Note; rect: DOMRect; points: Point[] };
type Marker = { point: Point; notes: Note[] };
const EDGE = 4;
const GAP = 8;
const MAX_SEPARATE = 3;
const CONTROLS = 'a[href], area[href], button, input, select, textarea, summary, iframe, label, audio[controls], video[controls], ' +
  '[tabindex], [onclick], [contenteditable]:not([contenteditable=false]), ' +
  '[role~="button"], [role~="link"], [role~="checkbox"], [role~="radio"], [role~="switch"], [role~="slider"], ' +
  '[role~="menuitem"], [role~="menuitemcheckbox"], [role~="menuitemradio"], [role~="tab"], [role~="option"], [role~="combobox"], [role~="textbox"]';

function pinPoints(rect: DOMRect, fx: number, fy: number, size: number): Point[] {
  const x = rect.left + rect.width * Math.max(0, Math.min(fx, 1)) - size / 2;
  const y = rect.top + rect.height * Math.max(0, Math.min(fy, 1)) - size / 2;
  const above = { x, y: rect.top - size - GAP };
  const below = { x, y: rect.bottom + GAP };
  // Short controls often follow their labels or instructions. Try below them first.
  const vertical = rect.height <= 2 * size ? [below, above] : [above, below];
  const points = vertical.filter(p => p.y >= EDGE && p.y + size <= innerHeight - EDGE);
  const sides = [{ x: rect.right + GAP, y }, { x: rect.left - size - GAP, y }];
  points.push(...sides.filter(p => p.x >= EDGE && p.x + size <= innerWidth - EDGE));
  if (!points.length) points.push({ x, y });   // a viewport-filling target has no nearby edge
  return points.map(p => ({
    x: Math.max(EDGE, Math.min(p.x, innerWidth - size - EDGE)),
    y: Math.max(EDGE, Math.min(p.y, innerHeight - size - EDGE)),
  }));
}

function layout(anchors: Anchor[], size: number): Marker[] {
  if (!anchors.length) return [];
  const pitch = size + 2 * GAP;
  const nearby = (a: Point, b: Point) => Math.abs(a.x - b.x) < pitch && Math.abs(a.y - b.y) < pitch;
  const controls = Array.from(document.querySelectorAll(CONTROLS)).flatMap(el => Array.from(el.getClientRects()));
  const clear = (p: Point, rect: DOMRect) =>
    p.x + size <= rect.left || p.x >= rect.right || p.y + size <= rect.top || p.y >= rect.bottom;
  const fits = (p: Point, rects: DOMRect[]) => p.x >= EDGE && p.x + size <= innerWidth - EDGE &&
    p.y >= EDGE && p.y + size <= innerHeight - EDGE && rects.every(r => clear(p, r)) && controls.every(r => clear(p, r));
  const candidates = ({ points }: Anchor) => points.flatMap(p =>
    [0, 1, -1, 2, -2].map(offset => ({ x: p.x + offset * pitch, y: p.y })));
  const groups: { point: Point; items: Anchor[] }[] = [];
  for (const anchor of anchors) {
    const point = candidates(anchor).find(p => fits(p, [anchor.rect])) ?? anchor.points[0]!;
    const group = groups.find(g => nearby(g.point, point));
    if (group) group.items.push(anchor);
    else groups.push({ point, items: [anchor] });
  }
  const occupied = groups.map(g => g.point);
  return groups.flatMap(({ point, items }): Marker[] => {
    const cluster = [{ point, notes: items.map(({ note }) => note) }];
    const rects = items.map(({ rect }) => rect);
    if (items.length > MAX_SEPARATE || !fits(point, rects)) return cluster;
    const positions = [point];
    for (const anchor of items.slice(1)) {
      const slot = candidates(anchor).find(p =>
        fits(p, rects) && !occupied.some(q => nearby(p, q)) && !positions.some(q => nearby(p, q)));
      if (!slot) return cluster;
      positions.push(slot);
    }
    occupied.push(...positions.slice(1));
    return items.map(({ note }, i) => ({ point: positions[i]!, notes: [note] }));
  });
}

export const pinsPart: Part<'renderPins' | 'targetOf'> = ctx => {
  const { el, state, config } = ctx;
  const pinEls = new Map<string, HTMLButtonElement>();
  let marked = new Map<string, Note[]>();
  const picker = h('div', { id: 'redline-pin-picker', class: 'pin-picker', role: 'group', 'aria-label': 'Notes in this cluster' });
  initDisclosure(picker, ctx.life);
  el.pins.append(picker);
  let pickerId: string | undefined;
  let pickerContent = '';
  // Resolving a target is a few DOM queries: cached briefly, re-done once the element is gone.
  const resolved = new Map<string, { target: Note['target']; el: Element | null; at: number }>();
  let resolvedFor = ctx.page;   // a new page key (route change) starts a fresh cache

  function targetOf(n: Note) {
    if (resolvedFor !== ctx.page) { resolved.clear(); resolvedFor = ctx.page; }
    const primary = n.targets?.[0] ?? n.target;
    if (primary && (primary.anchorId || n.type === 'edit' && !n.done && !n.previewFinished))
      return ctx.previewTarget(primary, n.id) ?? null;
    const c = resolved.get(n.id);
    if (c && c.target === n.target && (!c.el || c.el.isConnected) && Date.now() - c.at < 1500) return c.el;
    const found = n.target ? resolve(n.target) : null;
    resolved.set(n.id, { target: n.target, el: found, at: Date.now() });
    return found;
  }

  function openNote(id: string) {
    closeDisclosure(picker, true);
    onPinHover(id, false);
    ctx.focusId = id; state.open = true; state.panel = true;
    ctx.persist(); ctx.renderAll();
    const card = el.panel.querySelector('.card.focus');
    const list = card?.parentElement;
    if (!card || !list) return;
    const reveal = () => card.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    reveal();
    // Lazy thumbnails can push the card down after it was already in view.
    let scrollTop = list.scrollTop;
    list.addEventListener('load', function followThumbnails() {
      if (list.scrollTop !== scrollTop) {
        list.removeEventListener('load', followThumbnails, true);
        return;
      }
      reveal();
      scrollTop = list.scrollTop;
    }, true);
  }

  function positionPicker(pin: HTMLButtonElement) {
    const r = pin.getBoundingClientRect();
    const above = r.top > innerHeight - r.bottom;
    const available = above ? r.top : innerHeight - r.bottom;
    const width = Math.min(280, innerWidth - 2 * GAP);
    Object.assign(picker.style, {
      width: `${width}px`,
      maxHeight: `${Math.min(240, available - 2 * GAP)}px`,
      left: `${Math.max(GAP, Math.min(r.left, innerWidth - width - GAP))}px`,
      top: above ? 'auto' : `${r.bottom + GAP}px`,
      bottom: above ? `${innerHeight - r.top + GAP}px` : 'auto',
    });
  }

  function updatePicker(notes: Note[]) {
    const entries = notes.map(n => ({
      id: n.id,
      number: ctx.numberOf(n),
      label: n.body || n.to || n.target?.text || n.type,
    }));
    const content = JSON.stringify(entries);
    if (content === pickerContent) return;
    pickerContent = content;
    picker.replaceChildren(...entries.map(({ id, number, label }) =>
      h('button', { type: 'button', onclick: () => openNote(id) },
        h('span', { class: 'pin-number' }, String(number)), label)));
  }

  function pinFor(id: string) {
    const pin = pinEls.get(id);
    if (pin) return pin;
    const button = h('button', { class: 'pin', type: 'button' });
    button.addEventListener('mouseenter', () => onPinHover(id, marked.get(id)?.length === 1));
    button.addEventListener('mouseleave', () => onPinHover(id, false));
    button.addEventListener('click', () => {
      const notes = marked.get(id)!;
      if (notes.length === 1) { openNote(id); return; }
      pickerId = id;
      updatePicker(notes);
      positionPicker(button);
      toggleFallbackDisclosure(picker, button);
    });
    el.pins.append(button);
    pinEls.set(id, button);
    return button;
  }

  function renderPins() {
    const show = state.open || config.launcher;
    const list = show ? ctx.pageNotes().filter(n => !n.whole && n.target && (!n.done || state.showDone)) : [];
    const anchors: Anchor[] = [];
    const size = list.length ? Number.parseFloat(getComputedStyle(el.pins).getPropertyValue('--pin-size')) : 0;
    for (const n of list) {
      const target = targetOf(n);
      if (!target) continue;
      const r = target.getBoundingClientRect();
      if ((!r.width && !r.height) || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
      const points = pinPoints(r, n.target!.fx ?? 1, n.target!.fy ?? 0, size);
      anchors.push({ note: n, rect: r, points });
    }
    marked = new Map();
    for (const { point, notes } of layout(anchors, size)) {
      const n = notes[0]!, cluster = notes.length > 1;
      marked.set(n.id, notes);
      const pin = pinFor(n.id);
      const number = cluster ? notes.length : ctx.numberOf(n);
      pin.className = `pin ${cluster ? 'cluster' : n.type}${notes.every(item => item.done) ? ' done' : ''}`;
      pin.setAttribute('aria-label', cluster ? `${number} notes` : `Note ${number}`);
      if (pin.textContent !== String(number)) pin.textContent = String(number);
      setDisclosureTarget(pin, cluster ? picker : null);
      pin.style.left = `${point.x}px`;
      pin.style.top = `${point.y}px`;
    }
    for (const [id, pin] of pinEls) if (!marked.has(id)) { pin.remove(); pinEls.delete(id); }
    if (pickerId && isDisclosureOpen(picker)) {
      const notes = marked.get(pickerId);
      if (!notes || notes.length < 2) closeDisclosure(picker);
      else {
        updatePicker(notes);
        positionPicker(pinEls.get(pickerId)!);
      }
    }
    return list.length > 0;
  }

  function onPinHover(id: string, on: boolean) {
    const n = ctx.savedNotes.find(x => x.id === id);
    if (!on || !n) { el.tip.style.display = 'none'; if (!ctx.draft) ctx.hideHl(); return; }
    const target = targetOf(n);
    if (target && !ctx.draft) ctx.showHl(target, null);
    const pin = pinEls.get(id)!.getBoundingClientRect();
    el.tip.innerHTML = tipHtml(n, ctx.t('seeSketch'));
    el.tip.style.display = '';
    el.tip.style.left = `${Math.max(GAP, Math.min(pin.right + GAP, innerWidth - el.tip.offsetWidth - GAP))}px`;
    el.tip.style.top = `${Math.min(pin.top, innerHeight - el.tip.offsetHeight - 8)}px`;
  }

  return { renderPins, targetOf };
};

/** The tooltip's markup; every note field is escaped. The thread shows its latest message. */
function tipHtml(n: Note, seeSketch: string): string {
  const main = n.type === 'text'
    ? `<div style="color:#ff8a9d;text-decoration:line-through">${esc(clip(n.from, 140))}</div><div style="color:#7ee2b0">${esc(clip(n.to, 140))}</div>${n.body ? '<div style="margin-top:4px">' + esc(n.body) + '</div>' : ''}`
    : esc(n.body || (n.type === 'sketch' ? seeSketch : ''));
  const last = Array.isArray(n.messages) ? n.messages[n.messages.length - 1] : undefined;
  const re = n.reply || (typeof last?.body === 'string' ? clip(last.body, 140) : '');
  return main + (re ? `<div class="re">${esc(re)}</div>` : '');
}
