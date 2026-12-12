import type { EditProperty, Note, Target } from '../shared/types.ts';
import { equivalent } from '../shared/changes.ts';
import { canEditReactDom, clip, describe, hadUniqueAnchor, matchesAnchor, nameOf, resolvePreview, uniqueAnchor } from './anchor.ts';
import type { Ctx } from './context.ts';
import { settledStyle, withoutTransitions } from './transition.ts';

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

function apply(el: HTMLElement, property: EditProperty, value: string): Effect {
  if (property === 'text') {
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

export function livePreview(ctx: Ctx) {
  type Layer = Effect & { wanted: string };
  type Binding = {
    el: WeakRef<HTMLElement>;
    strong: boolean;
    label: string;
    siblings: WeakSet<Element>;
    siblingLabels: Set<string>;
  };
  const applied = new Map<HTMLElement, Map<EditProperty, Layer>>();
  const bindings = new Map<string, Binding>();
  const knownText = new Map<string, Set<string>>();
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
  const anchor = (target: Target, noteId?: string, index = 0) => target.anchorId ?? (noteId && `${noteId}:${index}`);
  const targetOf = (note: Note, index: number) => note.targets?.[index] ?? (index === 0 ? note.target : undefined);
  const originalText = (el: HTMLElement) => applied.get(el)?.get('text')?.originalText?.();
  const label = (el: HTMLElement) => JSON.stringify([clip(originalText(el) ?? el.textContent, 80), nameOf(el)]);
  function syncPage() {
    if (page !== ctx.page) { bindings.clear(); knownText.clear(); page = ctx.page; }
  }
  function rememberSiblings(binding: Binding, el: HTMLElement, target: Target) {
    for (const other of el.parentElement?.children ?? []) {
      if (other === el || binding.siblings.has(other)) continue;
      binding.siblings.add(other);
      if (other instanceof HTMLElement && matchesAnchor(other, target)) binding.siblingLabels.add(label(other));
    }
  }
  function bind(key: string, el: HTMLElement, target: Target, strong: boolean) {
    const previous = bindings.get(key);
    const binding = { el: new WeakRef(el), strong, label: label(el),
      siblings: previous?.siblings ?? new WeakSet<Element>(), siblingLabels: previous?.siblingLabels ?? new Set<string>() };
    bindings.set(key, binding);
    rememberSiblings(binding, el, target);
  }
  function pick(el: HTMLElement, x?: number, y?: number) {
    syncPage();
    const target = describe(el, x, y);
    const textLayer = applied.get(el)?.get('text');
    if (textLayer?.originalText) target.text = clip(textLayer.originalText(), 80) || undefined;
    target.anchorId = crypto.randomUUID();
    bind(target.anchorId, el, target, uniqueAnchor(target) === el);
    return target;
  }
  function locate(target?: Target, noteId?: string, index = 0) {
    if (!target) return;
    syncPage();
    const key = anchor(target, noteId, index);
    const bound = key ? bindings.get(key) : undefined;
    const cached = bound?.el.deref();
    const unique = uniqueAnchor(target);
    const identified = (bound?.strong ?? hadUniqueAnchor(target)) ? unique : undefined;
    if (bound && cached?.isConnected && matchesAnchor(cached, target)) {
      if (identified === cached) return cached;
      // A duplicate identifier is never promoted just because its other users disappear.
      bound.strong = false;
      if (label(cached) === bound.label) {
        rememberSiblings(bound, cached, target);
        return cached;
      }
    }
    if (unique && !identified) return;
    const found = identified ?? resolvePreview(target, key ? knownText.get(key) : undefined,
      el => el === cached || !!bound && (bound.siblings.has(el) || bound.siblingLabels.has(label(el))), originalText);
    if (found && key) bind(key, found, target, found === identified);
    return found;
  }
  function rememberText(n: Note) {
    for (const change of n.changes ?? []) {
      if (change.property !== 'text') continue;
      const target = targetOf(n, change.target);
      if (!target) continue;
      const key = anchor(target, n.id, change.target)!;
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
    let awaitingHydration = false;
    for (const n of notes) {
      if (n.done || n.previewFinished) continue;
      const group = new Map<Element, Map<Element, number>>();
      for (const change of n.changes ?? []) {
        const target = targetOf(n, change.target);
        const el = locate(target, n.id, change.target);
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
        layers.set(property, { ...apply(el, property, value), wanted: value });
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
        const el = locate(targetOf(n, c.target), n.id, c.target);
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
