import type { EditProperty, Note, Target } from '../shared/types.ts';
import { equivalent } from '../shared/changes.ts';
import { canEditReactDom, clip, describe, matchesAnchor, resolvePreview } from './anchor.ts';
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
  type Layer = { original: string; wanted: string; observed: string; restore(): void };
  const applied = new Map<HTMLElement, Map<EditProperty, Layer>>();
  const located = new Map<string, HTMLElement>();
  const siblings = new Map<string, WeakSet<Element>>();
  const knownText = new Map<string | Target, Set<string>>();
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
  const anchor = (target: Target) => target.anchorId ?? target;
  const targetOf = (note: Note, index: number) => note.targets?.[index] ?? (index === 0 ? note.target : undefined);
  function syncPage() {
    if (page !== ctx.page) { located.clear(); siblings.clear(); knownText.clear(); page = ctx.page; }
  }
  function bind(id: string, el: HTMLElement) {
    located.set(id, el);
    if (!siblings.has(id)) siblings.set(id, new WeakSet());
    for (const other of el.parentElement?.children ?? []) {
      if (other !== el) siblings.get(id)!.add(other);
    }
  }
  function pick(el: HTMLElement, x?: number, y?: number) {
    syncPage();
    const target = describe(el, x, y);
    const textLayer = applied.get(el)?.get('text');
    if (textLayer) target.text = clip(textLayer.original, 80) || undefined;
    target.anchorId = crypto.randomUUID();
    bind(target.anchorId, el);
    return target;
  }
  function locate(target?: Target) {
    if (!target) return;
    syncPage();
    const id = target.anchorId;
    if (id) {
      const cached = located.get(id);
      if (cached?.isConnected && matchesAnchor(cached, target)) return cached;
      located.delete(id);
    }
    const found = resolvePreview(target, knownText.get(anchor(target)), id ? siblings.get(id) : undefined,
      el => applied.get(el)?.get('text')?.original);
    if (found && id) bind(id, found);
    return found;
  }
  function rememberText(n: Note) {
    for (const change of n.changes ?? []) {
      if (change.property !== 'text') continue;
      const target = targetOf(n, change.target);
      if (!target) continue;
      const key = anchor(target);
      if (!knownText.has(key)) knownText.set(key, new Set());
      const texts = knownText.get(key)!;
      texts.add(clip(change.before, 80));
      texts.add(clip(change.after, 80));
    }
  }
  function reconcile() {
    syncPage();
    const wanted = new Map<HTMLElement, Map<EditProperty, string>>();
    const orderEdits = new Map<Element, Map<Element, number>[]>();
    const pageNotes = ctx.pageNotes();
    const notes = pageNotes.map(n => n.id === revising?.id ? revising : n);
    if (pending?.page === page && !notes.some(n => n.id === pending!.id)) notes.push(pending);
    const saved = new Set(notes.map(n => n.id));
    notes.push(...(capturingQueue ?? queued).filter(n => n.page === page && !saved.has(n.id)));
    knownText.clear();
    if (revising) pageNotes.forEach(rememberText);
    notes.forEach(rememberText);
    for (const [id, el] of located) if (!el.isConnected) located.delete(id);
    let awaitingHydration = false;
    for (const n of notes) {
      if (n.done || n.previewFinished) continue;
      const group = new Map<Element, Map<Element, number>>();
      for (const change of n.changes ?? []) {
        const target = targetOf(n, change.target);
        const el = locate(target);
        if (!target || !el) continue;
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
      const layers = applied.get(el) ?? new Map<EditProperty, Layer>();
      for (const [property, value] of props) {
        if (layers.has(property)) continue;
        const original = currentValue(el, property);
        if (equivalent(property, original, value)) continue;
        const restore = apply(el, property, value);
        layers.set(property, { original, wanted: value, observed: currentValue(el, property), restore });
      }
      if (layers.size) applied.set(el, layers);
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
        const el = locate(targetOf(n, c.target));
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
  return { reconcile, captureRevision, captureNudge, locate, pick, pending(n?: Note) { pending = n; reconcile(); }, queue(notes: Note[]) { queued = notes; reconcile(); } };
}
