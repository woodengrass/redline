import type { EditProperty, Note, StoredNote } from '../shared/types.ts';
import { captureResult, equivalent } from '../shared/changes.ts';
import { canEditReactDom, createBindings } from './anchor.ts';
import type { Ctx } from './context.ts';
import { settledStyle, withoutTransitions } from './geometry.ts';

export function currentValue(el: HTMLElement, property: EditProperty): string {
  if (property === 'text') return textNodes(el, true).map(node => node.data).join('');
  if (property === 'siblingIndex') return String(Array.from(el.parentElement!.children).indexOf(el));
  return settledStyle(el, property);
}

interface Effect {
  owns(): boolean;
  restore(): void;
}

function textNodes(el: Element, visible: boolean): Text[] {
  const walker = visible
    ? document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
      if (node instanceof Text) {
        const visibility = getComputedStyle(node.parentElement!).visibility;
        return visibility === 'visible' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
      if (!(node instanceof HTMLElement) || node.hidden) return NodeFilter.FILTER_REJECT;
      const style = getComputedStyle(node);
      return style.display === 'none' || style.contentVisibility === 'hidden'
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    })
    : document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

function textPreview() {
  const applied = new Map<Text, { before: string; after: string }>();
  const inserted = new WeakMap<Text, HTMLElement>();
  function originalData(node: Text) {
    const edit = applied.get(node);
    return edit && node.data === edit.after ? edit.before : node.data;
  }
  function originalText(el: Element, visible = false) {
    for (const [node, edit] of applied) {
      if (el.contains(node) && node.data === edit.after)
        return textNodes(el, visible).map(originalData).join('');
    }
  }
  function reconcile(wanted: Map<HTMLElement, string>) {
    const desired = new Map<Text, string>();
    // Descendants claim their own text before ancestors can replace it. Plan all writes
    // before touching the DOM so an unchanged stack never restores and reapplies a node.
    const targets = [...wanted].sort(([a], [b]) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1);
    for (const [el, value] of targets) {
      const nodes = textNodes(el, true).filter(node => !inserted.has(node) || inserted.get(node) === el);
      if (!nodes.length && value && getComputedStyle(el).visibility === 'visible') {
        const node = document.createTextNode('');
        el.append(node);
        inserted.set(node, el);
        nodes.push(node);
      }
      const free = nodes.filter(node => !desired.has(node));
      const alreadyMatches = equivalent('text', free.map(originalData).join(''), value);
      const first = free.find(node => originalData(node).trim()) ?? free[0];
      for (const node of free) desired.set(node, alreadyMatches ? originalData(node) : node === first ? value : '');
    }
    for (const [node, edit] of applied) {
      if (node.data !== edit.after) {
        // The app has reclaimed the node, even if it was originally inserted for a preview.
        inserted.delete(node);
        applied.delete(node);
      } else if (!desired.has(node)) {
        if (inserted.has(node)) node.remove();
        else node.data = edit.before;
        applied.delete(node);
      }
    }
    for (const [node, after] of desired) {
      const before = originalData(node);
      if (node.data !== after) node.data = after;
      if (before !== after || inserted.has(node)) applied.set(node, { before, after });
      else applied.delete(node);
    }
  }
  return { originalText, reconcile };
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

type OrderGroup = Map<Element, number>;

function restoreOrder(current: Element[], original: Element[], moved: Set<Element>) {
  if (!moved.size) return current;
  const restored = current.filter(el => !moved.has(el));
  const placed = new Set(restored);
  let next: Element | undefined;
  for (let i = original.length - 1; i >= 0; i--) {
    const el = original[i];
    if (moved.has(el)) {
      // Put the item back against a surviving original neighbor, leaving app children in place.
      const previous = next ? undefined : original.slice(0, i).reverse().find(peer => placed.has(peer));
      const index = next ? restored.indexOf(next) : previous ? restored.indexOf(previous) + 1 : current.indexOf(el);
      restored.splice(index, 0, el);
      placed.add(el);
    }
    if (placed.has(el)) next = el;
  }
  return restored;
}

function orderPreview(parent: Element) {
  let groups: OrderGroup[] = [];
  let original: Element[] = [], preview: Element[] = [];
  let affected = new Set<Element>();
  function matchesOrder(el: Element, reference: Element[], positions: Map<Element, number>) {
    const at = positions.get(el), expected = reference.indexOf(el);
    return at !== undefined && reference.every((peer, index) => {
      const peerAt = positions.get(peer);
      return peerAt === undefined || (peerAt < at) === (index < expected);
    });
  }
  function apply(wanted: OrderGroup[]) {
    if (!parent.isConnected) return;
    const current = [...parent.children];
    const positions = new Map(current.map((el, index) => [el, index]));
    const owned = [...affected].filter(el => matchesOrder(el, preview, positions));
    const same = wanted.length === groups.length && wanted.every((group, i) =>
      group.size === groups[i].size && [...group].every(([el, index]) => groups[i].get(el) === index));
    if (same && owned.length === affected.size) return;

    const moved = new Set(owned.filter(el => !matchesOrder(el, original, positions)));
    original = restoreOrder(current, original, moved);
    preview = original;
    affected = new Set();
    for (const edits of wanted) {
      preview = preview.filter(el => !edits.has(el));
      for (const [el, index] of [...edits].sort((a, b) => a[1] - b[1])) {
        preview.splice(index, 0, el);
        affected.add(el);
      }
    }
    // Only move targeted siblings, never use an app child to fill a preview's old index.
    let next: Element | null = null;
    for (let i = preview.length - 1; i >= 0; i--) {
      const el = preview[i];
      if ((moved.has(el) || affected.has(el)) && el.nextElementSibling !== next) parent.insertBefore(el, next);
      next = el;
    }
    groups = wanted;
  }
  function differences(elements: Element[]) {
    const positions = new Map(preview.map((el, index) => [el, index]));
    return elements.filter(el => !matchesOrder(el, original, positions))
      .map(el => ({ el, before: String(original.indexOf(el)), after: String(positions.get(el)) }));
  }
  return { apply, differences };
}

type Snapshot = { kind: 'revision'; note: Note } | { kind: 'queue'; notes: Note[] } |
  { kind: 'history'; from: Note[]; to: Note[] } |
  { kind: 'current'; sketch?: SVGSVGElement | null };

export function livePreview(ctx: Ctx) {
  type Layer = Effect & { wanted: string };
  const applied = new Map<HTMLElement, Map<EditProperty, Layer>>();
  const orders = new Map<Element, ReturnType<typeof orderPreview>>();
  let pending: Note | undefined;
  let pencil: StoredNote | undefined;
  let queued: Note[] = [];
  let capturingQueue: Note[] | undefined;
  let revising: { from: Note[]; to: Note[] } | undefined;
  // These Next.js boot markers are present in the HTML before the client scripts run.
  const nextRoot = Array.isArray((window as Window & { __next_f?: unknown }).__next_f)
    ? document.documentElement
    : document.getElementById('__NEXT_DATA__') && document.getElementById('__next');
  let hydrationCheck: number | undefined;
  const text = textPreview();
  const bindings = createBindings(() => ctx.page, text.originalText);
  function reconcile() {
    const page = ctx.page;
    const wanted = new Map<HTMLElement, Map<EditProperty, string>>();
    const wantedText = new Map<HTMLElement, string>();
    const orderEdits = new Map<Element, OrderGroup[]>();
    const pageNotes = ctx.pageNotes();
    const notes: Note[] = pageNotes.flatMap(n => revising?.from.some(old => old.id === n.id)
      ? revising.to.filter(next => next.id === n.id)
      : [pencil?.id === n.id && pencil.revision === n.revision ? { ...n, changes: pencil.changes } : n]);
    for (const n of revising?.to ?? []) if (n.page === page && !notes.some(note => note.id === n.id)) notes.push(n);
    if (pending?.page === page && !notes.some(n => n.id === pending!.id)) notes.push(pending);
    const saved = new Set(notes.map(n => n.id));
    notes.push(...(capturingQueue ?? queued).filter(n => n.page === page && !saved.has(n.id)));
    bindings.ingest(revising ? [...pageNotes, ...notes] : notes);
    let awaitingHydration = false;
    for (const n of notes) {
      if (n.done || n.previewFinished) continue;
      const group = new Map<Element, OrderGroup>();
      for (const change of n.changes ?? []) {
        const el = bindings.resolve(bindings.ref(n, change.target));
        if (!(el instanceof HTMLElement)) continue;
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
        if (change.property === 'text') {
          wantedText.set(el, change.after);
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
      const order = orders.get(parent) ?? orderPreview(parent), edits = orderEdits.get(parent);
      order.apply(edits ?? []);
      if (edits) orders.set(parent, order);
      else orders.delete(parent);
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
        const effect = applyStyle(el, property, value);
        layers.set(property, { ...effect, wanted: value });
      }
      if (layers.size) applied.set(el, layers);
    }
    text.reconcile(wantedText);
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
      if (!(el instanceof HTMLElement) || !el.isConnected || !equivalent(c.property, currentValue(el, c.property), c.after)) return false;
      const r = el.getBoundingClientRect();
      visible ||= r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    }
    return visible;
  }
  async function captureAt(snapshot: Snapshot) {
    const revision = snapshot.kind === 'revision' ? snapshot.note : undefined;
    if (revision && (!revision.screenshot || revision.done || !ctx.pageNotes().some(n => n.id === revision.id)))
      return captureResult(revision.screenshot);
    if (revision) revising = { from: [revision], to: [revision] };
    if (snapshot.kind === 'history') revising = snapshot;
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
      if (revision || snapshot.kind === 'history') revising = undefined;
      if (snapshot.kind === 'queue') capturingQueue = undefined;
      if (snapshot.kind !== 'current') reconcile();
    }
  }
  return { reconcile, captureAt, bindings, orderChanges: (parent: Element, elements: Element[]) => orders.get(parent)?.differences(elements),
    textRevision(n?: StoredNote) { pencil = n; reconcile(); },
    pending(n?: Note) { pending = n; reconcile(); }, queue(notes: Note[]) { queued = notes; reconcile(); } };
}
