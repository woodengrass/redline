// Describe an element so an agent can find it in code (source location, component
// chain, test id, selector). Only the page's bindings interpret locator evidence.

import type { Note, SourceLoc, Target } from '../shared/types.ts';
import { clip } from '../shared/text.ts';

export { clip };

const TESTID_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa'];

const cssEsc = (s: string) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&'));

function testIdOf(el: Element): { attr: string; value: string } | null {
  for (const attr of TESTID_ATTRS) {
    const v = el.getAttribute(attr);
    if (v) return { attr, value: v };
  }
  return null;
}

// Framework-generated ids (React useId ":r1:", "radix-123", long hashes) aren't stable.
const stableId = (id: string) => !!id && !/^:|^radix-|^headlessui-|\d{4,}|^[a-f0-9-]{16,}$/i.test(id);

function unique(sel: string, el: Element): boolean {
  try {
    const all = document.querySelectorAll(sel);
    return all.length === 1 && all[0] === el;
  } catch { return false; }
}

export function selectorFor(el: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement) {
    const tid = testIdOf(cur);
    if (tid) {
      const s = `[${tid.attr}="${cssEsc(tid.value)}"]`;
      parts.unshift(s);
      if (unique(parts.join(' > '), el)) return parts.join(' > ');
    } else if (cur.id && stableId(cur.id)) {
      parts.unshift(`#${cssEsc(cur.id)}`);
      if (unique(parts.join(' > '), el)) return parts.join(' > ');
    } else {
      const tag = cur.localName;
      const parent: Element | null = cur.parentElement;
      let part = tag;
      if (parent) {
        const same = Array.from(parent.children).filter(c => c.localName === tag);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      if (parts.length > 2 && unique(parts.join(' > '), el)) return parts.join(' > ');
    }
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}

export function xpathFor(el: Element, namespaced = false): string {
  const segs: string[] = [];
  for (let cur: Element | null = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
    const tag = cur.localName;
    const sibs = cur.parentElement ? Array.from(cur.parentElement.children).filter(c => c.localName === tag) : [cur];
    const step = namespaced && !(cur instanceof HTMLElement) ? `*[local-name()="${tag}"]` : tag;
    segs.unshift(sibs.length > 1 ? `${step}[${sibs.indexOf(cur) + 1}]` : step);
  }
  return '/' + segs.join('/');
}

const IMPLICIT_ROLE: Record<string, string> = {
  a: 'link', button: 'button', nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo',
  aside: 'complementary', form: 'form', img: 'img', ul: 'list', ol: 'list', li: 'listitem', table: 'table',
  select: 'combobox', textarea: 'textbox', dialog: 'dialog', h1: 'heading', h2: 'heading', h3: 'heading',
  h4: 'heading', h5: 'heading', h6: 'heading', section: 'region',
};

function roleOf(el: Element): string | undefined {
  const r = el.getAttribute('role');
  if (r) return r;
  if (el.localName === 'input') {
    const t = (el as HTMLInputElement).type;
    return t === 'checkbox' ? 'checkbox' : t === 'radio' ? 'radio' : t === 'button' || t === 'submit' ? 'button' : 'textbox';
  }
  return IMPLICIT_ROLE[el.localName];
}

export function nameOf(el: Element, textOf: (el: Element) => string | null = el => el.textContent): string | undefined {
  const label = el.getAttribute('aria-label');
  if (label) return label;
  const by = el.getAttribute('aria-labelledby');
  if (by) {
    const t = by.split(/\s+/).map(id => {
      const label = document.getElementById(id);
      return label ? textOf(label) ?? '' : '';
    }).join(' ');
    if (t.trim()) return clip(t, 80);
  }
  for (const a of ['alt', 'title', 'placeholder']) { const v = el.getAttribute(a); if (v) return v; }
  const nativeLabel = (el as HTMLInputElement).labels?.[0];
  if (nativeLabel) return clip(textOf(nativeLabel), 80);
  return undefined;
}

function htmlExcerpt(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  // Drop noise the agent can't use.
  clone.querySelectorAll?.('svg *').forEach(n => n.remove());
  clone.removeAttribute('data-ng-source-location');
  clone.querySelectorAll('[data-ng-source-location]').forEach(n => n.removeAttribute('data-ng-source-location'));
  let html = clone.outerHTML.replace(/\s+/g, ' ');
  if (html.length > 400) {
    const open = html.slice(0, html.indexOf('>') + 1);
    html = open.length > 380 ? open.slice(0, 379) + '…' : open + ` …${clip(el.textContent, 120)}… </${el.localName}>`;
  }
  return html;
}

/* ---------- source location and components, per framework ---------- */

type SvelteMeta = { loc?: { file: string; line: number; column: number }; parent?: SvelteParent };
type SvelteParent = { type?: string; file?: string; line?: number; column?: number; componentTag?: string; parent?: SvelteParent | null };

const baseName = (f: string) => f.split(/[\\/]/).pop()!.replace(/\.(svelte|astro|tsx|jsx|vue|ts|js|html|razor|cshtml)$/, '');

function svelteInfo(el: Element): { source?: SourceLoc; components?: string[] } | null {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const meta = (cur as unknown as { __svelte_meta?: SvelteMeta }).__svelte_meta;
    if (!meta?.loc) continue;
    const comps: string[] = [baseName(meta.loc.file)];
    for (let p = meta.parent; p; p = p.parent ?? undefined) {
      if (p.type === 'component' && p.componentTag) comps.push(p.componentTag);
      else if (p.file && baseName(p.file) !== comps[comps.length - 1]) comps.push(baseName(p.file));
    }
    // drop SvelteKit's own wrappers (root, layout, Pyramid_n)
    const own = comps.filter(c => !/^(Pyramid_\d+|root|layout)$/.test(c));
    return { source: { file: meta.loc.file, line: meta.loc.line, col: meta.loc.column + 1 }, components: dedupe(own) };
  }
  return null;
}

function astroAttr(el: Element): [string, string] | null {
  const f = el.getAttribute('data-astro-source-file');
  return f ? [f, el.getAttribute('data-astro-source-loc') ?? ''] : null;
}

function astroInfo(el: Element): { source?: SourceLoc; components?: string[] } | null {
  let source: SourceLoc | undefined;
  const comps: string[] = [];
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const a = astroAttr(cur);
    if (!a) continue;
    if (!source) {
      const [line, col] = a[1].split(':').map(Number);
      source = { file: a[0], line: line || undefined, col: col || undefined };
    }
    comps.push(baseName(a[0]));
  }
  return source ? { source, components: dedupe(comps) } : null;
}

type Fiber = {
  type?: unknown; return?: Fiber | null; alternate?: Fiber | null; _debugSource?: { fileName: string; lineNumber: number; columnNumber?: number };
  stateNode?: { current?: Fiber };
  memoizedProps?: { dangerouslySetInnerHTML?: unknown };
  memoizedState?: { dehydrated?: Comment | null };
  // React 19 dev: who created the element (a fiber, or a Server Component's info), and the Server Components that rendered it.
  _debugOwner?: Fiber | ServerInfo | null; _debugInfo?: (ServerInfo | object)[] | null;
};
type ServerInfo = { name?: string; env?: string; owner?: Fiber | ServerInfo | null };

function fiberOf(el: Node): Fiber | null {
  for (const k in el) if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) return (el as unknown as Record<string, Fiber>)[k];
  return null;
}

function committedFiber(fiber: Fiber): Fiber | null {
  let root = fiber;
  while (root.return) root = root.return;
  const committed = root.stateNode?.current;
  if (committed === root) return fiber;
  return committed && committed === root.alternate ? (fiber.alternate ?? null) : null;
}

// A committed parent can contain server HTML inside a still-dehydrated boundary.
function precedingHydrationBoundary(node: Node): Comment | undefined {
  let depth = 0;
  for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) {
    if (!(sibling instanceof Comment)) continue;
    if (sibling.data === '/$' || sibling.data === '/&') depth++;
    else if (/^(?:\$[?!~]?|&)$/.test(sibling.data)) {
      if (depth === 0) return sibling;
      depth--;
    }
  }
}

/** React can attach a fiber during hydration before it commits the DOM. */
export function canEditReactDom(el: Element): boolean {
  let boundary: Comment | undefined;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const fiber = fiberOf(node);
    if (fiber) {
      const mounted = committedFiber(fiber);
      if (!mounted) return false;
      // Allow imperative DOM inside a mounted host, unless its boundary is still dehydrated.
      if (!boundary || mounted.memoizedProps?.dangerouslySetInnerHTML) return true;
      const boundaryFiber = fiberOf(boundary);
      const mountedBoundary = boundaryFiber && committedFiber(boundaryFiber);
      return !!mountedBoundary && !mountedBoundary.memoizedState?.dehydrated;
    }
    boundary ??= precedingHydrationBoundary(node);
  }
  return false;
}

function reactName(type: unknown): string | null {
  if (!type || typeof type === 'string') return null;
  const t = type as { displayName?: string; name?: string; render?: { displayName?: string; name?: string }; type?: unknown };
  return t.displayName || t.name || t.render?.displayName || t.render?.name || (t.type ? reactName(t.type) : null);
}

// Library wrappers that say nothing about where the UI is written.
const REACT_PLUMBING = /^(Anonymous|Fragment|Suspense|StrictMode|Consumer|Context|Route|Routes|RenderedRoute|Outlet|Router|BrowserRouter|RouterProvider|DataRoutes|Navigate|ErrorBoundary|Hydrate|Portal)$|Provider$|^ForwardRef|^Memo/;

function reactInfo(el: Element): { source?: SourceLoc; components?: string[] } | null {
  let fiber: Fiber | null = null;
  for (let cur: Element | null = el; cur && !fiber; cur = cur.parentElement) fiber = fiberOf(cur);
  if (!fiber) return null;
  let source: SourceLoc | undefined;
  const comps: string[] = [];
  for (let f: Fiber | null = fiber; f && comps.length < 6; f = f.return ?? null) {
    if (!source && f._debugSource) source = { file: f._debugSource.fileName, line: f._debugSource.lineNumber, col: f._debugSource.columnNumber };
    const n = reactName(f.type);
    if (n && !REACT_PLUMBING.test(n) && !n.startsWith('_')) comps.push(n);
  }
  return { source, components: dedupe(comps) };
}

/* Vue 3: elements carry their component instance; the line comes from the template stamp. */
type VueInstance = { type?: { __name?: string; name?: string; __file?: string }; parent?: VueInstance | null };
const VUE_PLUMBING = /^(RouterView|RouterLink|Transition|TransitionGroup|BaseTransition|KeepAlive|Teleport|Suspense|NuxtRoot|NuxtPage|NuxtLayout|NuxtLayoutProvider|NuxtPageProvider|RouteProvider|ClientOnly|NuxtErrorBoundary|NuxtLink|Anonymous)$/;

function vueInfo(el: Element): { source?: SourceLoc; components?: string[] } | null {
  let inst: VueInstance | undefined;
  for (let cur: Element | null = el; cur && !inst; cur = cur.parentElement) inst = (cur as unknown as { __vueParentComponent?: VueInstance }).__vueParentComponent;
  if (!inst) return null;
  let source: SourceLoc | undefined;
  if (!source && inst.type?.__file) source = { file: inst.type.__file };
  const comps: string[] = [];
  for (let i: VueInstance | null | undefined = inst; i && comps.length < 6; i = i.parent) {
    const t = i.type ?? {};
    const n = t.__name || t.name || (t.__file ? baseName(t.__file) : '');
    if (n && !VUE_PLUMBING.test(n)) comps.push(n);
  }
  return { source, components: dedupe(comps) };
}

/*
 * Angular (dev mode): when template locations are enabled, template
 * elements carry data-ng-source-location="src/app/x.html@o:12,l:3,c:4" (0-based line/col).
 * Components come from the global `ng` debug API: the one whose template holds the element,
 * then the components it sits in.
 */
type NgComponent = { constructor: { name: string; ɵcmp?: { debugInfo?: { className?: string; filePath?: string; lineNumber?: number } } } };
type NgDebug = { getOwningComponent(el: Element): NgComponent | null; getComponent(el: Element): NgComponent | null };
const ngName = (c: NgComponent) => c.constructor.ɵcmp?.debugInfo?.className || c.constructor.name.replace(/^_+/, '');

function angularInfo(el: Element): { source?: SourceLoc; components?: string[] } | null {
  const ng = (window as unknown as { ng?: NgDebug }).ng;
  const loc = el.closest('[data-ng-source-location]')?.getAttribute('data-ng-source-location');
  const m = loc ? /^(.*)@o:\d+,l:(\d+),c:(\d+)$/.exec(loc) : null;
  let source: SourceLoc | undefined = m ? { file: m[1], line: +m[2] + 1, col: +m[3] + 1 } : undefined;
  if (!ng?.getOwningComponent) return source ? { source } : null;
  const comps: string[] = [];
  const safe = <T>(f: () => T) => { try { return f(); } catch { return null; } };
  const owner = safe(() => ng.getOwningComponent(el));
  if (owner) {
    comps.push(ngName(owner));
    const dbg = owner.constructor.ɵcmp?.debugInfo;
    if (!source && dbg?.filePath) source = { file: dbg.filePath, line: dbg.lineNumber };
  }
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    const host = cur;
    const c = safe(() => ng.getComponent(host));
    if (c) comps.push(ngName(c));
  }
  return source || comps.length ? { source, components: dedupe(comps) } : null;
}

function dedupe(a: string[]): string[] | undefined {
  const out = a.filter((x, i) => x && a.indexOf(x) === i).slice(0, 6);
  return out.length ? out : undefined;
}

// Next.js sets window.next. Above a client element the fibers are mostly Next's router, and Server
// Components never become fibers: they ride along as the _debugInfo of what they rendered (React 19 dev).
const isNext = () => !!(window as unknown as { next?: { version?: string } }).next?.version;

/*
 * Next (D48): up the tree from the element, the client components that own it (wrote the element or
 * the component around it) and every Server Component on the way (page, route-group layouts, root
 * layout), also those that render no element of their own, which the stamps never see.
 */
function nextInfo(el: Element): { source?: SourceLoc; components?: string[] } | null {
  let fiber: Fiber | null = null;
  for (let cur: Element | null = el; cur && !fiber; cur = cur.parentElement) fiber = fiberOf(cur);
  if (!fiber) return null;
  const owners = new Set<unknown>();
  for (let o: Fiber | ServerInfo | null | undefined = fiber._debugOwner; o && !owners.has(o); o = 'return' in o ? o._debugOwner : (o as ServerInfo).owner) owners.add(o);
  const comps: string[] = [];
  const add = (n: string | null | undefined) => { if (n && !REACT_PLUMBING.test(n) && !n.startsWith('_')) comps.push(n); };
  for (let f: Fiber | null = fiber; f && comps.length < 6; f = f.return ?? null) {
    if (owners.has(f) || (f.alternate && owners.has(f.alternate))) add(reactName(f.type));
    for (const d of [...(f._debugInfo ?? [])].reverse()) add((d as ServerInfo).name);
  }
  if (!comps.length) return null;
  return { source: reactInfo(el)?.source, components: dedupe(comps) };
}

export function sourceInfo(el: Element) {
  return (isNext() ? nextInfo(el) : null) ?? reactInfo(el) ?? vueInfo(el) ?? angularInfo(el) ?? svelteInfo(el) ?? astroInfo(el) ?? {};
}

export function editLabel(el: HTMLElement) {
  const roles: Record<string, string> = { region: 'Card', article: 'Card', textbox: 'Field', combobox: 'Menu',
    img: 'Image', listitem: 'Item', contentinfo: 'Footer', complementary: 'Sidebar', p: 'Text', span: 'Text' };
  const role = roleOf(el) ?? el.localName;
  const kind = roles[role] ?? (roleOf(el) ? role[0].toUpperCase() + role.slice(1) : 'Group');
  const heading = el.querySelector<HTMLElement>('h1,h2,h3,h4,h5,h6,[role=heading]');
  const name = nameOf(el) || heading?.innerText || el.innerText;
  return name?.trim() ? `${clip(name, 36)} · ${kind}` : kind;
}

/** The short label shown on hover and in pins: test id, else tag#id.class, plus source. */
export function labelFor(el: Element): string {
  const tid = testIdOf(el);
  let s = el.localName;
  if (tid) s += `[${tid.value}]`;
  else if (el.id && stableId(el.id)) s += `#${el.id}`;
  else {
    const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter(c => c && !c.includes(':') && c.length < 24).slice(0, 2) : [];
    if (cls.length) s += '.' + cls.join('.');
  }
  const src = sourceInfo(el).source;
  if (src) s += `  ·  ${src.file.split(/[\\/]/).pop()}${src.line ? ':' + src.line : ''}`;
  return s;
}

export function describe(el: Element, clickX?: number, clickY?: number, namespacedXPath = false): Target {
  const r = el.getBoundingClientRect();
  const tid = testIdOf(el);
  const info = sourceInfo(el);
  const t: Target = {
    selector: selectorFor(el),
    testid: tid?.value,
    id: el.id && stableId(el.id) ? el.id : undefined,
    xpath: xpathFor(el, namespacedXPath),
    tag: el.localName,
    text: clip((el as HTMLElement).innerText ?? el.textContent, 80) || undefined,
    role: roleOf(el),
    name: nameOf(el),
    html: htmlExcerpt(el),
    source: info.source,
    components: info.components,
    box: [Math.round(r.x + scrollX), Math.round(r.y + scrollY), Math.round(r.width), Math.round(r.height)],
  };
  if (clickX !== undefined && clickY !== undefined && r.width && r.height) {
    t.fx = +((clickX - r.x) / r.width).toFixed(3);
    t.fy = +((clickY - r.y) / r.height).toFixed(3);
  }
  return t;
}

function matchesAnchor(el: Element, target: Target): boolean {
  return (!target.tag || el.localName === target.tag) &&
    (!target.testid || testIdOf(el)?.value === target.testid) &&
    (!target.id || el.id === target.id);
}

const matching = (nodes: Iterable<Element>, target: Target) =>
  [...nodes].filter(el => matchesAnchor(el, target));

function query(selector: string) {
  try { return document.querySelectorAll(selector); } catch { return []; }
}

function identifierSelectors({ testid, id }: Target): string[] {
  if (testid) return TESTID_ATTRS.map(a => `[${a}="${cssEsc(testid)}"]`);
  return id ? [`#${cssEsc(id)}`] : [];
}

function hadUniqueAnchor(target: Target): boolean {
  // A pick only records a bare ID selector when it was unique on the original page.
  return !target.selector || identifierSelectors(target).includes(target.selector);
}

function uniqueAnchor(target: Target): Element | undefined {
  const selectors = identifierSelectors(target);
  if (!selectors.length) return;
  const matches = matching(query(selectors.join(',')), target);
  if (matches.length === 1) return matches[0];
}

type OriginalText = (el: Element, visible?: boolean) => string | undefined;

function previewLabel(el: Element, originalText: OriginalText) {
  return clip(originalText(el, true) ?? (el instanceof HTMLElement ? el.innerText : el.textContent), 80);
}

function resolveLocator(target: Target, knownText: ReadonlySet<string> | undefined,
  excluded: (el: Element) => boolean, originalText: OriginalText, originalName: (el: Element) => string | undefined): Element | undefined {
  const { selector, xpath, tag, text, name } = target;
  const css = selector ? matching(query(selector), target) : [];
  let path: Element | undefined;
  if (xpath) {
    try {
      const node = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
      if (node instanceof Element && matchesAnchor(node, target)) path = node;
    } catch { /* malformed stored locator */ }
  }
  if (css.length > 1 || path && css[0] && path !== css[0]) return;
  const el = css[0] ?? path;
  if (!el || excluded(el)) return;
  const siblings = matching(el.parentElement?.children ?? [], target).filter(other =>
    other !== el && other.localName === (tag ?? el.localName));
  const current = previewLabel(el, originalText);
  if ((name && originalName(el) !== name) || (current !== (text ?? '') && !knownText?.has(current))) return;
  // A replacement that already shows the new text can distinguish itself from an old-text twin.
  // Two matching siblings with no unique ID cannot establish which item survived a replacement.
  if (siblings.some(other =>
    (!name || originalName(other) === name) && previewLabel(other, originalText) === current)) return;
  return el;
}

/** For text mode: the highest element that holds only text and inline markup. */
export function textBlockFor(el: Element): Element | null {
  const inlineOnly = (e: Element) => Array.from(e.children).every(c => {
    const d = getComputedStyle(c).display;
    return d.startsWith('inline') || d === 'contents' || c.localName === 'br';
  });
  let cur: Element | null = el;
  while (cur && !(inlineOnly(cur) && (cur as HTMLElement).innerText?.trim())) cur = cur.parentElement;
  if (!cur || cur === document.body) return null;
  while (cur.parentElement && cur.parentElement !== document.body && inlineOnly(cur.parentElement) &&
         getComputedStyle(cur).display.startsWith('inline')) cur = cur.parentElement;
  return cur;
}

type TargetRef = { target: Target; key: string; readOnlyComment: boolean };

export function createBindings(pageNow: () => string, originalText: OriginalText) {
  let page = pageNow();
  let revision = 0;
  const references = new WeakMap<Note, TargetRef[]>();
  function reference(target: Target, noteId: string, index: number, readOnlyComment = false): TargetRef {
    if (readOnlyComment) return { target, key: noteId, readOnlyComment };
    const { anchorId, selector, xpath, tag, testid, id, text, name } = target;
    // A surviving legacy target can move to a different index during compaction.
    const legacyKey = selector || xpath || testid || id
      ? JSON.stringify([noteId, selector, xpath, tag, testid, id, text, name])
      : `${noteId}:${index}`;
    return { target, key: anchorId ?? legacyKey, readOnlyComment };
  }
  function ref(note: Note, index = 0) {
    let refs = references.get(note);
    if (!refs) {
      const readOnlyComment = note.type === 'comment' && !note.changes?.length;
      const primary = note.target ? [note.target] : [];
      const targets = readOnlyComment ? primary : note.targets ?? primary;
      refs = targets.map((target, i) => reference(target, note.id, i, readOnlyComment));
      references.set(note, refs);
    }
    return refs[index];
  }
  type Binding = {
    el: WeakRef<Element>;
    strong: boolean;
    label: string;
    siblings: WeakSet<Element>;
    siblingLabels: Set<string>;
  };
  const bindings = new Map<string, Binding>();
  const knownText = new Map<string, Set<string>>();
  const commentPins = new Map<string, { el: Element | undefined; at: number }>();
  let commentPinPage = page;
  const originalName = (el: Element) => nameOf(el, label => originalText(label) ?? label.textContent);
  const label = (el: Element) => JSON.stringify([clip(originalText(el) ?? el.textContent, 80), originalName(el)]);
  function syncPage() {
    if (page !== pageNow()) { bindings.clear(); knownText.clear(); page = pageNow(); }
  }
  function rememberSiblings(binding: Binding, el: Element, target: Target) {
    for (const other of el.parentElement?.children ?? []) {
      if (other === el || binding.siblings.has(other)) continue;
      binding.siblings.add(other);
      if (matchesAnchor(other, target)) binding.siblingLabels.add(label(other));
    }
  }
  function bind(key: string, el: Element, target: Target, strong: boolean) {
    const previous = bindings.get(key);
    const binding = { el: new WeakRef(el), strong, label: label(el),
      siblings: previous?.siblings ?? new WeakSet<Element>(), siblingLabels: previous?.siblingLabels ?? new Set<string>() };
    bindings.set(key, binding);
    rememberSiblings(binding, el, target);
  }
  function pick(el: Element, x?: number, y?: number) {
    syncPage();
    const target = describe(el, x, y, true);
    const original = originalText(el, true);
    if (original !== undefined) target.text = clip(original, 80) || undefined;
    target.name = originalName(el);
    target.anchorId = crypto.randomUUID();
    bind(target.anchorId, el, target, uniqueAnchor(target) === el);
    return target;
  }
  // Preserve main's lookup order and displayed-text evidence for comments (docs/DECISIONS.md, D94).
  function resolveComment(t: Target): Element | undefined {
    const textOk = (el: Element) => !t.text || clip((el as HTMLElement).innerText ?? el.textContent, 80).startsWith(t.text.slice(0, 20).replace(/…$/, ''));
    const tagOk = (el: Element | null): el is Element => !!el && (!t.tag || el.localName === t.tag);
    const q = (sel: string) => { try { return document.querySelector(sel); } catch { return null; } };

    if (t.selector) { const el = q(t.selector); if (tagOk(el) && textOk(el)) return el; }
    if (t.testid) { const el = q(identifierSelectors(t).join(',')); if (tagOk(el)) return el; }
    if (t.id) { const el = document.getElementById(t.id); if (tagOk(el)) return el; }
    if (t.xpath) {
      try {
        const el = document.evaluate(t.xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue as Element | null;
        if (tagOk(el) && textOk(el)) return el;
      } catch { /* bad xpath */ }
    }
    if (t.tag && t.text) {
      const list = document.getElementsByTagName(t.tag);
      for (let i = 0; i < list.length && i < 3000; i++) if (textOk(list[i])) return list[i];
    }
    if (t.selector) { const el = q(t.selector); if (tagOk(el)) return el; }
  }
  function resolve(ref: TargetRef | undefined, view?: 'pin') {
    if (!ref) return;
    const { target, key, readOnlyComment } = ref;
    if (readOnlyComment) {
      if (view !== 'pin') return resolveComment(target);
      // Main shares a short locator cache between pins and their outlines. Live queries read afresh.
      const currentPage = pageNow();
      if (commentPinPage !== currentPage) { commentPins.clear(); commentPinPage = currentPage; }
      const cached = commentPins.get(key);
      if (cached && (!cached.el || cached.el.isConnected) && Date.now() - cached.at < 1500) return cached.el;
      const found = resolveComment(target);
      commentPins.set(key, { el: found, at: Date.now() });
      return found;
    }
    syncPage();
    const bound = bindings.get(key);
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
    const found = identified ?? resolveLocator(target, knownText.get(key),
      el => el === cached || !!bound && (bound.siblings.has(el) || bound.siblingLabels.has(label(el))),
      originalText, originalName);
    if (found) bind(key, found, target, found === identified);
    return found;
  }
  function rememberText(n: Note) {
    for (const change of n.changes ?? []) {
      if (change.property !== 'text') continue;
      const key = ref(n, change.target)?.key;
      if (!key) continue;
      if (!knownText.has(key)) knownText.set(key, new Set());
      const texts = knownText.get(key)!;
      texts.add(clip(change.before, 80));
      texts.add(clip(change.after, 80));
    }
  }
  function ingest(notes: Note[]) {
    syncPage();
    revision++;
    knownText.clear();
    for (const note of notes) {
      ref(note);
      rememberText(note);
    }
  }
  return { ingest, ref, reference, resolve, pick, get revision() { return revision; } };
}
