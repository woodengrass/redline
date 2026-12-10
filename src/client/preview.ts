import type { EditProperty, Note } from '../shared/types.ts';
import { resolve } from './anchor.ts';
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
  if (property === 'siblingIndex') {
    const parent = el.parentElement!, next = el.nextSibling;
    const siblings = [...parent.children].filter(n => n !== el);
    parent.insertBefore(el, siblings[Number(value)] ?? null);
    return () => { if (el.parentElement === parent) parent.insertBefore(el, next?.parentNode === parent ? next : null); };
  }
  const previous = el.style.getPropertyValue(property), priority = el.style.getPropertyPriority(property);
  el.style.setProperty(property, value, 'important');
  return () => el.style.setProperty(property, previous, priority);
}

export function livePreview(ctx: Ctx) {
  type Layer = { wanted: string; observed: string; restore(): void };
  const applied = new Map<HTMLElement, Map<EditProperty, Layer>>();
  const located = new Map<string, HTMLElement>();
  let pending: Note | undefined;
  let page = ctx.page;
  function reconcile() {
    if (page !== ctx.page) { located.clear(); page = ctx.page; }
    const wanted = new Map<HTMLElement, Map<EditProperty, string>>();
    const notes = ctx.pageNotes();
    if (pending && !notes.some(n => n.id === pending!.id)) notes.push(pending);
    const keys = new Set<string>();
    for (const n of notes) {
      if (n.done || n.previewFinished) continue;
      for (const change of n.changes ?? []) {
        const target = n.targets?.[change.target];
        if (!target) continue;
        const key = `${n.id}:${change.target}`;
        keys.add(key);
        let el = located.get(key);
        if (!el?.isConnected) {
          const match = resolve(target);
          if (!(match instanceof HTMLElement)) continue;
          el = match; located.set(key, el);
        }
        if (!wanted.has(el)) wanted.set(el, new Map());
        wanted.get(el)!.set(change.property, change.after);
      }
    }
    for (const key of located.keys()) if (!keys.has(key)) located.delete(key);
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
  }
  const observer = new MutationObserver(reconcile);
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  ctx.life.add(() => observer.disconnect());
  return { reconcile, pending(n?: Note) { pending = n; reconcile(); } };
}
