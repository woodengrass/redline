import type { Change, Drawing, EditProperty, Note, Rect, StoredNote } from '../shared/types.ts';
import { equivalent } from '../shared/changes.ts';
import { pageKey } from '../shared/page.ts';
import { editLabel } from './anchor.ts';
import type { Ctx } from './context.ts';
import { deferredView, h, instructionField } from './dom.ts';
import { editHistory } from './edit-history.ts';
import { movementFrom, resizeFrom } from './geometry.ts';
import { addMark, markName, marksFrom, removeMark, splitMarks, stepMarks, type Mark } from './marks.ts';
import { currentValue, livePreview } from './preview.ts';
import { scrollContainer, siblingGroup } from './reorder.ts';
import { bboxOf, shape, shapeSvg, sketchFile } from './sketch.ts';
import { drawingPalette } from './sketch-tools.ts';
import { hasInstruction, type Selection } from './draft-store.ts';
import { currentPageUrl } from './work.ts';

type Tool = 'Select' | 'Marquee' | 'Point' | 'Region' | 'Box' | 'Arrow' | 'Line' | 'Pen' | 'Label' | 'Reorder';
type Point = [number, number];
type GeometryChange = { change: Change; after(dx: number, dy: number): string };
const arrows: Partial<Record<string, Point>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const editNames: Record<EditProperty, string> = { translate: 'move', width: 'resize', height: 'resize', text: 'text change',
  display: 'delete', color: 'text colour', 'background-color': 'background', siblingIndex: 'reorder' };
type PickerState = { kind: 'actual'; hex?: string; status?: string; value?: string } |
  { kind: 'mixed'; status: 'Mixed' } | { kind: 'transparent'; status: 'Transparent' };

function colourAdjustment(originalValues: Change[]) {
  return (after: string) => originalValues.filter(c => !equivalent(c.property, c.before, after)).map(c => ({ ...c, after }));
}
interface ColourAdjustment {
  input: HTMLInputElement;
  note: Note;
  changes: ReturnType<typeof colourAdjustment>;
  native: boolean;
  pointerAccepted: boolean;
  closed: boolean;
  cancelled: boolean;
}
const empty = (): Selection => ({ targets: [], marks: marksFrom(), body: '', anchor: [10, 10] });
const point = (e: MouseEvent): Point => [e.clientX + scrollX, e.clientY + scrollY];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
const overlaps = (a: DOMRect, b: DOMRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
// Chrome's ~234 × 252 popup can align either horizontal edge and open
// above or below, even when the viewport appears to have room below.
function popupBounds(input: DOMRect) {
  return new DOMRect(input.right - 240, input.top - 260, 480 - input.width, 520 + input.height);
}
function viewport() {
  const vv = window.visualViewport;
  return new DOMRect(vv?.offsetLeft ?? 0, vv?.offsetTop ?? 0, vv?.width ?? innerWidth, vv?.height ?? innerHeight);
}
function rectangle(a: Point, b: Point): Rect {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
}

function marqueeBoxes(host: HTMLElement) {
  const boxes = new Map<HTMLElement, DOMRect>();
  const view = viewport();
  for (const el of document.body.querySelectorAll('*')) {
    if (!(el instanceof HTMLElement) || el === host) continue;
    const r = el.getBoundingClientRect();
    if (r.width && r.height && overlaps(view, r)) boxes.set(el, r);
  }
  return boxes;
}

function marquee([x, y, width, height]: Rect, host: HTMLElement, boxes: ReturnType<typeof marqueeBoxes>) {
  const area = new DOMRect(x - scrollX, y - scrollY, width, height);
  const enclosed = (r: DOMRect) => r.left >= area.left && r.right <= area.right && r.top >= area.top && r.bottom <= area.bottom;
  const chosen: HTMLElement[] = [];
  const range = document.createRange();
  for (const [el, box] of boxes) {
    if (!overlaps(area, box)) continue;
    // Document order visits a component before its descendants, including through display:contents.
    if (chosen.at(-1)?.contains(el)) continue;
    let r = box;
    if (!enclosed(r)) {
      // Text lines often occupy only a fraction of a block's layout width.
      if ((el.childElementCount && !el.matches('button,a,[role=button],p,h1,h2,h3,h4,h5,h6')) || !el.textContent?.trim()) continue;
      range.selectNodeContents(el);
      r = range.getBoundingClientRect();
      if (!r.width || !r.height || !enclosed(r)) continue;
    }
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) continue;
    // Layout boxes include scrolled-out rows. Ask the browser what is actually exposed
    // below the overlay; content inside the component counts as a hit on the component.
    const exposed = (fx: number, fy: number) => {
      const hit = document.elementsFromPoint(r.left + fx * r.width, r.top + fy * r.height).find(node => node !== host);
      return !!hit && el.contains(hit);
    };
    if (exposed(.5, .5) || exposed(.15, .15) || exposed(.85, .15) || exposed(.15, .85) || exposed(.85, .85)) chosen.push(el);
  }
  return chosen;
}

export function visualEditor(ctx: Ctx) {
  const preview = livePreview(ctx);
  const edits = editHistory(ctx, preview);
  const surface = h('div', { class: 'edit-surface', tabindex: '-1', 'aria-label': 'Visual editing canvas' });
  const outlines = h('div', { class: 'edit-outlines' });
  const handle = h('button', { class: 'resize-handle', title: 'Drag to resize', hidden: true });
  const feedback = h('span', { class: 'gesture-feedback', hidden: true });
  const region = h('button', { class: 'gesture-feedback', hidden: true }, 'Use as region');
  const insertion = h('div', { class: 'insertion-line', hidden: true });
  const moveBadge = h('span', { class: 'move-badge', hidden: true, 'aria-hidden': 'true' }, '✥');
  outlines.append(handle, feedback, region, insertion, moveBadge);
  const menu = h('div', { class: 'edit-menu' });
  const grip = ctx.config.draggable ? h('span', { class: 'edit-grip', title: 'Drag editing menu', 'aria-hidden': 'true' }, '⋮⋮') : null;
  const picker = h('select', { 'aria-label': 'Selection tool' });
  const instruction = instructionField({ 'aria-label': 'Instruction', placeholder: 'Instruction…', rows: 1 });
  const controls = h('div', { class: 'edit-row' });
  const tools: Tool[] = ['Select', 'Marquee', 'Point', 'Region', 'Box', 'Arrow', 'Line', 'Pen', 'Label'];
  const option = (tool: Tool) => h('option', { value: tool }, tool);
  picker.append(...tools.map(option));
  const btn = (name: string, fn: () => void) => h('button', { class: 'btn', onclick: fn }, name);
  const saveButton = btn('Save', () => void saveAnnotation());
  const clearButton = btn('Clear', () => { if (!saving) { reset(); surface.focus(); } });
  const undoButton = btn('Undo', () => { surface.focus(); void history(false); });
  const noteRow = h('div', { class: 'edit-row' }, instruction, saveButton);
  const parts = h('select', { 'aria-label': 'Remove target or drawing' });
  const drawButton = btn('Draw', () => { picker.value = 'Box'; chooseTool(); });
  const toolRow = h('div', { class: 'edit-row' }, grip, picker, parts, drawButton);
  const actions = h('div', { class: 'edit-row' });
  const sample = h('span', { class: 'colour-sample', hidden: true });
  menu.append(toolRow, noteRow, controls, actions, sample);
  const layer = h('div', { class: 'edit-workspace', hidden: true }, surface, outlines, menu);
  ctx.ui.insertBefore(layer, ctx.el.pins);
  let selection = empty(), active = false, page = '', saving = false;
  let quick: ReturnType<Ctx['work']['origin']> | undefined;
  const palette = drawingPalette(ctx, {
    choose(tool) {
      if (drag || saving) return;
      picker.value = tool; chooseTool();
    },
    focus: () => surface.focus(),
    history(redo) { surface.focus(); void history(redo); },
    clear() {
      if (drag) return;
      clearMarkFocus(); selection.marks = marksFrom(); surface.focus(); render();
    },
    cancel() {
      if (drag) return;
      ctx.state.mode = 'idle'; ctx.persist(); ctx.renderAll();
    },
    done() {
      if (!quick || drag || textInput) return;
      const b = bboxOf(selection.marks.items.map(shape));
      if (!b) { ctx.toast(ctx.t('nothingDrawn')); return; }
      const el = sketchTarget();
      clearMarkFocus(); palette.close();
      ctx.openDraft({ type: 'sketch', origin: quick, sketch: selection.marks, el, whole: !el,
        x: b[0] + b[2] - scrollX, y: b[1] - scrollY });
      ctx.hideHl(); render();
    },
  });
  function sketchTarget() {
    const box = bboxOf(selection.marks.items.map(shape));
    if (!box || page !== ctx.page) return null;
    const x = box[0] - scrollX, y = box[1] - scrollY;
    let el = hitAt(x + box[2] / 2, y + box[3] / 2);
    while (el && el !== document.body) {
      const r = el.getBoundingClientRect();
      if (r.left <= x + 8 && r.top <= y + 8 && r.right >= x + box[2] - 8 && r.bottom >= y + box[3] - 8) return el;
      el = el.parentElement;
    }
    return null;
  }
  let selectedMark: number | undefined, redraw: number | undefined;
  function clearMarkFocus() { selectedMark = redraw = undefined; }
  function putMark(mark: Mark) {
    const previous = redraw === undefined ? undefined : selection.marks.items[redraw];
    if (previous && !Array.isArray(previous) && !Array.isArray(mark) && previous.c) mark.c = previous.c;
    selection.marks = addMark(selection.marks, mark, redraw);
    if (redraw !== undefined && !quick) selection.tool = 'Select';
    clearMarkFocus();
  }
  function markAt([x, y]: Point) {
    const groups = outlines.querySelectorAll('svg g');
    for (let i = groups.length - 1; i >= 0; i--) {
      const ink = groups[i]?.firstElementChild;
      if (ink instanceof SVGGeometryElement && ink.isPointInStroke(new DOMPoint(x, y))) return i;
      if (!(ink instanceof SVGTextElement)) continue;
      const r = ink.getBBox();
      if (x >= r.x && x <= r.right && y >= r.y && y <= r.bottom) return i;
    }
    return -1;
  }
  let suspended: Selection | undefined;
  let bounds: DOMRect[] = [];
  let drag: { start: Point; end: Point; tool: Tool | 'Move' | 'Resize'; hit: HTMLElement | null; points: Point[]; additive: boolean } | undefined;
  let dragNote: Note | undefined;
  let boxes: ReturnType<typeof marqueeBoxes> | undefined;
  let emptyBox: Rect | undefined;
  function showAt(el: HTMLElement, x: number, y: number) {
    el.hidden = false;
    el.style.left = `${clamp(x + 12, 4, innerWidth - el.offsetWidth - 4)}px`;
    el.style.top = `${clamp(y + 12, 4, innerHeight - el.offsetHeight - 4)}px`;
  }
  region.onclick = () => {
    if (!emptyBox || saving) return;
    putMark(emptyBox);
    emptyBox = undefined;
    surface.focus(); render();
  };
  let dragBaseline: GeometryChange[] = [];
  let textInput: HTMLInputElement | undefined;
  const supportsOpen = CSS.supports('selector(input:open)');
  let colour: ColourAdjustment | undefined;
  let colourSave: Promise<boolean> | undefined;
  let colourFrame = 0;
  let colourSample: CanvasRenderingContext2D | null | undefined;
  let nudge: { note: Note; movement: GeometryChange[]; dx: number; dy: number; held: Set<string> } | undefined;
  const nudgeQueue: { note: Note; screenshot: Promise<string | undefined> }[] = [];
  let flushing: Promise<boolean> | undefined;
  let pageUrl = currentPageUrl().href;
  const { draftStore } = ctx;
  const selectionPageUrl = () => {
    const url = currentPageUrl();
    return pageKey(url, ctx.config.pageKey) === page ? url.href : pageUrl;
  };
  const persist = () => !!quick || draftStore.saveSelection(page, { ...selection, suspended, url: selectionPageUrl() });
  const { bindings } = preview;
  const nodes = () => selection.targets.map((target, index) => {
    const el = bindings.resolve(bindings.reference(target, selection.id ?? 'selection', index));
    return el instanceof HTMLElement ? el : null;
  });
  const hitAt = (x: number, y: number) => document.elementsFromPoint(x, y).find((n): n is HTMLElement =>
    n instanceof HTMLElement && n !== ctx.host && n !== document.body && n !== document.documentElement) ?? null;
  const count = () => selection.targets.length + selection.marks.items.length;
  const annotating = () => !!(quick || hasInstruction(selection) ||
    selection.marks.undo.length || selection.marks.redo.length || !['Select', 'Marquee', 'Reorder'].includes(selection.tool ?? 'Select'));

  function partNames() {
    const names = [
      ...selection.targets.map(t => t.name || t.text || t.tag || 'Element'),
      ...selection.marks.items.map(markName),
    ];
    const seen = new Map<string, number>();
    return names.map(name => {
      if (names.indexOf(name) === names.lastIndexOf(name)) return name;
      const number = (seen.get(name) ?? 0) + 1;
      seen.set(name, number);
      return `${name} ${number}`;
    });
  }

  function swatch(values: string[]): PickerState {
    const value = values[0];
    if (values.some(other => other !== value)) return { kind: 'mixed', status: 'Mixed' };
    const rgb = value.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/);
    let rgba = rgb ? [...rgb.slice(1, 4).map(Number), Number(rgb[4] ?? 1)] : undefined;
    if (!rgba) {
      if (colourSample === undefined) {
        const canvas = h('canvas', { width: 1, height: 1 });
        colourSample = canvas.getContext('2d', { willReadFrequently: true });
      }
      if (!colourSample) return { kind: 'actual', status: 'Current colour', value };
      colourSample.clearRect(0, 0, 1, 1);
      colourSample.fillStyle = value;
      colourSample.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = colourSample.getImageData(0, 0, 1, 1).data;
      rgba = [r, g, b, a / 255];
    }
    const alpha = rgba[3];
    if (alpha === 0) return { kind: 'transparent', status: 'Transparent' };
    const hex = '#' + rgba.slice(0, 3).map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('');
    return alpha < 1 ? { kind: 'actual', hex, status: `${Math.round(alpha * 100)}% opacity`, value } : { kind: 'actual', hex };
  }

  function suggestedColours() {
    const colours = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    for (let i = 0; i < 40 && colours.size < 6; i++) {
      const el = walker.currentNode as Element;
      if (el !== ctx.host) {
        const style = getComputedStyle(el);
        for (const value of [style.color, style.backgroundColor]) {
          const sample = swatch([value]);
          if (sample.kind === 'actual' && sample.hex && !sample.status) colours.add(sample.hex);
        }
      }
      if (!walker.nextNode()) break;
    }
    return [...new Set([...draftStore.recentColours, ...colours])];
  }

  function draw(temporary?: Rect | Drawing, candidates: HTMLElement[] = []) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(innerWidth)); svg.setAttribute('height', String(innerHeight));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('viewBox', `${scrollX} ${scrollY} ${innerWidth} ${innerHeight}`);
    const { regions: rects, drawings: shapes } = splitMarks(selection.marks);
    const extra: Mark[] = [];
    const els = nodes();
    for (const el of els) if (el) {
      const r = el.getBoundingClientRect();
      if (picker.value === 'Reorder') {
        const list = scrollContainer(el.parentElement);
        if (list && list !== document.scrollingElement && !overlaps(list.getBoundingClientRect(), r)) continue;
      }
      if (r.width || r.height) {
        const rect: Rect = [r.x + scrollX, r.y + scrollY, r.width, r.height];
        rects.push(rect); extra.push(rect);
      }
    }
    const drawings = bboxOf(shapes);
    bounds = (drawings ? [...rects, drawings] : rects).map(([x, y, w, h]) =>
      new DOMRect(x - scrollX, y - scrollY, Math.max(4, w), Math.max(4, h)));
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      extra.push([r.x + scrollX, r.y + scrollY, r.width, r.height]);
    }
    region.hidden = !emptyBox;
    if (emptyBox) {
      extra.push(emptyBox);
      showAt(region, emptyBox[0] + emptyBox[2] - scrollX, emptyBox[1] + emptyBox[3] - scrollY);
    }
    if (temporary) extra.push(temporary);
    svg.innerHTML = selection.marks.items.map((mark, i) =>
      `<g${i === redraw ? ' opacity=".3"' : i === selectedMark ? ' class="selected-mark"' : ''}>${shapeSvg(shape(mark))}</g>`).join('') +
      extra.map(mark => shapeSvg(shape(mark))).join('');
    outlines.querySelector('svg')?.remove();
    outlines.prepend(svg);
    const view = viewport(), first = els[0]?.getBoundingClientRect();
    handle.hidden = annotating() || picker.value === 'Reorder' || !first || !overlaps(view, first) || !!textInput;
    moveBadge.hidden = handle.hidden || picker.value !== 'Select' || !!drag;
    if (!moveBadge.hidden && first) {
      moveBadge.style.left = `${clamp(first.left + first.width / 2, 12, innerWidth - 12)}px`;
      moveBadge.style.top = `${first.top}px`;
    }
    if (!handle.hidden && first) {
      const half = handle.offsetWidth / 2;
      handle.style.left = `${clamp(first.right - half, view.left, view.right - 2 * half)}px`;
      handle.style.top = `${clamp(first.bottom - half, view.top, view.bottom - 2 * half)}px`;
      const scope = els.length > 1 ? ` all ${els.length} items` : '';
      handle.setAttribute('aria-label', `Resize${scope} with arrow keys. Shift for 10 pixels.`);
      if (drag?.tool === 'Resize' || ctx.shadow.activeElement === handle) {
        feedback.textContent = `${Math.round(first.width)} × ${Math.round(first.height)} px${scope && ` · Resize${scope}`}`;
        showAt(feedback, first.right, first.bottom);
      }
    }
  }
  handle.onpointerdown = e => begin(e, 'Resize');
  moveBadge.onpointerdown = e => begin(e, 'Move');
  handle.onfocus = () => draw();
  handle.onclick = () => { if (ctx.shadow.activeElement === handle) ctx.toast('Arrows to resize · Shift for 10 px'); };
  handle.onblur = () => { feedback.hidden = true; finishNudge(); };
  handle.onkeydown = e => {
    const delta = arrows[e.key];
    if (!delta || annotating()) return;
    e.preventDefault(); stepNudge(e, delta, true);
  };
  function place(openingPicker = false) {
    const view = viewport(), edge = 6, gap = 10;
    const bar = ctx.el.bar.getBoundingClientRect(), panel = ctx.el.panel.getBoundingClientRect();
    menu.style.maxWidth = `${view.width - 2 * edge}px`;
    menu.style.maxHeight = `${view.height - 2 * edge}px`;
    const { width: w, height: h, left: menuLeft, top: menuTop } = menu.getBoundingClientRect();
    const keepOnScreen = ([x, y]: Point): Point => [
      clamp(x, view.left + edge, view.right - w - edge),
      clamp(y, view.top + edge, view.bottom - h - edge),
    ];
    const adjacent = (r: DOMRect, x = r.left): Point[] => [
      [x, r.top - h - gap], [x, r.bottom + gap],
      [r.right + gap, r.top], [r.left - w - gap, r.top],
    ];
    const obstacles = [bar, panel, palette.bar.getBoundingClientRect(), handle.getBoundingClientRect()].filter(r => r.width && r.height);
    const clear = ([x, y]: Point, avoid: DOMRect[]) => {
      const rect = new DOMRect(x, y, w, h);
      return avoid.every(r => !overlaps(rect, r));
    };
    const visible = bounds.filter(r => overlaps(view, r));
    let context: Point | undefined;
    if (visible.length) {
      const left = Math.max(view.left, Math.min(...visible.map(r => r.left)));
      const top = Math.max(view.top, Math.min(...visible.map(r => r.top)));
      const selected = new DOMRect(left, top,
        Math.min(view.right, Math.max(...visible.map(r => r.right))) - left,
        Math.min(view.bottom, Math.max(...visible.map(r => r.bottom))) - top);
      const x = selected.left + Math.max(0, (selected.width - w) / 2);
      const [above, below, right, leftSide] = adjacent(selected, x);
      const avoid = [...obstacles, selected];
      const resize = handle.getBoundingClientRect();
      right[0] = Math.max(right[0], resize.right + edge);
      below[1] = Math.max(below[1], resize.bottom + edge);
      const slots = selected.width > w ? [above, right, leftSide, below] : [above, below, right, leftSide];
      const inputs = [...controls.querySelectorAll('input')];
      const anchors = inputs.map(input => popupBounds(input.getBoundingClientRect()));
      if (anchors.length) {
        // Keep the instruction close until activation. The click runs before
        // Chrome measures the input for the native popup.
        const reserve = openingPicker || inputs.some(pickerOpen);
        const start = reserve ? Math.min(0, ...anchors.map(r => r.left - menuLeft)) : 0;
        const reach = Math.max(w, ...anchors.map(r => r.right - menuLeft));
        const rise = reserve ? Math.min(0, ...anchors.map(r => r.top - menuTop)) : 0;
        const drop = Math.max(h, ...anchors.map(r => r.bottom - menuTop));
        const side = Math.max(right[0], selected.right + gap - start);
        const aligned = Math.min(x, view.right - reach - edge);
        const preferred: Point[] = [
          [side, above[1]], [side, right[1]], [selected.left - reach - gap, leftSide[1]],
          [aligned, Math.max(below[1], selected.bottom + gap - rise)], [aligned, selected.top - drop - gap],
        ];
        context = preferred.map(keepOnScreen).find(([x, y]) => clear([x, y], avoid) &&
          x + reach <= view.right && (x + start >= selected.right || x + reach <= selected.left ||
            y + drop <= selected.top || y + rise >= selected.bottom));
        context ??= [below, above].map(keepOnScreen).find(pos => clear(pos, avoid));
      }
      context ??= slots.map(keepOnScreen).find(pos => clear(pos, avoid));
    }
    const manual = !textInput && selection.menuPosition && keepOnScreen(selection.menuPosition);
    const dock = [...adjacent(bar), [panel.left - w - gap, bar.top - h - gap],
      [view.left + edge, bar.top - h - gap], [view.left + edge, view.top + edge]] as Point[];
    const [x, y] = (manual && clear(manual, obstacles) ? manual : undefined)
      ?? context ?? dock.map(keepOnScreen).find(pos => clear(pos, [...obstacles, ...visible]))
      ?? dock.map(keepOnScreen).find(pos => clear(pos, obstacles)) ?? keepOnScreen(dock[0]);
    menu.style.left = `${x}px`; menu.style.top = `${y}px`;
  }
  if (grip) grip.onpointerdown = e => {
    if (e.button !== 0) return;
    const r = menu.getBoundingClientRect(), sx = e.clientX, sy = e.clientY;
    grip.setPointerCapture(e.pointerId);
    grip.onpointermove = move => {
      selection.menuPosition = [r.left + move.clientX - sx, r.top + move.clientY - sy];
      place();
    };
    grip.onlostpointercapture = () => { grip.onpointermove = null; persist(); };
    e.preventDefault(); // Keep the same focused control while moving the menu.
  };
  const editorView = deferredView(() => {
    if (colour || textInput) return true;
    if (![...controls.querySelectorAll('input')].some(pickerOpen)) return false;
    watchColour();
    return true;
  });
  function render() {
    editorView.invalidate();
    refreshEditor();
  }
  function refreshEditor() {
    if (!active) return;
    if (!editorView.renderWhenReady(ctx.version, paintEditor)) place();
  }
  function paintEditor() {
    menu.hidden = !!quick && selectedMark === undefined;
    surface.hidden = !!ctx.draft?.sketch;
    outlines.classList.toggle('rl-sketch', !!quick);
    drawButton.hidden = annotating();
    if (surface.hidden || !annotating()) palette.close();
    else palette.render(selection.tool ?? 'Select', selection.marks, !!quick);
    watchLayout(selection.targets.length > 0);
    const selected = nodes().filter(el => el !== null);
    const canEdit = selected.length && !annotating();
    if (canEdit && !picker.querySelector('[value=Reorder]')) picker.append(option('Reorder'));
    if (!canEdit) {
      picker.querySelector('[value=Reorder]')?.remove();
      if (selection.tool === 'Reorder') selection.tool = 'Select';
    }
    picker.value = selection.tool ?? 'Select';
    parts.replaceChildren(h('option', {}, `${count()} selected`));
    for (const name of partNames())
      parts.append(h('option', {}, `Remove: ${name}`));
    parts.hidden = count() === 0;
    const showInstruction = !quick && (count() > 0 || !!(selection.id || selection.body.trim()));
    instruction.placeholder = captionOptional() ? 'Caption (optional)' : 'Instruction…';
    toolRow.hidden = controls.hidden = !!quick;
    noteRow.hidden = !showInstruction;
    if (instruction.value !== selection.body) instruction.value = selection.body;
    saveButton.textContent = selection.id ? 'Update note' : 'Save';
    syncSaveButton();
    controls.replaceChildren();
    actions.replaceChildren();
    if (canEdit && picker.value === 'Reorder') {
      const group = siblingGroup(nodes());
      if (!group) actions.append('Select items in the same group to reorder.');
      else for (const later of [false, true]) {
        const move = btn(later ? 'Move later' : 'Move earlier', () => stepOrder(later));
        move.disabled = saving || !group.step(later);
        actions.append(move);
      }
    } else if (canEdit) {
      const parent = selected[0].parentElement;
      if (selected.length === 1 && parent && parent !== document.body) {
        actions.append(btn('Select parent', () => {
          selection.targets = [bindings.pick(parent)];
          surface.focus(); render();
        }));
      }
      if (selected.length > 1) actions.append(btn(`Replace text on ${selected.length} items`, () => startText(false)),
        h('small', {}, `Resize affects all ${selected.length}`));
      if (picker.value === 'Select') actions.append(h('small', {}, 'Drag to move · Arrows to nudge'));
      const suggestions = suggestedColours();
      for (const [name, property] of [['Text colour', 'color'], ['Background', 'background-color']] as const) {
        const state = swatch(selected.map(el => currentValue(el, property)));
        const { status } = state;
        const { hex, value } = state.kind === 'actual' ? state : {};
        const input = h('input', { type: 'color', 'aria-label': name, 'aria-description': status });
        input.disabled = saving;
        input.defaultValue = hex ?? '#808080';
        input.oninput = () => updateColour(input, name, property, false);
        input.onchange = () => updateColour(input, name, property, true);
        input.onblur = () => {
          if (colour?.input === input) watchColour();
          else refreshEditor();
        };
        const chip = status ? h('span', { class: 'edit-colour-chip' }, input,
          h('span', { style: value ? `background-color:${value}` : undefined })) : input;
        const group = h('div', { class: 'edit-colour' },
          h('label', {}, chip, h('span', {}, name, status && h('small', {}, status))));
        for (const choice of suggestions.filter(c => status || c !== hex).slice(0, 3)) {
          const title = `Apply ${choice} to ${property === 'color' ? 'text' : 'background'}`;
          const button = h('button', { class: 'quick-colour', title, disabled: saving,
            onclick: () => void edit(name, changes(property, () => choice)) });
          button.style.backgroundColor = choice;
          group.append(button);
        }
        controls.append(group);
      }
    }
    const step = selection.marks.undo.at(-1);
    const property = annotating() ? undefined : edits.undoProperty();
    const action = step ? `${markName(step.mark).toLowerCase()}${step.replace ? ' redraw' : step.remove ? '' : ' removal'}` : property && editNames[property];
    const index = selectedMark;
    if (index !== undefined) {
      const name = markName(selection.marks.items[index]);
      actions.append(name, btn('Redraw', () => {
        redraw = index; selectedMark = undefined;
        selection.tool = name; surface.focus(); render();
      }), btn('Remove', () => {
        selection.marks = removeMark(selection.marks, index);
        clearMarkFocus(); surface.focus(); render();
      }));
    } else if (redraw !== undefined) actions.append(`Redraw ${picker.value} on the page`);
    if (action) {
      undoButton.textContent = `Undo ${action}`;
      actions.append(undoButton);
    }
    if (showInstruction || selection.marks.undo.length || selection.marks.redo.length) {
      clearButton.textContent = selection.id ? 'Cancel' : 'Clear';
      (showInstruction ? noteRow : controls).append(clearButton);
    }
    fitInstruction();
    draw(); place(); persist();
  }
  function reset() {
    clearMarkFocus();
    emptyBox = undefined;
    selection = suspended ?? empty(); suspended = undefined;
    textInput?.remove(); textInput = undefined;
    if (active) render(); else persist();
  }
  parts.onchange = () => {
    if (saving) { parts.selectedIndex = 0; return; }
    const i = parts.selectedIndex - 1, nt = selection.targets.length;
    if (i < 0) return;
    clearMarkFocus();
    if (i < nt) selection.targets.splice(i, 1);
    else selection.marks = removeMark(selection.marks, i - nt);
    render(); surface.focus();
  };
  function captionOptional() { return selection.marks.items.length > 0; }
  function canSave() {
    return captionOptional() || !selection.sketch && count() > 0 && !!instruction.value.trim();
  }
  function syncSaveButton() {
    saveButton.disabled = saving || !canSave();
    clearButton.disabled = saving;
    undoButton.disabled = saving;
    parts.disabled = saving;
  }
  function fitInstruction() {
    if (noteRow.hidden) return;
    instruction.style.height = 'auto';
    instruction.style.height = `${instruction.scrollHeight + 2}px`;
  }
  instruction.oninput = () => {
    const wasAnnotating = annotating();
    selection.body = instruction.value;
    if (wasAnnotating !== annotating()) render();
    else { fitInstruction(); place(); }
    syncSaveButton();
    persist();
  };
  instruction.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); if (!e.repeat) surface.focus(); }
    if (ctx.shield.isEnter(e) && !e.shiftKey) { e.preventDefault(); void saveAnnotation(); }
  };
  ctx.life.on(window, 'keydown', event => {
    const e = event as KeyboardEvent;
    if (active && e.key === 'Escape' && e.repeat && ctx.shadow.activeElement === surface) {
      e.preventDefault(); e.stopImmediatePropagation();
    }
  }, true);
  function chooseTool() {
    clearMarkFocus(); palette.fold(); emptyBox = undefined; selection.tool = picker.value; surface.focus(); render();
  }
  picker.onchange = chooseTool;

  function note(type: Note['type'], body: string): Note {
    return { type, id: crypto.randomUUID().replaceAll('-', '').slice(0, 20), page, url: selectionPageUrl(),
      at: '', title: document.title, body, reply: '', done: false,
      viewport: [innerWidth, innerHeight, devicePixelRatio], scroll: [scrollX, scrollY], errors: ctx.errors().slice(-5),
      target: selection.targets[0], targets: [...selection.targets] };
  }
  function disableColours(disabled: boolean) {
    for (const input of controls.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input,button')) input.disabled = disabled;
  }
  function startSave() {
    saving = true; ctx.busy = true; layer.setAttribute('aria-busy', 'true');
    syncSaveButton();
    disableColours(true);
  }
  function endSave() {
    saving = false; ctx.busy = false; layer.removeAttribute('aria-busy');
    if (active) render();
    void flushNudges();
  }
  async function save(n: Note, queuedScreenshot?: Promise<string | undefined>) {
    if (saving) return false;
    startSave();
    try {
      if (n.changes && !queuedScreenshot) preview.pending(n);
      const screenshot = queuedScreenshot ?? preview.captureAt({ kind: 'current',
        sketch: n.type === 'comment' ? outlines.querySelector('svg') : undefined }).then(result => result.data);
      if (n.type === 'edit') {
        await edits.commit(n, screenshot);
        const change = n.changes?.[0];
        if (change?.property === 'color' || change?.property === 'background-color') draftStore.rememberColour(change.after);
      } else await ctx.transport.create({ note: { ...n, type: n.type }, screenshot: await screenshot });
      await ctx.poll(true);
      return true;
    } catch (e) { await ctx.poll(true); ctx.toast((e as Error).message, true); return false; }
    finally { if (!queuedScreenshot) preview.pending(); endSave(); }
  }
  async function saveAnnotation() {
    if (colour || saving) return;
    if (ctx.checkPage()) { ctx.renderAll(); return; }
    if (!captionOptional() && !instruction.value.trim()) { ctx.toast(ctx.t('writeFirst'), true); return; }
    if (!canSave()) return;
    const draft = selection;
    const draftPage = page;
    if (draft.id && !ctx.pageNotes().some(n => n.id === draft.id)) {
      ctx.toast('Cancel this selection and reopen the note on its own page.', true);
      return;
    }
    instruction.readOnly = true;
    const n = { ...note('comment', instruction.value.trim()), ...splitMarks(selection.marks) };
    const { body, targets = [], regions, drawings, viewport, scroll } = n;
    let ok = false;
    const id = draft.id;
    if (draft.id) {
      startSave();
      try {
        const { data: screenshotData } = await preview.captureAt({ kind: 'current', sketch: outlines.querySelector('svg') });
        const sketchData = draft.sketch ? sketchFile(draft.marks.items.map(shape), document.title) : undefined;
        if (draft.sketch && !targets.length) {
          const el = sketchTarget();
          if (el) targets.push(bindings.pick(el));
        }
        ok = await ctx.notes.revise(draft, { body, targets, regions, drawings, viewport, scroll, screenshotData, sketchData, done: false });
      } catch (e) { ctx.toast((e as Error).message, true); }
      finally { endSave(); }
    } else ok = await save(n);
    instruction.readOnly = false;
    if (!ok) return;
    if (draftPage === page && selection.id === id) {
      reset();
      if (active) surface.focus();
    } else if (draftPage !== page) draftStore.clearSelection(draftPage);
  }
  function changes(property: EditProperty, value: (el: HTMLElement, before: string) => string): Change[] {
    return nodes().flatMap((el, target) => {
      if (!el) return [];
      const before = currentValue(el, property), after = value(el, before);
      return before === after ? [] : [{ target, property, before, after }];
    });
  }
  const pickerOpen = (input: HTMLInputElement) => supportsOpen && input.matches(':open');
  // The shield doesn't redispatch native field clicks inside the shadow root.
  ctx.life.on(window, 'click', event => {
    const target = event.composedPath()[0];
    if (target instanceof HTMLInputElement && controls.contains(target)) place(true);
  }, true);
  function colourChanges(adjustment: ColourAdjustment, acceptInitial = false) {
    const { input, native, cancelled } = adjustment;
    // Escape can reset the native picker to its starting swatch while it is
    // still open. That swatch can be a stand-in for mixed or transparent values.
    return cancelled || native && !acceptInitial && input.value === input.defaultValue
      ? [] : adjustment.changes(input.value);
  }
  function clearColour() {
    sample.hidden = true;
    if (!colour) return;
    colour = undefined;
    cancelAnimationFrame(colourFrame); colourFrame = 0;
    preview.pending();
  }
  function finishColour(accept: boolean, acceptInitial = false) {
    sample.hidden = true;
    if (!colour) return colourSave;
    const adjustment = colour;
    const differences = accept ? colourChanges(adjustment, acceptInitial) : [];
    colour = undefined;
    adjustment.input.blur();
    cancelAnimationFrame(colourFrame); colourFrame = 0;
    if (differences.length) {
      colourSave = commitEdit({ ...adjustment.note, changes: differences })
        .finally(() => { colourSave = undefined; });
    } else {
      preview.pending();
      render();
    }
    return colourSave;
  }
  function flushColour() {
    return finishColour(!colour?.native || colour.pointerAccepted || pickerOpen(colour.input));
  }
  function watchColour() {
    if (colourFrame) return;
    // The browser may dispatch its final change as part of closing the picker.
    colourFrame = requestAnimationFrame(() => {
      colourFrame = 0;
      if (!colour) { refreshEditor(); return; }
      if (pickerOpen(colour.input)) { watchColour(); return; }
      sample.hidden = true;
      if (!colour.native || colour.pointerAccepted || colour.cancelled) {
        void finishColour(true);
        return;
      }
      // A close alone has no intent: Chromium can close on Escape keydown,
      // then give the page its keyup after this frame has already run.
      colour.closed = true;
      preview.pending();
    });
  }
  function updateColour(input: HTMLInputElement, name: string, property: 'color' | 'background-color', changed: boolean) {
    if (!active || saving || !input.isConnected || colour && colour.input !== input) return;
    const open = pickerOpen(input);
    colour ??= {
      input, note: note('edit', name),
      changes: colourAdjustment(changes(property, () => '')),
      native: open, pointerAccepted: false, closed: false, cancelled: false,
    };
    colour.native ||= open;
    if (open && input.value !== input.defaultValue) colour.cancelled = false;
    preview.pending({ ...colour.note, changes: colourChanges(colour) });
    if (open) {
      const anchor = input.getBoundingClientRect(), popup = popupBounds(anchor);
      const obscured = nodes().find(el => el && overlaps(popup, el.getBoundingClientRect()));
      sample.hidden = !obscured;
      if (obscured) {
        const style = getComputedStyle(obscured), view = viewport();
        sample.textContent = obscured.textContent?.trim() || editLabel(obscured);
        sample.style.color = style.color;
        sample.style.backgroundColor = style.backgroundColor;
        sample.style.left = `${anchor.left < view.left + view.width / 2 ? view.right - sample.offsetWidth - 8 : view.left + 8}px`;
        sample.style.top = `${anchor.top < view.top + view.height / 2 ? view.bottom - sample.offsetHeight - 8 : view.top + 8}px`;
      }
    }
    if (changed || open) watchColour();
  }
  ctx.life.on(window, 'pointerdown', e => {
    if (!colour?.native) return;
    if (colour.closed) void finishColour(false);
    else if (!e.composedPath().includes(colour.input)) {
      colour.pointerAccepted = true;
      watchColour();
    }
  }, true);
  ctx.life.on(window, 'keydown', event => {
    const e = event as KeyboardEvent;
    if (!colour) return;
    if (e.key !== 'Escape') {
      if (colour.closed) void finishColour(false);
      return;
    }
    colour.cancelled = true;
    preview.pending();
    if (!pickerOpen(colour.input)) void finishColour(false);
    e.stopImmediatePropagation();
  }, true);
  ctx.life.on(window, 'keyup', event => {
    const e = event as KeyboardEvent;
    if (!colour || pickerOpen(colour.input)) return;
    if (e.key === 'Escape') void finishColour(false);
    else if (ctx.shield.isEnter(e) && colour.native) void finishColour(true, true);
    else return;
    e.stopImmediatePropagation();
  }, true);
  ctx.life.add(clearColour);
  function edit(body: string, differences: Change[]) {
    differences = differences.filter(c => !equivalent(c.property, c.before, c.after));
    if (!differences.length || colour || saving) return;
    return commitEdit({ ...note('edit', body), changes: differences });
  }
  async function commitEdit(n: Note) {
    const saved = await save(n);
    if (active) surface.focus();
    return saved;
  }
  function moveBaseline(previous?: Note): GeometryChange[] {
    return nodes().flatMap((el, target) => {
      if (!el) return [];
      // Capture may still show an earlier position. Use the latest queued gesture as the baseline.
      const last = previous?.page === ctx.page ? previous.changes?.find(c =>
        c.property === 'translate' && previous.targets?.[c.target] === selection.targets[target]) : undefined;
      const before = last?.after.replace(/ 0px$/, '') ?? currentValue(el, 'translate');
      const after = movementFrom(el, before);
      return after ? [{ change: { target, property: 'translate', before, after: before }, after }] : [];
    });
  }
  function resizeBaseline(previous?: Note): GeometryChange[] {
    return nodes().flatMap((el, target) => {
      if (!el) return [];
      return resizeFrom(el, axis => previous?.changes?.find(c =>
        c.property === axis && previous.targets?.[c.target] === selection.targets[target])?.after)
        .map(({ property, before, after }) => ({ change: { target, property, before, after: before }, after }));
    });
  }
  function geometryChanges(baseline: GeometryChange[], dx: number, dy: number) {
    return baseline.map(({ change, after }) => ({ ...change, after: after(dx, dy) }));
  }
  function showNudges() {
    const notes = nudgeQueue.map(entry => entry.note);
    if (nudge) notes.push(nudge.note);
    preview.queue(notes);
    if (active) { draw(); place(); }
  }
  function stepNudge(e: KeyboardEvent, [x, y]: Point, resize = false) {
    if (colour || drag || textInput || (saving && !nudgeQueue.length)) return;
    if (!nudge) {
      const movement = (resize ? resizeBaseline : moveBaseline)(nudgeQueue.at(-1)?.note);
      if (!movement.length) return;
      nudge = { note: note('edit', resize ? 'Resize' : 'Move'), movement, dx: 0, dy: 0, held: new Set() };
    }
    const step = e.shiftKey ? 10 : 1;
    nudge.held.add(e.key);
    nudge.dx += x * step; nudge.dy += y * step;
    const { dx, dy, movement } = nudge;
    nudge.note.changes = dx || dy ? geometryChanges(movement, dx, dy)
      .filter(c => !equivalent(c.property, c.before, c.after)) : [];
    showNudges();
  }
  function finishNudge() {
    if (!nudge) return flushing;
    if (nudge.note.changes?.length) {
      const n = nudge.note;
      const prefix = [...nudgeQueue.map(entry => entry.note), n];
      const capture = async () => n.page === ctx.page && !ctx.life.ended
        ? (await preview.captureAt({ kind: 'queue', notes: prefix })).data : undefined;
      const prior = nudgeQueue.at(-1);
      const screenshot = (prior ? prior.screenshot.then(capture) : Promise.resolve(capture())).catch(() => undefined);
      nudgeQueue.push({ note: n, screenshot });
    }
    nudge = undefined;
    showNudges();
    return flushNudges();
  }
  function flushNudges() {
    if (saving || flushing || !nudgeQueue.length) return flushing;
    flushing = drainNudges().finally(() => { flushing = undefined; });
    return flushing;
  }
  async function drainNudges() {
    let saved = true;
    while (nudgeQueue.length && !ctx.life.ended) {
      const { note, screenshot } = nudgeQueue[0];
      if (!await save(note, screenshot)) saved = false;
      nudgeQueue.shift();
      showNudges();
    }
    return saved;
  }
  // The shield stops the app from seeing keyup; observe it at the same boundary.
  ctx.life.on(window, 'keyup', event => {
    if (nudge?.held.delete((event as KeyboardEvent).key) && !nudge.held.size) finishNudge();
  }, true);
  ctx.life.on(window, 'blur', finishNudge);
  surface.onblur = finishNudge;
  async function history(forward: boolean) {
    if (colour || saving || drag) return;
    if (annotating()) {
      clearMarkFocus();
      selection.marks = stepMarks(selection.marks, forward ? 'redo' : 'undo');
      render();
      return;
    }
    startSave();
    try { await edits.travel(forward); }
    catch (e) { ctx.toast((e as Error).message, true); }
    finally { await ctx.poll(true); endSave(); }
  }
  function startText(label: boolean) {
    const first = nodes()[0];
    if (!label && !first) return;
    textInput?.remove();
    const field = h('input', { class: label ? 'rl-sketch-input' : 'edit-text', 'aria-label': label ? 'Drawing label' : 'Replacement text' });
    textInput = field;
    const [x, y] = selection.anchor;
    if (label) Object.assign(field.style, { left: `${clamp(x - scrollX, 4, innerWidth - 164)}px`, top: `${y - scrollY}px`,
      width: `${Math.min(innerWidth - 12, 160)}px` });
    field.value = label ? '' : currentValue(first!, 'text');
    const original = changes('text', () => '\u0000');
    const make = () => original.map(c => ({ ...c, after: field.value }));
    const n = note('edit', 'Replace text');
    if (!label) field.oninput = () => {
      preview.pending({ ...n, changes: make() });
      draw(); place();
    };
    function finish(keep: boolean) {
      if (textInput !== field) return;
      textInput = undefined; field.remove(); preview.pending();
      if (keep && label && field.value.trim()) putMark({ t: 'text', x, y, s: field.value.trim(), ...palette.ink() });
      const changes = make().filter(c => !equivalent(c.property, c.before, c.after));
      if (keep && !label && changes.length) void commitEdit({ ...n, changes });
      surface.focus(); render(); syncEditor();
    }
    field.onkeydown = e => {
      const enter = ctx.shield.isEnter(e);
      if (enter || e.key === 'Escape') { e.preventDefault(); finish(enter); }
    };
    field.onblur = () => finish(true);
    if (label) layer.append(field);
    else { menu.prepend(field); draw(); place(); }
    field.focus(); field.select();
  }
  function begin(e: PointerEvent, tool: Tool | 'Resize' | 'Move') {
    finishNudge();
    if (colour || saving || drag || e.button !== 0) return;
    palette.fold();
    e.preventDefault(); surface.focus();
    const hit = tool === 'Move' ? nodes()[0] : hitAt(e.clientX, e.clientY);
    const additive = tool !== 'Move' && (e.shiftKey || e.ctrlKey || e.metaKey);
    ctx.hideHl(); emptyBox = undefined;
    if (tool === 'Select' && !annotating() && !additive && !count() && hit?.matches('section,article,[role=region]')) {
      selection.targets = [bindings.pick(hit, e.clientX, e.clientY)];
    }
    drag = { start: point(e), end: point(e), hit, additive, points: [point(e)],
      tool: !annotating() && tool === 'Select' && hit && nodes().some(el => el?.contains(hit)) && !additive ? 'Move' : tool };
    if (drag.tool === 'Resize' || drag.tool === 'Move') {
      dragNote = note('edit', drag.tool);
      dragBaseline = drag.tool === 'Move' ? moveBaseline() : resizeBaseline();
    }
    surface.setPointerCapture(e.pointerId);
  }
  surface.onpointerdown = e => begin(e, picker.value as Tool);
  function applyOrder(order?: Element[]) {
    if (order) void edit('Reorder', changes('siblingIndex', el => String(order.indexOf(el))));
  }
  function stepOrder(later: boolean) {
    if (saving || drag) return;
    applyOrder(siblingGroup(nodes())?.step(later));
  }
  function draggingGroup() {
    const hit = drag?.hit;
    if (!hit) return;
    const group = siblingGroup(nodes());
    if (group?.moving.some(el => el.contains(hit))) return group;
  }
  let scrollFrame = 0;
  function previewOrder(x: number, y: number) {
    cancelAnimationFrame(scrollFrame);
    const group = draggingGroup();
    const dest = group?.drop(x, y, hitAt(x, y));
    insertion.hidden = feedback.hidden = !dest;
    if (dest) {
      const { left, top, width, height } = dest.line;
      Object.assign(insertion.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      feedback.textContent = dest.label;
      showAt(feedback, x, y);
    }
    if (!group || !drag) return;
    for (const horizontal of [false, true]) {
      const scroll = scrollContainer(drag.hit, horizontal);
      if (!scroll) continue;
      const box = scroll === document.scrollingElement ? viewport() : scroll.getBoundingClientRect();
      const [at, low, high] = horizontal ? [x, box.left, box.right] : [y, box.top, box.bottom];
      const delta = at < low + 18 ? -6 : at > high - 18 ? 6 : 0;
      const axis = horizontal ? 'scrollLeft' : 'scrollTop';
      const max = horizontal ? scroll.scrollWidth - scroll.clientWidth : scroll.scrollHeight - scroll.clientHeight;
      if (!delta || (delta < 0 ? scroll[axis] <= 0 : scroll[axis] >= max)) continue;
      scrollFrame = requestAnimationFrame(() => {
        const before = scroll[axis];
        scroll[axis] += delta;
        if (scroll[axis] !== before) previewOrder(x, y);
      });
      break;
    }
  }
  ctx.life.add(() => cancelAnimationFrame(scrollFrame));
  surface.onwheel = e => {
    if (e.ctrlKey || annotating()) return;
    const scroller = scrollContainer(hitAt(e.clientX, e.clientY), Math.abs(e.deltaX) > Math.abs(e.deltaY));
    if (!scroller || scroller === document.scrollingElement) return;
    e.preventDefault();
    const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scroller.clientHeight : 1;
    scroller.scrollBy(e.deltaX * unit, e.deltaY * unit);
    if (drag?.tool === 'Reorder') previewOrder(e.clientX, e.clientY);
  };
  function drawing(): Drawing {
    const { start: [x1, y1], end: [x2, y2], tool, points } = drag!;
    return tool === 'Pen' ? { t: 'pen', pts: points, ...palette.ink() }
      : { t: tool === 'Box' ? 'rect' : tool === 'Arrow' ? 'arrow' : 'line', x1, y1, x2, y2, ...palette.ink() };
  }
  surface.onpointerleave = () => ctx.hideHl();
  surface.onpointermove = e => {
    if (!drag) {
      if (colour) return;
      const el = hitAt(e.clientX, e.clientY);
      const moving = picker.value === 'Select' && !annotating() && el && nodes().find(node => node?.contains(el));
      surface.style.cursor = moving ? 'move' : '';
      const hover = picker.value === 'Select' ? moving || el : null;
      if (hover) ctx.showHl(hover, editLabel(hover)); else ctx.hideHl();
      return;
    }
    drag.end = point(e);
    drag.points.push(drag.end);
    if (dragNote) {
      preview.pending({ ...dragNote, changes: geometryChanges(dragBaseline, drag.end[0] - drag.start[0], drag.end[1] - drag.start[1]) });
      draw(); place();
    } else if (['Box', 'Pen', 'Arrow', 'Line'].includes(drag.tool)) draw(drawing());
    else if (drag.tool === 'Reorder') previewOrder(e.clientX, e.clientY);
    else if (drag.tool === 'Select' || drag.tool === 'Marquee') {
      const rect = rectangle(drag.start, drag.end);
      const candidates = marquee(rect, ctx.host, boxes ??= marqueeBoxes(ctx.host));
      draw(rect, candidates);
      feedback.textContent = `${candidates.length} item${candidates.length === 1 ? '' : 's'}`;
      showAt(feedback, e.clientX, e.clientY);
    } else draw(rectangle(drag.start, drag.end));
  };
  function endDrag() {
    cancelAnimationFrame(scrollFrame); insertion.hidden = true;
    drag = undefined; boxes = undefined; dragNote = undefined; feedback.hidden = true;
  }
  surface.onpointercancel = () => { endDrag(); preview.pending(); draw(); syncEditor(); };
  surface.onpointerup = e => {
    if (!drag) return;
    drag.end = point(e);
    const { start, end, tool, hit, additive } = drag;
    const dx = end[0] - start[0], dy = end[1] - start[1], moved = Math.hypot(dx, dy) > 4;
    const rect = rectangle(start, end);
    const clicked = !moved && redraw === undefined ? markAt(end) : -1;
    selectedMark = clicked >= 0 ? clicked : undefined;
    if (dragNote) { dragNote = undefined; preview.pending(); }
    if (tool === 'Resize' || tool === 'Move') {
      if (dx || dy) void edit(tool, geometryChanges(dragBaseline, dx, dy));
      else if (tool === 'Resize') handle.focus();
      else if (tool === 'Move' && hit && !nodes().includes(hit)) selection.targets = [bindings.pick(hit, e.clientX, e.clientY)];
    } else if (tool === 'Reorder') {
      if (moved) applyOrder(draggingGroup()?.drop(e.clientX, e.clientY, hitAt(e.clientX, e.clientY))?.order);
    } else if (selectedMark !== undefined) { if (!quick) selection.tool = 'Select'; }
    else if (tool === 'Region' || tool === 'Point') {
      if (tool === 'Point') putMark([...end, 0, 0]);
      else if (dx && dy) putMark(rect);
    }
    else if (tool === 'Box' || tool === 'Arrow' || tool === 'Line' || tool === 'Pen') {
      if (moved || tool === 'Pen' && drag.points.length > 1) putMark(drawing());
    }
    else if (tool === 'Label') { selection.anchor = end; startText(true); }
    else if (moved) {
      if (!additive) selection.targets = [];
      const existing = new Set(nodes());
      const candidates = marquee(rect, ctx.host, boxes ?? marqueeBoxes(ctx.host));
      for (const el of candidates) if (!existing.has(el)) selection.targets.push(bindings.pick(el));
      if (!candidates.length && dx && dy) emptyBox = rect;
    } else if (hit) {
      const index = nodes().indexOf(hit);
      if (additive && index >= 0) selection.targets.splice(index, 1);
      else if (index < 0 || !additive) {
        if (!additive) selection.targets = [];
        selection.targets.push(bindings.pick(hit, e.clientX, e.clientY));
      }
    } else if (!additive) selection.targets = [];
    if (tool === 'Marquee') selection.tool = 'Select';
    surface.style.cursor = selection.tool !== 'Reorder' && !annotating() && hit && nodes().some(node => node?.contains(hit)) ? 'move' : '';
    selection.anchor = end;
    endDrag(); ctx.hideHl(); render(); syncEditor();
  };
  surface.ondblclick = e => {
    if (annotating() || picker.value !== 'Select' || saving) return;
    const hit = hitAt(e.clientX, e.clientY);
    if (hit) {
      const index = nodes().indexOf(hit);
      selection.targets = [selection.targets[index] ?? bindings.pick(hit, e.clientX, e.clientY)];
      render();
    } else if (selection.targets.length !== 1) return;
    e.preventDefault(); startText(false);
  };
  surface.oncontextmenu = e => {
    e.preventDefault(); selection.menuPosition = [e.clientX + 12, e.clientY + 12]; place(); persist(); picker.focus();
  };
  surface.onkeydown = e => {
    if ((e.metaKey || e.ctrlKey) && ['z', 'y'].includes(e.key.toLowerCase())) void history(e.shiftKey || e.key.toLowerCase() === 'y');
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!annotating()) void edit('Delete', changes('display', () => 'none'));
      else if (!saving && !drag) { selection.marks = removeMark(selection.marks, selectedMark); clearMarkFocus(); render(); }
    }
    else if (arrows[e.key]) {
      if (picker.value === 'Reorder') stepOrder(e.key === 'ArrowRight' || e.key === 'ArrowDown');
      else if (!annotating()) stepNudge(e, arrows[e.key]!);
    }
    else if (ctx.shield.isEnter(e) && !quick) instruction.focus();
    else return;
    e.preventDefault();
  };
  function syncEditor(invalidate = false) {
    if (invalidate) editorView.invalidate();
    const sketch = ctx.state.open && ctx.state.mode === 'sketch';
    const open = sketch || ctx.state.open && ctx.state.mode === 'edit';
    if (sketch !== !!quick) {
      clearMarkFocus();
      if (sketch) {
        quick = ctx.work.origin(ctx.page);
        selection = { ...empty(), tool: 'Box' };
        suspended = undefined;
        page = ctx.page;
      } else {
        quick = undefined;
        page = '';
      }
      editorView.invalidate();
    }
    if (page !== ctx.page && (drag || textInput)) return;
    preview.reconcile();
    if (checkedVersion !== ctx.version && ctx.version) {
      checkedVersion = ctx.version;
      if (selection.id && draftStore.selections.get(page)?.id !== selection.id) reset();
    }
    if (open === active && (quick || page === ctx.page)) {
      refreshEditor();
      return;
    }
    active = open; layer.hidden = !active;
    if (page !== ctx.page) {
      clearMarkFocus();
      edits.clearRedo(); page = ctx.page; pageUrl = currentPageUrl().href;
      const { suspended: previous, url: _url, ...current } = draftStore.selections.get(page) ?? { ...empty(), url: pageUrl, suspended: undefined };
      selection = current;
      suspended = previous;
    }
    if (draftStore.returning(page)) {
      const draftPage = page;
      requestAnimationFrame(() => { if (ctx.page === draftPage) reveal(); });
    }
    if (!active) { palette.close(); watchLayout(false); return; }
    surface.focus(); render();
  }
  let checkedVersion = '';
  function reveal() {
    if ((!active || quick) && !ctx.setMode('edit')) return;
    if (ctx.state.panel) ctx.togglePanel(false);
    (colour?.input ?? textInput ?? (nudge || drag ? surface : instruction)).focus();
  }
  ctx.work.track(() => colour || colourSave ? [{ kind: 'colour', reveal, flush: flushColour }] : []);
  ctx.work.track(() => nudge || nudgeQueue.length ? [{ kind: 'nudge', reveal, flush: finishNudge }] : []);
  ctx.work.track(() => !quick && drag ? [{ kind: 'drag', reveal }] : []);
  ctx.work.track(() => !quick && textInput ? [{ kind: 'inline', reveal }] : []);
  ctx.work.track(() => {
    if (quick) {
      if (ctx.draft || !(drag || textInput || count())) return [];
      return [{ kind: drag ? 'sketchGesture' : 'sketch', reveal() {
        (textInput ?? palette.bar.querySelector<HTMLButtonElement>('.done'))?.focus();
      } }];
    }
    const state = { page, reveal, stash: persist };
    if (selection.id) return [{ ...state, kind: 'retarget', note: { id: selection.id, app: ctx.app } }];
    return hasInstruction(selection) ? [{ ...state, kind: 'selection' }] : [];
  });
  ctx.life.on(window, 'scroll', () => { boxes = undefined; if (active) { draw(); place(); } }, true);
  ctx.life.on(window, 'resize', () => { if (active) { fitInstruction(); draw(); place(); } });
  for (const event of ['resize', 'scroll']) ctx.life.on(window.visualViewport, event, () => {
    if (active) { draw(); place(); }
  });
  const toolbarMoved = new MutationObserver(() => { if (active) place(); });
  toolbarMoved.observe(ctx.el.bar, { attributes: true, attributeFilter: ['style'] });
  ctx.life.add(() => toolbarMoved.disconnect());
  let frame = 0, observing = false;
  const layoutChanged = new MutationObserver(() => {
    if (drag || frame) return;
    frame = requestAnimationFrame(() => { frame = 0; draw(); place(); });
  });
  function watchLayout(watch: boolean) {
    if (watch === observing) return;
    observing = watch;
    if (watch) layoutChanged.observe(document.documentElement, { subtree: true, attributes: true, childList: true, characterData: true });
    else { layoutChanged.disconnect(); cancelAnimationFrame(frame); frame = 0; }
  }
  ctx.life.add(() => watchLayout(false));
  function editSelection(n: StoredNote) {
    if (ctx.checkPage()) ctx.renderAll();
    if (n.page !== ctx.page || (n.app ?? '') !== ctx.app) return;
    if (!ctx.work.openRevision(n, 'retarget')) return;
    if (saving || colour || drag || textInput || nudge) return;
    if ((!active || quick) && !ctx.setMode('edit')) return;
    ctx.togglePanel(false);
    if (selection.id && !window.confirm('Discard your changes to the current note and edit another?')) return;
    if (!selection.id) suspended = selection;
    clearMarkFocus();
    selection = { ...empty(), id: n.id, revision: n.revision, body: n.body, sketch: n.type === 'sketch',
      targets: n.type === 'sketch' ? [] : [...n.targets ?? (n.target ? [n.target] : [])], marks: marksFrom(n) };
    const r = nodes()[0]?.getBoundingClientRect();
    selection.anchor = r ? [r.left + scrollX, r.bottom + scrollY] : n.regions?.[0]?.slice(0, 2) as Point ?? [10, 10];
    picker.value = 'Select'; surface.focus(); render();
  }
  return { syncEditor, editSelection, revealSelection: reveal, editRevised: edits.editRevised, preview, bindings, sketchKey: palette.key };
}
