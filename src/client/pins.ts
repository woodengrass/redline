// Numbered pins, nearby note clusters, and their hover tooltip.

import type { Note } from '../shared/types.ts';
import { clip } from './anchor.ts';
import { disclosure } from './disclosure.ts';
import { esc, h } from './dom.ts';
import type { Part } from './context.ts';
import { marksFrom } from './marks.ts';
import { bboxOf, shape, shapeSvg } from './sketch.ts';

export const markBounds = (n: Note) => bboxOf(marksFrom(n).items.map(shape));
export const PIN_LAYOUT_INTERVAL_MS = 500;

type Point = { x: number; y: number };
type Anchor = { note: Note; rect: DOMRect };
type Marker = { point: Point; notes: Note[] };
type Viewport = { width: number; height: number; size: number };
const EDGE = 4;
const GAP = 8;
const MAX_SEPARATE = 3;
const MAX_SCROLL_SAMPLES = 5000;
const CONTROLS = 'a[href], area[href], button, input, select, textarea, summary, iframe, label, audio[controls], video[controls], ' +
  '[tabindex], [onclick], [contenteditable]:not([contenteditable=false]), ' +
  '[role~="button"], [role~="link"], [role~="checkbox"], [role~="radio"], [role~="switch"], [role~="slider"], ' +
  '[role~="menuitem"], [role~="menuitemcheckbox"], [role~="menuitemradio"], [role~="tab"], [role~="option"], [role~="combobox"], [role~="textbox"]';

const onScreen = ({ x, y }: Point, { width, height, size }: Viewport) =>
  x >= EDGE && x + size <= width - EDGE && y >= EDGE && y + size <= height - EDGE;

function pinPoints(rect: DOMRect, fx: number, fy: number, { width, height, size }: Viewport): Point[] {
  const x = rect.left + rect.width * Math.max(0, Math.min(fx, 1)) - size / 2;
  const y = rect.top + rect.height * Math.max(0, Math.min(fy, 1)) - size / 2;
  const above = { x, y: rect.top - size - GAP };
  const below = { x, y: rect.bottom + GAP };
  // Short controls often follow their labels or instructions. Try below them first.
  const vertical = rect.height <= 2 * size ? [below, above] : [above, below];
  const points = vertical.filter(p => p.y >= EDGE && p.y + size <= height - EDGE);
  const sides = [{ x: rect.right + GAP, y }, { x: rect.left - size - GAP, y }];
  points.push(...sides.filter(p => p.x >= EDGE && p.x + size <= width - EDGE));
  if (!points.length) points.push({ x, y });   // a viewport-filling target has no nearby edge
  return points.map(p => ({
    x: Math.max(EDGE, Math.min(p.x, width - size - EDGE)),
    y: Math.max(EDGE, Math.min(p.y, height - size - EDGE)),
  }));
}

function layout(anchors: Anchor[], viewport: Viewport, hits: Map<string, boolean>): Marker[] {
  if (!anchors.length) return [];
  const { size } = viewport;
  const pitch = size + 2 * GAP;
  const nearby = (a: Point, b: Point) => Math.abs(a.x - b.x) < pitch && Math.abs(a.y - b.y) < pitch;
  const clear = (p: Point, rect: DOMRect) =>
    p.x + size <= rect.left || p.x >= rect.right || p.y + size <= rect.top || p.y >= rect.bottom;
  const controls = new Map<Element, boolean>();
  const originX = scrollX, originY = scrollY;
  const offsets = [0.5, size / 2, size - 0.5];
  function isControl(element: Element) {
    const cached = controls.get(element);
    if (cached !== undefined) return cached;
    const hit = element.closest(CONTROLS) !== null;
    controls.set(element, hit);
    return hit;
  }
  function coversControl({ x, y }: Point) {
    const key = `${x + originX},${y + originY}`;
    const cached = hits.get(key);
    if (cached !== undefined) return cached;
    const hit = offsets.some(dx => offsets.some(dy => document.elementsFromPoint(x + dx, y + dy).some(isControl)));
    hits.set(key, hit);
    return hit;
  }
  const fits = (p: Point, rects: DOMRect[]) => onScreen(p, viewport) && rects.every(r => clear(p, r)) && !coversControl(p);
  const shifts = [0, pitch, -pitch, 2 * pitch, -2 * pitch];
  function firstSlot(points: Point[], fits: (point: Point) => boolean) {
    for (const { x, y } of points) for (const shift of shifts) {
      const point = { x: x + shift, y };
      if (fits(point)) return point;
    }
  }
  const pointsFor = ({ note, rect }: Anchor) => pinPoints(rect, note.target?.fx ?? 1, note.target?.fy ?? 0, viewport);
  const groups: { point: Point; items: Anchor[] }[] = [];
  for (const anchor of anchors) {
    const points = pointsFor(anchor);
    const point = firstSlot(points, p => fits(p, [anchor.rect])) ?? points[0]!;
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
      const slot = firstSlot(pointsFor(anchor), p =>
        !occupied.some(q => nearby(p, q)) && !positions.some(q => nearby(p, q)) && fits(p, rects));
      if (!slot) return cluster;
      positions.push(slot);
    }
    occupied.push(...positions.slice(1));
    return items.map(({ note }, i) => ({ point: positions[i]!, notes: [note] }));
  });
}

type Placement = Viewport & { anchors: Anchor[]; markers: Marker[] };

function scrollOffset(previous: Placement, anchors: Anchor[], viewport: Viewport): Point | undefined {
  if (previous.width !== viewport.width || previous.height !== viewport.height || previous.size !== viewport.size ||
    previous.anchors.length !== anchors.length) return;
  const first = anchors[0]?.rect, oldFirst = previous.anchors[0]?.rect;
  if (!first || !oldFirst) return { x: 0, y: 0 };
  const x = first.x - oldFirst.x, y = first.y - oldFirst.y;
  // Separation still holds when the entire set of anchors translates together.
  if (anchors.some(({ note, rect }, i) => {
    const old = previous.anchors[i]!;
    return old.note !== note || old.rect.x + x !== rect.x || old.rect.y + y !== rect.y ||
      old.rect.width !== rect.width || old.rect.height !== rect.height;
  })) return;
  if (previous.markers.every(({ point }) => onScreen({ x: point.x + x, y: point.y + y }, viewport))) return { x, y };
}

export const pinsPart: Part<'renderPins' | 'targetOf' | 'previewMarks'> = ctx => {
  const { el, state, config } = ctx;
  const pinEls = new Map<string, HTMLButtonElement>();
  const ink = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ink.setAttribute('class', 'note-marks');
  el.pins.append(ink);
  let preview: Note | undefined;
  function previewMarks(note?: Note) {
    const next = note ?? (state.panel ? ctx.pageNotes().find(n => n.id === ctx.focusId) : undefined);
    preview = next?.done ? undefined : next;
    ink.innerHTML = marksFrom(preview).items.map(mark => shapeSvg(shape(mark))).join('');
    positionMarks();
  }
  function positionMarks() {
    if (preview) ink.setAttribute('viewBox', `${scrollX} ${scrollY} ${innerWidth} ${innerHeight}`);
  }
  let marked = new Map<string, Note[]>();
  const picker = h('div', { id: 'redline-pin-picker', class: 'pin-picker', role: 'group', 'aria-label': 'Notes in this cluster' });
  const menu = disclosure(picker, ctx.life);
  el.pins.append(picker);
  let pickerId: string | undefined;
  let pickerContent = '';
  let hoveredId: string | undefined;
  let placement: Placement | undefined;
  const neighborHits = new Map<string, boolean>();
  let sampledAt = -Infinity;
  let targets: { note: Note; element?: Element | null }[] = [];
  let bindingRevision = -1;
  let bindingPage: string | undefined;
  let size = 0;
  function targetOf(n: Note) {
    return ctx.bindings.resolve(ctx.bindings.ref(n), 'pin') ?? null;
  }

  function openNote(id: string) {
    menu.close(true);
    clearPinHover();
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
    button.addEventListener('mouseenter', () => {
      const notes = marked.get(id);
      if (notes?.length === 1) showPinHover(button, notes[0]!);
    });
    button.addEventListener('mouseleave', () => { if (hoveredId === id) clearPinHover(); });
    button.addEventListener('click', () => {
      const notes = marked.get(id)!;
      if (notes.length === 1) { openNote(id); return; }
      pickerId = id;
      updatePicker(notes);
      positionPicker(button);
      menu.toggle(button);
    });
    el.pins.append(button);
    pinEls.set(id, button);
    return button;
  }

  function renderPins(mode: 'refresh' | 'scroll' | 'layout' = 'refresh') {
    if (mode === 'refresh') previewMarks();
    else positionMarks();
    const readTargets = mode === 'refresh' || bindingRevision !== ctx.bindings.revision || bindingPage !== ctx.page;
    if (readTargets) {
      if (bindingPage !== ctx.page) placement = undefined;
      const show = state.open || config.launcher;
      const list = show ? ctx.pageNotes().filter(n => !n.done && ((!n.whole && n.target) || n.regions?.length || n.drawings?.length)) : [];
      targets = list.map(note => ({
        note, element: ctx.bindings.ref(note)?.readOnlyComment ? undefined : targetOf(note),
      }));
      bindingRevision = ctx.bindings.revision;
      bindingPage = ctx.page;
    }
    if (mode !== 'scroll' || !placement)
      size = targets.length ? Number.parseFloat(getComputedStyle(el.pins).getPropertyValue('--pin-size')) : 0;
    const width = innerWidth, height = innerHeight;
    const viewport = { width, height, size };
    const anchors: Anchor[] = [];
    for (const { note, element: snapshot } of targets) {
      const element = snapshot === undefined ? targetOf(note) : snapshot;
      let r = element?.isConnected && note.type !== 'sketch' ? element.getBoundingClientRect() : undefined;
      if (!r) {
        const b = markBounds(note);
        if (b) r = new DOMRect(b[0] - scrollX, b[1] - scrollY, Math.max(4, b[2]), Math.max(4, b[3]));
        else if (element?.isConnected) r = element.getBoundingClientRect();
        else continue;
      }
      if ((!r.width && !r.height) || r.bottom < 0 || r.top > height || r.right < 0 || r.left > width) continue;
      anchors.push({ note, rect: r });
    }
    const needsRefresh = mode !== 'scroll' || !placement;
    // A reconciled target snapshot needs a new placement, but can still use
    // the recent neighbor samples on the same page.
    const offset = !needsRefresh && !readTargets && placement && scrollOffset(placement, anchors, viewport);
    const pickerOpen = pickerId !== undefined && menu.isOpen();
    if (placement && offset) {
      for (const { point, notes } of placement.markers) {
        const pin = pinEls.get(notes[0]!.id)!;
        pin.style.left = `${point.x + offset.x}px`;
        pin.style.top = `${point.y + offset.y}px`;
      }
      if (pickerId && pickerOpen) positionPicker(pinEls.get(pickerId)!);
      return targets.length > 0;
    }
    const now = performance.now();
    // A stale grouping must not dismiss a list or change what a focused pin opens.
    const focusedPin = ctx.shadow.activeElement?.matches('.pin:focus-visible');
    if (needsRefresh || pickerOpen || focusedPin || now - sampledAt >= PIN_LAYOUT_INTERVAL_MS || neighborHits.size > MAX_SCROLL_SAMPLES) {
      neighborHits.clear();
      sampledAt = now;
    }
    const markers = layout(anchors, viewport, neighborHits);
    placement = { anchors, markers, ...viewport };
    const nextMarked = new Map<string, Note[]>();
    for (const { point, notes } of markers) {
      const n = notes[0]!, cluster = notes.length > 1;
      nextMarked.set(n.id, notes);
      const pin = pinFor(n.id);
      const old = marked.get(n.id);
      if (mode === 'refresh' || old?.[0] !== n || old.length !== notes.length) {
        const number = cluster ? notes.length : ctx.numberOf(n);
        pin.className = `pin ${cluster ? 'cluster' : n.type}`;
        pin.setAttribute('aria-label', cluster ? `${number} notes` : `Note ${number}`);
        if (pin.textContent !== String(number)) pin.textContent = String(number);
        menu.target(pin, cluster);
      }
      const left = `${point.x}px`, top = `${point.y}px`;
      if (pin.style.left !== left) pin.style.left = left;
      if (pin.style.top !== top) pin.style.top = top;
    }
    marked = nextMarked;
    // Removing a hovered button (or turning it into a cluster) need not fire mouseleave.
    if (hoveredId && marked.get(hoveredId)?.length !== 1) clearPinHover();
    for (const [id, pin] of pinEls) if (!marked.has(id)) { pin.remove(); pinEls.delete(id); }
    if (pickerId && pickerOpen) {
      const notes = marked.get(pickerId);
      if (!notes || notes.length < 2) menu.close();
      else {
        updatePicker(notes);
        positionPicker(pinEls.get(pickerId)!);
      }
    }
    return targets.length > 0;
  }

  function clearPinHover() {
    hoveredId = undefined;
    previewMarks();
    el.tip.style.display = 'none';
    if (!ctx.draft) ctx.hideHl();
  }

  function showPinHover(button: HTMLButtonElement, n: Note) {
    hoveredId = n.id;
    previewMarks(n);
    const target = targetOf(n);
    if (target && !ctx.draft) ctx.showHl(target, null);
    const pin = button.getBoundingClientRect();
    el.tip.innerHTML = tipHtml(n, ctx.t('seeSketch'));
    el.tip.style.display = '';
    el.tip.style.left = `${Math.max(GAP, Math.min(pin.right + GAP, innerWidth - el.tip.offsetWidth - GAP))}px`;
    el.tip.style.top = `${Math.min(pin.top, innerHeight - el.tip.offsetHeight - 8)}px`;
  }

  return { renderPins, targetOf, previewMarks };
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
