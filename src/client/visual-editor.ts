import type { Change, Drawing, EditProperty, Note, Rect, StoredNote, Target } from '../shared/types.ts';
import { equivalent } from '../shared/changes.ts';
import { labelFor } from './anchor.ts';
import type { Ctx } from './context.ts';
import { h } from './dom.ts';
import { movementFrom } from './movement.ts';
import { currentValue, livePreview } from './preview.ts';
import { bboxOf, shapeSvg } from './sketch.ts';

type Tool = 'Select' | 'Marquee' | 'Point' | 'Region' | 'Arrow' | 'Line' | 'Pen' | 'Label' | 'Reorder';
type Point = [number, number];
type Movement = { change: Change; after(dx: number, dy: number): string };
const arrows: Partial<Record<string, Point>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
interface Selection {
  targets: Target[]; regions: Rect[]; drawings: Drawing[]; body: string; anchor: Point; id?: string;
  menuPosition?: Point; revision?: string;
}
type SavedSelection = Selection & { suspended?: Selection; url?: string };
interface ColourAdjustment {
  input: HTMLInputElement; initial: string; note: Note; before: Change[]; cancelled: boolean;
}
const empty = (): Selection => ({ targets: [], regions: [], drawings: [], body: '', anchor: [10, 10] });
const point = (e: MouseEvent): Point => [e.clientX + scrollX, e.clientY + scrollY];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
const overlaps = (a: DOMRect, b: DOMRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
function viewport() {
  const vv = window.visualViewport;
  return new DOMRect(vv?.offsetLeft ?? 0, vv?.offsetTop ?? 0, vv?.width ?? innerWidth, vv?.height ?? innerHeight);
}
function rectangle(a: Point, b: Point): Rect {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
}

export function visualEditor(ctx: Ctx) {
  const preview = livePreview(ctx);
  const surface = h('div', { class: 'edit-surface', tabindex: '-1', 'aria-label': 'Visual editing canvas' });
  const outlines = h('div', { class: 'edit-outlines' });
  const handle = h('button', { class: 'resize-handle', title: 'Drag to resize', hidden: true });
  outlines.append(handle);
  const menu = h('div', { class: 'edit-menu' });
  const grip = ctx.config.draggable ? h('span', { class: 'edit-grip', title: 'Drag editing menu', 'aria-hidden': 'true' }, '⋮⋮') : null;
  const picker = h('select', { 'aria-label': 'Selection tool' });
  const instruction = h('textarea', { 'aria-label': 'Instruction', placeholder: 'Instruction…', rows: 1 });
  const controls = h('div', { class: 'edit-row' });
  const tools: Tool[] = ['Select', 'Marquee', 'Point', 'Region', 'Arrow', 'Line', 'Pen', 'Label'];
  const option = (tool: Tool) => h('option', { value: tool }, tool);
  picker.append(...tools.map(option));
  const btn = (name: string, fn: () => void) => h('button', { class: 'btn', onclick: fn }, name);
  const saveButton = btn('Save', () => void saveAnnotation());
  const clearButton = btn('Clear', () => { if (!saving) { reset(); surface.focus(); } });
  const noteRow = h('div', { class: 'edit-row' }, instruction, saveButton);
  const parts = h('select', { 'aria-label': 'Remove target or drawing' });
  const toolRow = h('div', { class: 'edit-row' }, grip, picker, parts);
  menu.append(toolRow, noteRow, controls);
  const layer = h('div', { class: 'edit-workspace', hidden: true }, surface, outlines, menu);
  ctx.ui.insertBefore(layer, ctx.el.bar);
  let selection = empty(), active = false, page = '', saving = false;
  let suspended: Selection | undefined;
  let bounds: DOMRect[] = [];
  let drag: { start: Point; end: Point; tool: Tool | 'Move' | 'Resize'; hit: HTMLElement | null; points: Point[]; additive: boolean } | undefined;
  let dragNote: Note | undefined;
  let baseline: Change[] = [];
  let dragMovement: Movement[] = [];
  let sizes: (DOMRect | undefined)[] = [];
  let textInput: HTMLInputElement | undefined;
  const supportsOpen = CSS.supports('selector(input:open)');
  let colour: ColourAdjustment | undefined;
  let colourSave: Promise<boolean> | undefined;
  let colourFrame = 0;
  let colourSample: CanvasRenderingContext2D | null | undefined;
  let redo: Note[] = [];
  let nudge: { note: Note; movement: Movement[]; dx: number; dy: number; held: Set<string> } | undefined;
  const nudgeQueue: { note: Note; screenshot: Promise<string | undefined> }[] = [];
  let flushing = false;
  const selectionPrefix = `redline:selection:${ctx.app}:`;
  const returnKey = `redline:selection-return:${ctx.app}`;
  const key = (route = page) => selectionPrefix + route;
  const selectionKeys = () => Object.keys(sessionStorage).filter(k => k.startsWith(selectionPrefix));
  function readSelection(storageKey: string): SavedSelection {
    try { return JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') ?? empty(); }
    catch { return empty(); }
  }
  const persist = () => sessionStorage.setItem(key(), JSON.stringify({ ...selection, suspended, url: location.href }));
  const nodes = () => selection.targets.map(t => preview.locate(t) ?? null);
  const hitAt = (x: number, y: number) => document.elementsFromPoint(x, y).find((n): n is HTMLElement =>
    n instanceof HTMLElement && n !== ctx.host && n !== document.body && n !== document.documentElement) ?? null;
  const count = () => selection.targets.length + selection.regions.length + selection.drawings.length;

  function partNames() {
    const names = [
      ...selection.targets.map(t => t.name || t.text || t.tag || 'Element'),
      ...selection.regions.map(([, , w, h]) => w || h ? 'Region' : 'Point'),
      ...selection.drawings.map(d => ({ rect: 'Box', arrow: 'Arrow', line: 'Line', pen: 'Pen', text: 'Label' })[d.t]),
    ];
    const seen = new Map<string, number>();
    return names.map(name => {
      if (names.indexOf(name) === names.lastIndexOf(name)) return name;
      const number = (seen.get(name) ?? 0) + 1;
      seen.set(name, number);
      return `${name} ${number}`;
    });
  }

  function swatch(values: string[]) {
    const value = values[0];
    if (values.some(other => other !== value)) return { status: 'Mixed' };
    const rgb = value.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/);
    let rgba = rgb ? [...rgb.slice(1, 4).map(Number), Number(rgb[4] ?? 1)] : undefined;
    if (!rgba) {
      if (colourSample === undefined) {
        const canvas = h('canvas', { width: 1, height: 1 });
        colourSample = canvas.getContext('2d', { willReadFrequently: true });
      }
      if (!colourSample) return { status: 'Current colour', value };
      colourSample.clearRect(0, 0, 1, 1);
      colourSample.fillStyle = value;
      colourSample.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = colourSample.getImageData(0, 0, 1, 1).data;
      rgba = [r, g, b, a / 255];
    }
    const alpha = rgba[3];
    if (alpha === 0) return { status: 'Transparent' };
    const hex = '#' + rgba.slice(0, 3).map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('');
    return alpha < 1 ? { hex, status: `${Math.round(alpha * 100)}% opacity`, value } : { hex };
  }

  function draw(temporary?: Rect | Drawing) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(innerWidth)); svg.setAttribute('height', String(innerHeight));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('viewBox', `${scrollX} ${scrollY} ${innerWidth} ${innerHeight}`);
    function box(rect: Rect) {
      const [x, y, w, h] = rect;
      return shapeSvg({ t: 'rect', x1: x, y1: y, x2: x + Math.max(4, w), y2: y + Math.max(4, h) });
    }
    const rects = [...selection.regions];
    const els = nodes();
    for (const el of els) if (el) {
      const r = el.getBoundingClientRect();
      if (r.width || r.height) rects.push([r.x + scrollX, r.y + scrollY, r.width, r.height]);
    }
    const shapes = [...selection.drawings];
    const drawings = bboxOf(shapes);
    bounds = (drawings ? [...rects, drawings] : rects).map(([x, y, w, h]) =>
      new DOMRect(x - scrollX, y - scrollY, Math.max(4, w), Math.max(4, h)));
    if (temporary) Array.isArray(temporary) ? rects.push(temporary) : shapes.push(temporary);
    svg.innerHTML = rects.map(box).join('') + shapes.map(s => shapeSvg(s)).join('');
    outlines.querySelector('svg')?.remove();
    outlines.prepend(svg);
    const view = viewport(), first = els[0]?.getBoundingClientRect();
    handle.hidden = !first || !overlaps(view, first) || !!textInput;
    if (!handle.hidden && first) {
      const half = handle.offsetWidth / 2;
      handle.style.left = `${clamp(first.right - half, view.left, view.right - 2 * half)}px`;
      handle.style.top = `${clamp(first.bottom - half, view.top, view.bottom - 2 * half)}px`;
    }
  }
  handle.onpointerdown = e => begin(e, 'Resize');
  function place() {
    const view = viewport(), edge = 6, gap = 10;
    const bar = ctx.el.bar.getBoundingClientRect(), panel = ctx.el.panel.getBoundingClientRect();
    menu.style.maxWidth = `${view.width - 2 * edge}px`;
    menu.style.maxHeight = `${view.height - 2 * edge}px`;
    const { width: w, height: h } = menu.getBoundingClientRect();
    const keepOnScreen = ([x, y]: Point): Point => [
      clamp(x, view.left + edge, view.right - w - edge),
      clamp(y, view.top + edge, view.bottom - h - edge),
    ];
    const adjacent = (r: DOMRect, x = r.left): Point[] => [
      [x, r.top - h - gap], [x, r.bottom + gap],
      [r.right + gap, r.top], [r.left - w - gap, r.top],
    ];
    const obstacles = [bar, panel, handle.getBoundingClientRect()].filter(r => r.width && r.height);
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
      context = adjacent(selected, x).map(keepOnScreen).find(pos => clear(pos, [...obstacles, selected]));
    }
    const manual = selection.menuPosition && keepOnScreen(selection.menuPosition);
    const dock = [...adjacent(bar), [panel.left - w - gap, bar.top - h - gap],
      [view.left + edge, bar.top - h - gap], [view.left + edge, view.top + edge]] as Point[];
    const [x, y] = (manual && clear(manual, obstacles) ? manual : undefined)
      ?? context ?? dock.map(keepOnScreen).find(pos => clear(pos, obstacles)) ?? keepOnScreen(dock[0]);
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
  function render() {
    if (!active || colour) return;
    notesVersion = ctx.version;
    watchLayout(selection.targets.length > 0);
    const selected = nodes().filter(el => el !== null);
    if (selected.length && !picker.querySelector('[value=Reorder]')) picker.append(option('Reorder'));
    if (!selected.length) picker.querySelector('[value=Reorder]')?.remove();
    parts.replaceChildren(h('option', {}, `${count()} selected`));
    for (const name of partNames())
      parts.append(h('option', {}, `Remove: ${name}`));
    parts.hidden = count() === 0;
    const showInstruction = count() > 0 || !!(selection.id || selection.body.trim());
    noteRow.hidden = !showInstruction;
    if (instruction.value !== selection.body) {
      instruction.value = selection.body;
      syncInstructionRows();
    }
    saveButton.textContent = selection.id ? 'Update note' : 'Save';
    syncSaveButton();
    controls.replaceChildren();
    if (selected.length && !selection.id) {
      for (const [name, property] of [['Text colour', 'color'], ['Background', 'background-color']] as const) {
        const { hex, status, value } = swatch(selected.map(el => currentValue(el, property)));
        const input = h('input', { type: 'color', 'aria-label': name, 'aria-description': status });
        input.disabled = saving;
        input.defaultValue = hex ?? '#808080';
        input.oninput = () => updateColour(input, name, property, false);
        input.onchange = () => updateColour(input, name, property, true);
        input.onblur = () => {
          if (colour?.input === input) watchColour();
        };
        const chip = status ? h('span', { class: 'edit-colour-chip' }, input,
          h('span', { style: value ? `background-color:${value}` : undefined })) : input;
        controls.append(h('label', { class: 'edit-colour' }, chip, h('span', {}, name, status && h('small', {}, status))));
      }
    }
    if (showInstruction) {
      clearButton.textContent = selection.id ? 'Cancel' : 'Clear';
      controls.append(clearButton);
    }
    draw(); place(); persist();
  }
  function reset() {
    selection = suspended ?? empty(); suspended = undefined;
    picker.value = 'Select'; textInput?.remove(); textInput = undefined;
    if (active) render(); else persist();
  }
  parts.onchange = () => {
    if (saving) { parts.selectedIndex = 0; return; }
    const i = parts.selectedIndex - 1, nt = selection.targets.length, nr = selection.regions.length;
    if (i < 0) return;
    if (i < nt) selection.targets.splice(i, 1);
    else if (i < nt + nr) selection.regions.splice(i - nt, 1);
    else selection.drawings.splice(i - nt - nr, 1);
    render();
  };
  function syncSaveButton() {
    saveButton.disabled = saving || !count() || !instruction.value.trim();
    clearButton.disabled = saving;
    parts.disabled = saving;
  }
  function syncInstructionRows() {
    const rows = instruction.value.includes('\n') ? 2 : 1;
    if (rows === instruction.rows) return false;
    instruction.rows = rows;
    return true;
  }
  instruction.oninput = () => {
    selection.body = instruction.value;
    if (syncInstructionRows()) place();
    syncSaveButton();
    persist();
  };
  instruction.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); if (!e.repeat) surface.focus(); }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void saveAnnotation(); }
  };
  ctx.life.on(window, 'keydown', event => {
    const e = event as KeyboardEvent;
    if (active && e.key === 'Escape' && e.repeat && ctx.shadow.activeElement === surface) {
      e.preventDefault(); e.stopImmediatePropagation();
    }
  }, true);
  picker.onchange = () => surface.focus();

  function note(type: Note['type'], body: string): Note {
    return { type, id: crypto.randomUUID().replaceAll('-', '').slice(0, 20), page: ctx.page, url: location.href,
      at: '', title: document.title, body, reply: '', done: false,
      viewport: [innerWidth, innerHeight, devicePixelRatio], scroll: [scrollX, scrollY], errors: ctx.errors().slice(-5),
      target: selection.targets[0], targets: [...selection.targets] };
  }
  function disableColours(disabled: boolean) {
    for (const input of controls.querySelectorAll('input')) input.disabled = disabled;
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
      const screenshot = await (queuedScreenshot ?? ctx.shoot({ crop: false,
        sketch: n.type === 'comment' ? outlines.querySelector('svg') : undefined }));
      await ctx.transport.create({ note: n, screenshot });
      await ctx.poll(true);
      return true;
    } catch (e) { ctx.toast((e as Error).message, true); return false; }
    finally { if (!queuedScreenshot) preview.pending(); endSave(); }
  }
  async function saveAnnotation() {
    if (colour || saving) return;
    if (ctx.checkPage()) { ctx.renderAll(); return; }
    if (!instruction.value.trim()) { ctx.toast(ctx.t('writeFirst'), true); return; }
    if (!count()) return;
    const draft = selection;
    const draftPage = ctx.page;
    if (draft.id && !ctx.pageNotes().some(n => n.id === draft.id)) {
      ctx.toast('Cancel this selection and reopen the note on its own page.', true);
      return;
    }
    instruction.readOnly = true;
    const n = { ...note('comment', instruction.value.trim()), regions: selection.regions, drawings: selection.drawings };
    const { body, targets, regions, drawings, viewport, scroll } = n;
    let ok = false;
    const id = draft.id;
    if (id) {
      startSave();
      try {
        const screenshotData = await ctx.shoot({ crop: false, sketch: outlines.querySelector('svg') });
        ok = await ctx.updateNote(id, { revision: draft.revision, body, targets, regions, drawings, viewport, scroll, screenshotData, done: false });
      } catch (e) { ctx.toast((e as Error).message, true); }
      finally { endSave(); }
    } else ok = await save(n);
    instruction.readOnly = false;
    if (!ok) return;
    if (draftPage === page && (id ? selection.id === id : draft === selection)) {
      reset();
      if (active) surface.focus();
    } else if (id) {
      const storageKey = key(draftPage);
      const saved = readSelection(storageKey);
      if (saved.id === id) sessionStorage.setItem(storageKey, JSON.stringify(saved.suspended ?? empty()));
    }
  }
  function changes(property: EditProperty, value: (el: HTMLElement, before: string) => string): Change[] {
    return nodes().flatMap((el, target) => {
      if (!el) return [];
      const before = currentValue(el, property), after = value(el, before);
      return before === after ? [] : [{ target, property, before, after }];
    });
  }
  const pickerOpen = (input: HTMLInputElement) => supportsOpen && input.matches(':open');
  function colourChanges(adjustment: ColourAdjustment) {
    const after = adjustment.input.value;
    if (adjustment.cancelled || after === adjustment.initial) return [];
    const style = document.createElement('span').style;
    style.color = after;
    return adjustment.before.filter(c => c.before !== style.color).map(c => ({ ...c, after }));
  }
  function clearColour() {
    if (!colour) return;
    colour = undefined;
    cancelAnimationFrame(colourFrame); colourFrame = 0;
    preview.pending();
  }
  function finishColour() {
    if (!colour) return colourSave;
    const adjustment = colour;
    adjustment.input.blur();
    const differences = colourChanges(adjustment);
    colour = undefined;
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
  function watchColour() {
    if (colourFrame) return;
    // The browser may dispatch its final change as part of closing the picker.
    colourFrame = requestAnimationFrame(() => {
      colourFrame = 0;
      if (!colour) return;
      if (pickerOpen(colour.input)) { watchColour(); return; }
      void finishColour();
    });
  }
  function updateColour(input: HTMLInputElement, name: string, property: 'color' | 'background-color', changed: boolean) {
    if (!active || saving || !input.isConnected || colour && colour.input !== input) return;
    colour ??= {
      input, initial: input.defaultValue || '#000000', note: note('edit', name),
      before: changes(property, () => ''), cancelled: false,
    };
    preview.pending({ ...colour.note, changes: colourChanges(colour) });
    if (changed || pickerOpen(input)) watchColour();
  }
  function cancelColourOnEscape(event: Event) {
    const e = event as KeyboardEvent;
    if (e.key !== 'Escape' || !colour) return;
    // Chromium can consume Escape on keydown and return only the keyup to the page.
    // If Escape restored the native value and left the picker open, it can still be adjusted.
    if (e.type === 'keydown' || !pickerOpen(colour.input)) colour.cancelled = true;
    watchColour();
    e.stopImmediatePropagation();
  }
  ctx.life.on(window, 'keydown', cancelColourOnEscape, true);
  ctx.life.on(window, 'keyup', cancelColourOnEscape, true);
  ctx.life.add(clearColour);
  function edit(body: string, differences: Change[]) {
    differences = differences.filter(c => !equivalent(c.property, c.before, c.after));
    if (!differences.length || colour || saving) return;
    return commitEdit({ ...note('edit', body), changes: differences });
  }
  async function commitEdit(n: Note) {
    const saved = await save(n);
    if (saved) redo = [];
    if (active) surface.focus();
    return saved;
  }
  function moveBaseline(previous?: Note): Movement[] {
    return nodes().flatMap((el, target) => {
      if (!el) return [];
      // Capture may still show an earlier position. Use the latest queued gesture as the baseline.
      const last = previous?.page === ctx.page ? previous.changes?.find(c =>
        previous.targets?.[c.target] === selection.targets[target]) : undefined;
      const before = last?.after.replace(/ 0px$/, '') ?? currentValue(el, 'translate');
      const after = movementFrom(el, before);
      return after ? [{ change: { target, property: 'translate', before, after: before }, after }] : [];
    });
  }
  function moveChanges(movement: Movement[], dx: number, dy: number) {
    return movement.map(({ change, after }) => ({ ...change, after: after(dx, dy) }));
  }
  function showNudges() {
    const notes = nudgeQueue.map(entry => entry.note);
    if (nudge) notes.push(nudge.note);
    preview.queue(notes);
    if (active) { draw(); place(); }
  }
  function stepNudge(e: KeyboardEvent, [x, y]: Point) {
    if (colour || drag || textInput || (saving && !nudgeQueue.length)) return;
    if (!nudge) {
      const movement = moveBaseline(nudgeQueue.at(-1)?.note);
      if (!movement.length) return;
      nudge = { note: note('edit', 'Move'), movement, dx: 0, dy: 0, held: new Set() };
    }
    const step = e.shiftKey ? 10 : 1;
    nudge.held.add(e.key);
    nudge.dx += x * step; nudge.dy += y * step;
    const { dx, dy, movement } = nudge;
    nudge.note.changes = dx || dy ? moveChanges(movement, dx, dy) : [];
    showNudges();
  }
  function finishNudge() {
    if (!nudge) return;
    if (nudge.note.changes?.length) {
      const n = nudge.note;
      const prefix = [...nudgeQueue.map(entry => entry.note), n];
      const capture = () => n.page === ctx.page && !ctx.life.ended ? preview.captureNudge(prefix) : undefined;
      const prior = nudgeQueue.at(-1);
      const screenshot = (prior ? prior.screenshot.then(capture) : Promise.resolve(capture())).catch(() => undefined);
      nudgeQueue.push({ note: n, screenshot });
    }
    nudge = undefined;
    showNudges();
    void flushNudges();
  }
  async function flushNudges() {
    if (saving || flushing || !nudgeQueue.length) return;
    flushing = true;
    try {
      while (nudgeQueue.length && !ctx.life.ended) {
        const { note, screenshot } = nudgeQueue[0];
        if (await save(note, screenshot)) redo = [];
        nudgeQueue.shift();
        showNudges();
      }
    } finally { flushing = false; }
  }
  // The shield stops the app from seeing keyup; observe it at the same boundary.
  ctx.life.on(window, 'keyup', event => {
    if (nudge?.held.delete((event as KeyboardEvent).key) && !nudge.held.size) finishNudge();
  }, true);
  ctx.life.on(window, 'blur', finishNudge);
  surface.onblur = finishNudge;
  async function history(forward: boolean) {
    if (colour || saving) return;
    if (forward) {
      const n = redo.at(-1);
      if (n && await save(n)) redo.pop();
    } else {
      const n = ctx.pageNotes().reverse().find(n => n.type === 'edit' && !n.done && !n.previewFinished);
      if (n) {
        startSave();
        try {
          if (await ctx.removeNote(n.id, n.revision)) {
            redo.push(n);
            render();
          }
        }
        finally { endSave(); }
      }
    }
  }
  function startText(label: boolean) {
    const first = nodes()[0];
    if (!label && !first) return;
    textInput?.remove();
    const field = h('input', { class: 'edit-text', 'aria-label': label ? 'Drawing label' : 'Replacement text' });
    textInput = field;
    const bounds = first?.getBoundingClientRect(), [x, y] = selection.anchor;
    Object.assign(field.style, { left: `${label ? x - scrollX : bounds!.left}px`, top: `${label ? y - scrollY : bounds!.top}px`,
      width: `${Math.min(innerWidth - 12, Math.max(120, label ? 160 : bounds!.width))}px` });
    field.value = label ? '' : first!.textContent ?? '';
    const original = changes('text', () => '\u0000');
    const make = () => original.map(c => ({ ...c, after: field.value }));
    const n = note('edit', 'Replace text');
    if (!label) field.oninput = () => preview.pending({ ...n, changes: make() });
    function finish(keep: boolean) {
      if (textInput !== field) return;
      textInput = undefined; field.remove(); preview.pending();
      if (keep && label && field.value) selection.drawings.push({ t: 'text', x, y, s: field.value });
      if (keep && !label) void edit('Replace text', make().filter(c => c.before !== c.after));
      surface.focus(); render();
    }
    field.onkeydown = e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); finish(e.key === 'Enter'); } };
    field.onblur = () => finish(true);
    layer.append(field); field.focus(); field.select();
  }
  function begin(e: PointerEvent, tool: Tool | 'Resize') {
    finishNudge();
    if (colour || saving || e.button !== 0) return;
    e.preventDefault(); surface.focus();
    const hit = hitAt(e.clientX, e.clientY), additive = e.shiftKey || e.ctrlKey || e.metaKey;
    drag = { start: point(e), end: point(e), hit, additive, points: [point(e)],
      tool: tool === 'Select' && hit && nodes().some(el => el?.contains(hit)) && !additive ? 'Move' : tool };
    if (drag.tool === 'Resize' || drag.tool === 'Move') {
      dragNote = note('edit', drag.tool);
      dragMovement = drag.tool === 'Move' ? moveBaseline() : [];
      baseline = drag.tool === 'Move' ? [] :
        [...changes('width', () => ''), ...changes('height', () => '')];
      sizes = nodes().map(el => el?.getBoundingClientRect());
    }
    surface.setPointerCapture(e.pointerId);
  }
  function dragChanges(dx: number, dy: number) {
    if (drag?.tool === 'Move') return moveChanges(dragMovement, dx, dy);
    return baseline.map(c => {
      const width = c.property === 'width';
      const pixels = parseFloat(c.before);
      const base = Number.isFinite(pixels) ? pixels : sizes[c.target]?.[width ? 'width' : 'height'] ?? 0;
      return { ...c, after: `${Math.max(1, base + (width ? dx : dy))}px` };
    });
  }
  surface.onpointerdown = e => begin(e, picker.value as Tool);
  function drawing(): Drawing {
    const { start: [x1, y1], end: [x2, y2], tool, points } = drag!;
    return tool === 'Pen' ? { t: 'pen', pts: points } : { t: tool === 'Arrow' ? 'arrow' : 'line', x1, y1, x2, y2 };
  }
  surface.onpointermove = e => {
    if (!drag) {
      const el = hitAt(e.clientX, e.clientY);
      if (el) ctx.showHl(el, labelFor(el)); else ctx.hideHl();
      return;
    }
    drag.end = point(e);
    drag.points.push(drag.end);
    if (dragNote) {
      preview.pending({ ...dragNote, changes: dragChanges(drag.end[0] - drag.start[0], drag.end[1] - drag.start[1]) });
      draw(); place();
    } else if (['Pen', 'Arrow', 'Line'].includes(drag.tool)) draw(drawing());
    else draw(rectangle(drag.start, drag.end));
  };
  surface.onpointercancel = () => { drag = undefined; dragNote = undefined; preview.pending(); draw(); };
  surface.onpointerup = e => {
    if (!drag) return;
    drag.end = point(e);
    const { start, end, tool, hit, additive } = drag;
    const dx = end[0] - start[0], dy = end[1] - start[1], moved = Math.hypot(dx, dy) > 4;
    const rect = rectangle(start, end);
    if (dragNote) { dragNote = undefined; preview.pending(); }
    if (tool === 'Resize' || tool === 'Move' && moved) void edit(tool, dragChanges(dx, dy));
    else if (tool === 'Reorder') {
      let dest = hitAt(e.clientX, e.clientY);
      const selected = new Set(nodes());
      const parents = new Set([...selected].map(el => el?.parentElement));
      while (dest && !parents.has(dest.parentElement)) dest = dest.parentElement;
      if (moved && hit && [...selected].some(el => el?.contains(hit)) && dest?.parentElement && !selected.has(dest)) {
        const siblings = [...dest.parentElement.children];
        const moving = siblings.filter(el => selected.has(el as HTMLElement));
        const order = siblings.filter(el => !moving.includes(el));
        const after = siblings.indexOf(moving[0]) < siblings.indexOf(dest);
        order.splice(order.indexOf(dest) + Number(after), 0, ...moving);
        void edit('Reorder', changes('siblingIndex', (el, before) => moving.includes(el) ? String(order.indexOf(el)) : before));
      }
    } else if (tool === 'Region' || tool === 'Point') selection.regions.push(tool === 'Region' ? rect : [...end, 0, 0]);
    else if (tool === 'Arrow' || tool === 'Line' || tool === 'Pen') selection.drawings.push(drawing());
    else if (tool === 'Label') { selection.anchor = end; startText(true); }
    else if (moved) {
      const [x, y, w, h] = rect;
      const contained = [...document.body.querySelectorAll<HTMLElement>('*')].filter(el => {
        const r = el.getBoundingClientRect();
        return r.width && r.height && r.left + scrollX >= x && r.right + scrollX <= x + w && r.top + scrollY >= y && r.bottom + scrollY <= y + h;
      });
      if (!additive) selection.targets = [];
      const chosen = new Set(contained);
      for (const el of contained) if (el instanceof HTMLElement && !chosen.has(el.parentElement!) && !nodes().includes(el)) selection.targets.push(preview.pick(el));
    } else if (hit) {
      const index = nodes().indexOf(hit);
      if (additive && index >= 0) selection.targets.splice(index, 1);
      else if (index < 0 || !additive && tool !== 'Move') {
        if (!additive) selection.targets = [];
        selection.targets.push(preview.pick(hit, e.clientX, e.clientY));
      }
    } else selection.regions.push([...end, 0, 0]);
    selection.anchor = end;
    drag = undefined; ctx.hideHl(); render();
  };
  surface.ondblclick = e => { if (picker.value === 'Select') { e.preventDefault(); startText(false); } };
  surface.oncontextmenu = e => {
    e.preventDefault(); selection.menuPosition = [e.clientX + 12, e.clientY + 12]; place(); persist(); picker.focus();
  };
  surface.onkeydown = e => {
    if ((e.metaKey || e.ctrlKey) && ['z', 'y'].includes(e.key.toLowerCase())) void history(e.shiftKey || e.key.toLowerCase() === 'y');
    else if (e.key === 'Delete' || e.key === 'Backspace') void edit('Delete', changes('display', () => 'none'));
    else if (arrows[e.key]) stepNudge(e, arrows[e.key]!);
    else if (e.key === 'Enter') instruction.focus();
    else return;
    e.preventDefault();
  };
  function syncEditor() {
    const open = ctx.state.open && ctx.state.mode === 'edit';
    if (open !== active || page !== ctx.page) { void finishColour(); finishNudge(); }
    preview.reconcile();
    if (checkedVersion !== ctx.version && ctx.version) {
      checkedVersion = ctx.version;
      const present = new Set(ctx.notes.filter(n => (n.app ?? '') === ctx.app).map(n => n.id));
      for (const storageKey of selectionKeys()) {
        const saved = readSelection(storageKey);
        if (!saved.id || present.has(saved.id)) continue;
        if (storageKey === key() && selection.id === saved.id) reset();
        else sessionStorage.setItem(storageKey, JSON.stringify({ ...(saved.suspended ?? empty()), url: saved.url }));
      }
    }
    if (open === active && page === ctx.page) {
      if (active) {
        if (notesVersion !== ctx.version && ![...controls.querySelectorAll('input')].some(pickerOpen)) render();
        else place();
      }
      return;
    }
    active = open; layer.hidden = !active;
    if (page !== ctx.page) {
      redo = []; page = ctx.page;
      const { suspended: previous, url: _url, ...current } = readSelection(key());
      selection = current;
      suspended = previous;
    }
    if (sessionStorage.getItem(returnKey) === page) {
      const draftPage = page;
      sessionStorage.removeItem(returnKey);
      requestAnimationFrame(() => { if (ctx.page === draftPage) focusDraft()?.(); });
    }
    if (!active) { watchLayout(false); return; }
    surface.focus(); render();
  }
  let notesVersion = '', checkedVersion = '';
  function focusDraft() {
    if (colour) return () => colour?.input.focus();
    if (nudge || nudgeQueue.length) return () => surface.focus();
    if (!textInput && !selection.id && !selection.body.trim()) return;
    return () => {
      if (!active && !ctx.setMode('edit')) return;
      if (ctx.state.panel) ctx.togglePanel(false);
      (textInput ?? instruction).focus();
    };
  }
  function visualDraftFocus(note?: StoredNote, allPages = false) {
    if (note && (note.app ?? '') !== ctx.app) return;
    if (!note || selection.id === note.id) {
      const local = focusDraft();
      if (local) return local;
    }
    if (!note && !allPages) return;
    for (const storageKey of selectionKeys()) {
      if (storageKey === key()) continue;
      const draft = readSelection(storageKey);
      if (note ? draft.id !== note.id : !draft.id && !draft.body.trim()) continue;
      const route = storageKey.slice(selectionPrefix.length);
      return () => ctx.toast(`Return to ${route} to save or cancel the selection draft.`, true, undefined, [{
        label: 'Return to draft', primary: true, onClick: () => {
          const url = new URL(draft.url ?? note?.url ?? route, location.href);
          sessionStorage.setItem(returnKey, route);
          location.href = location.origin + url.pathname + url.search + url.hash;
        },
      }]);
    }
  }
  ctx.life.on(window, 'scroll', () => { if (active) { draw(); place(); } }, true);
  ctx.life.on(window, 'resize', () => { if (active) { draw(); place(); } });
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
    const existing = ctx.pencilFocus(n) ?? visualDraftFocus(n);
    if (existing) { existing(); return; }
    if (saving || colour) return;
    if (!active && !ctx.setMode('edit')) return;
    ctx.togglePanel(false);
    if (selection.id && !window.confirm('Discard your changes to the current note and edit another?')) return;
    if (!selection.id && (count() || selection.body)) suspended = selection;
    selection = { ...empty(), id: n.id, revision: n.revision, body: n.body, targets: [...n.targets ?? (n.target ? [n.target] : [])], regions: [...n.regions ?? []], drawings: [...n.drawings ?? []] };
    const r = nodes()[0]?.getBoundingClientRect();
    selection.anchor = r ? [r.left + scrollX, r.bottom + scrollY] : selection.regions[0]?.slice(0, 2) as Point ?? [10, 10];
    picker.value = 'Select'; surface.focus(); render();
  }
  return { syncEditor, editSelection, finishColour, visualDraftFocus, captureRevision: preview.captureRevision, previewTarget: preview.locate };
}
