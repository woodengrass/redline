import type { EditProperty, Note, Target } from '../shared/types.ts';
import { equivalent } from '../shared/changes.ts';
import { canEditReactDom, resolve } from './anchor.ts';
import type { Ctx } from './context.ts';

export function currentValue(el: HTMLElement, property: EditProperty): string {
  if (property === 'text') return el.textContent ?? '';
  if (property === 'siblingIndex') return String(Array.from(el.parentElement!.children).indexOf(el));
  return getComputedStyle(el).getPropertyValue(property);
}

// Keep real nodes and inline declarations, including priorities. Undo must restore listeners
// and framework-owned descendants rather than recreating the element from its HTML excerpt.
function apply(el: HTMLElement, property: EditProperty, value: string) {
  if (property === 'text') {
    const nodes = [...el.childNodes];
    el.textContent = value;
    return () => el.replaceChildren(...nodes);
  }
  const previous = el.style.getPropertyValue(property), priority = el.style.getPropertyPriority(property);
  el.style.setProperty(property, value, 'important');
  return () => el.style.setProperty(property, previous, priority);
}

export function livePreview(ctx: Ctx) {
  type Layer = { wanted: string; observed: string; restore(): void };
  const applied = new Map<HTMLElement, Map<EditProperty, Layer>>();
  const located = new Map<string, HTMLElement>();
  const anchors = new WeakMap<Target, string>();
  const orders = new Map<Element, { original: Element[]; preview: Element[] }>();
  let pending: Note | undefined;
  let queued: Note[] = [];
  let capturingQueue: Note[] | undefined;
  let revising: Note | undefined;
  let page = ctx.page;
  // These Next.js boot markers are present in the HTML before the client scripts run.
  const nextRoot = Array.isArray((window as Window & { __next_f?: unknown }).__next_f)
    ? document.documentElement
    : document.getElementById('__NEXT_DATA__') && document.getElementById('__next');
  let hydrationCheck: number | undefined;
  // Polling deserializes the same anchor. Its old text may now match only a sibling.
  // Share the live element with the selection and subsequent edits until it disconnects.
  function anchor(target: Target) {
    if (!anchors.has(target)) anchors.set(target, JSON.stringify(target));
    return anchors.get(target)!;
  }
  function locate(target?: Target) {
    if (!target) return;
    const key = anchor(target);
    const cached = located.get(key);
    if (cached?.isConnected) return cached;
    const el = resolve(target);
    if (!(el instanceof HTMLElement)) return;
    located.set(key, el);
    return el;
  }
  function reconcile() {
    if (page !== ctx.page) { located.clear(); page = ctx.page; }
    const wanted = new Map<HTMLElement, Map<EditProperty, string>>();
    const orderEdits = new Map<Element, Map<Element, number>[]>();
    const notes = ctx.pageNotes().map(n => n.id === revising?.id ? revising : n);
    if (pending?.page === page && !notes.some(n => n.id === pending!.id)) notes.push(pending);
    const saved = new Set(notes.map(n => n.id));
    notes.push(...(capturingQueue ?? queued).filter(n => n.page === page && !saved.has(n.id)));
    const keys = new Set<string>();
    let awaitingHydration = false;
    for (const n of notes) {
      if (n.done || n.previewFinished) continue;
      const group = new Map<Element, Map<Element, number>>();
      for (const change of n.changes ?? []) {
        const target = n.targets?.[change.target];
        const el = locate(target);
        if (!target || !el) continue;
        keys.add(anchor(target));
        if (nextRoot?.contains(el) && !canEditReactDom(el)) {
          awaitingHydration = true;
          continue;
        }
        if (change.property === 'siblingIndex' && el.parentElement) {
          const parent = el.parentElement;
          if (!group.has(parent)) group.set(parent, new Map());
          group.get(parent)!.set(el, Number(change.after));
          continue;
        }
        if (!wanted.has(el)) wanted.set(el, new Map());
        wanted.get(el)!.set(change.property, change.after);
      }
      for (const [parent, edits] of group) {
        if (!orderEdits.has(parent)) orderEdits.set(parent, []);
        orderEdits.get(parent)!.push(edits);
      }
    }
    for (const parent of new Set([...orders.keys(), ...orderEdits.keys()])) {
      const actual = [...parent.children], last = orders.get(parent);
      const original = last && actual.length === last.preview.length && actual.every((el, i) => el === last.preview[i])
        ? last.original : actual;
      let result = original;
      for (const edits of orderEdits.get(parent) ?? []) {
        result = result.filter(el => !edits.has(el));
        for (const [el, index] of [...edits].sort((a, b) => a[1] - b[1])) result.splice(index, 0, el);
      }
      if (parent.isConnected) result.forEach((el, i) => {
        if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] ?? null);
      });
      if (orderEdits.has(parent)) orders.set(parent, { original, preview: result }); else orders.delete(parent);
    }
    for (const key of located.keys()) if (!keys.has(key)) located.delete(key);
    for (const [el, props] of wanted) {
      const geometry = props.has('translate') || props.has('width') || props.has('height');
      if (geometry && !props.has('display') && (getComputedStyle(el).display === 'inline' || applied.get(el)?.get('display')?.wanted === 'inline-block'))
        props.set('display', 'inline-block');
    }
    for (const [el, layers] of applied) {
      for (const [property, layer] of layers) {
        const actual = currentValue(el, property);
        if (el.isConnected && wanted.get(el)?.get(property) === layer.wanted && actual === layer.observed) continue;
        if (actual === layer.observed) layer.restore();
        layers.delete(property);
      }
      if (!layers.size) applied.delete(el);
    }
    for (const [el, props] of wanted) {
      if (!applied.has(el)) applied.set(el, new Map());
      for (const [property, value] of props) {
        const layers = applied.get(el)!;
        if (layers.has(property)) continue;
        const restore = apply(el, property, value);
        layers.set(property, { wanted: value, observed: currentValue(el, property), restore });
      }
    }
    // Attaching React metadata need not cause a DOM mutation for the observer to see.
    if (awaitingHydration && hydrationCheck === undefined) {
      hydrationCheck = window.setTimeout(() => { hydrationCheck = undefined; reconcile(); }, 100);
    }
  }
  const observer = new MutationObserver(reconcile);
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  ctx.life.add(() => { observer.disconnect(); clearTimeout(hydrationCheck); });
  async function captureRevision(n: Note) {
    revising = n;
    try {
      reconcile();
      let visible = false;
      for (const c of n.changes ?? []) {
        const el = locate(n.targets?.[c.target]);
        if (!el?.isConnected || !equivalent(c.property, currentValue(el, c.property), c.after)) return;
        const r = el.getBoundingClientRect();
        visible ||= r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
      }
      if (!visible) return;
      return await ctx.shoot({ crop: false });
    } finally {
      revising = undefined;
      reconcile();
    }
  }
  async function captureNudge(notes: Note[]) {
    capturingQueue = notes;
    try {
      reconcile();
      return await ctx.shoot({ crop: false });
    } finally {
      capturingQueue = undefined;
      reconcile();
    }
  }
  return { reconcile, captureRevision, captureNudge, locate, pending(n?: Note) { pending = n; reconcile(); }, queue(notes: Note[]) { queued = notes; reconcile(); } };
}
