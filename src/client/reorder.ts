import { editLabel } from './anchor.ts';

export function siblingGroup(selected: (HTMLElement | null)[]) {
  const parent = selected[0]?.parentElement;
  if (!parent || selected.some(el => el?.parentElement !== parent)) return;
  const siblings = [...parent.children];
  const picked = new Set<Element | null>(selected);
  const moving = siblings.filter(el => picked.has(el));
  const rest = siblings.filter(el => !picked.has(el));
  function insert(at: Element, after: boolean) {
    const order = rest.slice();
    order.splice(rest.indexOf(at) + Number(after), 0, ...moving);
    return order;
  }
  function step(later: boolean) {
    const edge = later ? moving.at(-1)! : moving[0];
    const next = later ? edge.nextElementSibling : edge.previousElementSibling;
    if (next) return insert(next, later);
  }
  function drop(x: number, y: number, hit: HTMLElement | null) {
    if (!parent?.contains(hit) || moving.some(el => el.contains(hit))) return;
    let nearest: { distance: number; el: HTMLElement; r: DOMRect } | undefined;
    for (const el of rest) {
      if (!(el instanceof HTMLElement)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const distance = Math.hypot(Math.max(0, r.left - x, x - r.right), Math.max(0, r.top - y, y - r.bottom));
      if (el.contains(hit)) { nearest = { distance, el, r }; break; }
      if (!nearest || distance < nearest.distance) nearest = { distance, el, r };
    }
    if (!nearest) return;
    const { el, r } = nearest;
    const source = moving[0].getBoundingClientRect();
    const row = source.top < r.bottom && r.top < source.bottom;
    // Dropping directly on an item swaps past it. In whitespace use the nearest edge.
    const after = el.contains(hit) ? siblings.indexOf(moving[0]) < siblings.indexOf(el)
      : row ? x > r.left + r.width / 2 : y > r.top + r.height / 2;
    const line = row ? new DOMRect(after ? r.right : r.left, r.top, 3, r.height)
      : new DOMRect(r.left, after ? r.bottom : r.top, r.width, 3);
    return { order: insert(el, after), line, label: `${after ? 'After' : 'Before'} ${editLabel(el)}` };
  }
  return { moving, step, drop };
}

export function scrollContainer(hit: HTMLElement | null, horizontal = false) {
  for (let el = hit; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (/auto|scroll/.test(horizontal ? style.overflowX : style.overflowY) &&
      (horizontal ? el.scrollWidth > el.clientWidth : el.scrollHeight > el.clientHeight)) return el;
  }
  return document.scrollingElement;
}
