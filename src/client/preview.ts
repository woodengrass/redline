import type { EditProperty, Note } from '../shared/types.ts';
import { captureResult, equivalent } from '../shared/changes.ts';
import { canEditReactDom, createBindings } from './anchor.ts';
import type { Ctx } from './context.ts';
import { settledStyle, withoutTransitions } from './geometry.ts';

export function currentValue(el: HTMLElement, property: EditProperty): string {
  if (property === 'text') return el.textContent ?? '';
  if (property === 'siblingIndex') return String(Array.from(el.parentElement!.children).indexOf(el));
  return settledStyle(el, property);
}

interface Effect {
  owns(): boolean;
  restore(): void;
  originalText?(): string;
}

function textNodes(el: HTMLElement): Text[] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

function applyText(el: HTMLElement, value: string): Effect {
  // A framework may still hold references to every child, including individual text nodes.
  const nodes = textNodes(el);
  const inserted = nodes.length ? undefined : document.createTextNode('');
  if (inserted) { el.append(inserted); nodes.push(inserted); }
  const edits = new Map(nodes.map((node, i) => [node, { before: node.data, after: i === 0 ? value : '' }]));
  const ownsText = (node: Text, after: string) => el.contains(node) && node.data === after;
  for (const [node, { after }] of edits) if (node.data !== after) node.data = after;
  return {
    owns() {
      const live = textNodes(el);
      return live.length === nodes.length && live.every((node, i) =>
        node === nodes[i] && node.data === edits.get(node)?.after);
    },
    originalText() {
      return textNodes(el).map(node => {
        const edit = edits.get(node);
        return edit && node.data === edit.after ? edit.before : node.data;
      }).join('');
    },
    restore() {
      for (const [node, { before, after }] of edits) {
        if (!ownsText(node, after)) continue;
        if (node === inserted) node.remove();
        else if (before !== after) node.data = before;
      }
    },
  };
}

function applyStyle(el: HTMLElement, property: string, value: string): Effect {
  const previous = el.style.getPropertyValue(property), priority = el.style.getPropertyPriority(property);
  withoutTransitions(el, () => el.style.setProperty(property, value, 'important'));
  const declaration = el.style.getPropertyValue(property);
  const owns = () => el.style.getPropertyValue(property) === declaration && el.style.getPropertyPriority(property) === 'important';
  return {
    owns,
    restore() {
      if (owns()) withoutTransitions(el, () => el.style.setProperty(property, previous, priority));
    },
  };
}

function applyOrder(parent: Element, groups: Map<Element, number>[], original: Element[]) {
  let preview = original;
  for (const edits of groups) {
    preview = preview.filter(el => !edits.has(el));
    for (const [el, index] of [...edits].sort((a, b) => a[1] - b[1])) preview.splice(index, 0, el);
  }
  function place(order: Element[]) {
    if (!parent.isConnected) return;
    order.forEach((el, i) => {
      if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] ?? null);
    });
  }
  const owns = () => parent.children.length === preview.length && preview.every((el, i) => parent.children[i] === el);
  place(preview);
  return { original, owns, restore() { if (owns()) place(original); } };
}

type Snapshot = { kind: 'revision'; note: Note } | { kind: 'queue'; notes: Note[] } |
  { kind: 'current'; sketch?: SVGSVGElement | null };

export function livePreview(ctx: Ctx) {
  type Layer = Effect & { wanted: string };
  const applied = new Map<HTMLElement, Map<EditProperty, Layer>>();
  const orders = new Map<Element, ReturnType<typeof applyOrder>>();
  let pending: Note | undefined;
  let queued: Note[] = [];
  let capturingQueue: Note[] | undefined;
  let revising: Note | undefined;
  // These Next.js boot markers are present in the HTML before the client scripts run.
  const nextRoot = Array.isArray((window as Window & { __next_f?: unknown }).__next_f)
    ? document.documentElement
    : document.getElementById('__NEXT_DATA__') && document.getElementById('__next');
  let hydrationCheck: number | undefined;
  const originalText = (el: HTMLElement) => applied.get(el)?.get('text')?.originalText?.();
  const bindings = createBindings(() => ctx.page, originalText);
  function reconcile() {
    const page = ctx.page;
    const wanted = new Map<HTMLElement, Map<EditProperty, string>>();
    const orderEdits = new Map<Element, Map<Element, number>[]>();
    const pageNotes = ctx.pageNotes();
    const notes = pageNotes.map(n => n.id === revising?.id ? revising : n);
    if (pending?.page === page && !notes.some(n => n.id === pending!.id)) notes.push(pending);
    const saved = new Set(notes.map(n => n.id));
    notes.push(...(capturingQueue ?? queued).filter(n => n.page === page && !saved.has(n.id)));
    bindings.ingest(revising ? [...pageNotes, ...notes] : notes);
    let awaitingHydration = false;
    for (const n of notes) {
      if (n.done || n.previewFinished) continue;
      const group = new Map<Element, Map<Element, number>>();
      for (const change of n.changes ?? []) {
        const el = bindings.resolve(bindings.ref(n, change.target));
        if (!el) continue;
        if (nextRoot?.contains(el) && !canEditReactDom(el)) {
          awaitingHydration = true;
          continue;
        }
        if (change.property === 'siblingIndex') {
          const parent = el.parentElement;
          if (!parent) continue;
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
      const last = orders.get(parent), edits = orderEdits.get(parent);
      if (edits) orders.set(parent, applyOrder(parent, edits, last?.owns() ? last.original : [...parent.children]));
      else { last?.restore(); orders.delete(parent); }
    }
    for (const [el, props] of wanted) {
      const geometry = props.has('translate') || props.has('width') || props.has('height');
      if (geometry && !props.has('display') && (getComputedStyle(el).display === 'inline' || applied.get(el)?.get('display')?.wanted === 'inline-block'))
        props.set('display', 'inline-block');
    }
    for (const [el, layers] of applied) {
      for (const [property, layer] of layers) {
        if (el.isConnected && wanted.get(el)?.get(property) === layer.wanted && layer.owns()) continue;
        layer.restore();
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
        const effect = property === 'text' ? applyText(el, value) : applyStyle(el, property, value);
        layers.set(property, { ...effect, wanted: value });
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
  function visibleRevision(n: Note) {
    let visible = false;
    for (const c of n.changes ?? []) {
      const el = bindings.resolve(bindings.ref(n, c.target));
      if (!el?.isConnected || !equivalent(c.property, currentValue(el, c.property), c.after)) return false;
      const r = el.getBoundingClientRect();
      visible ||= r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    }
    return visible;
  }
  async function captureAt(snapshot: Snapshot) {
    const revision = snapshot.kind === 'revision' ? snapshot.note : undefined;
    if (revision && (!revision.screenshot || revision.done || !ctx.pageNotes().some(n => n.id === revision.id)))
      return captureResult(revision.screenshot);
    if (revision) revising = revision;
    if (snapshot.kind === 'queue') capturingQueue = snapshot.notes;
    try {
      if (snapshot.kind !== 'current') reconcile();
      if (revision && !visibleRevision(revision)) return captureResult(revision.screenshot);
      const sketch = snapshot.kind === 'current' ? snapshot.sketch : undefined;
      return captureResult(revision?.screenshot, await ctx.shoot({ crop: false, sketch }));
    } catch (error) {
      if (snapshot.kind === 'current') throw error;
      return captureResult(revision?.screenshot);
    } finally {
      if (revision) revising = undefined;
      if (snapshot.kind === 'queue') capturingQueue = undefined;
      if (snapshot.kind !== 'current') reconcile();
    }
  }
  return { reconcile, captureAt, bindings, pending(n?: Note) { pending = n; reconcile(); }, queue(notes: Note[]) { queued = notes; reconcile(); } };
}
