import { translation } from '../shared/changes.ts';

export function withoutTransitions<T>(el: HTMLElement, run: () => T): T {
  const computed = getComputedStyle(el);
  if (computed.transitionProperty === 'none' ||
    !`${computed.transitionDuration},${computed.transitionDelay}`.split(',').some(time => parseFloat(time))) return run();

  const { style } = el;
  const property = 'transition-property';
  const previous = style.getPropertyValue(property), priority = style.getPropertyPriority(property);
  const hadStyle = el.hasAttribute('style');
  style.setProperty(property, 'none', 'important');
  try {
    return run();
  } finally {
    // Commit the edited (or restored) declarations while transitions are still disabled.
    void computed.transitionProperty;
    style.setProperty(property, previous, priority);
    if (!hadStyle && !style.length) el.removeAttribute('style');
  }
}

export function settledStyle(el: HTMLElement, property: string): string {
  const value = getComputedStyle(el).getPropertyValue(property);
  if (typeof CSSTransition !== 'undefined') {
    const transition = el.getAnimations().find(animation =>
      animation instanceof CSSTransition && animation.transitionProperty === property);
    if (transition?.effect instanceof KeyframeEffect) {
      const key = property.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
      const end = transition.effect.getKeyframes().at(-1)?.[key];
      if (typeof end === 'string') return end;
    }
  }
  return value;
}

type Offset = [number, number];
const difference = ([x, y]: Offset, [left, top]: Offset): Offset => [x - left, y - top];
const rounded = (value: number) => +value.toFixed(4);

function measureStable<T>(el: HTMLElement, read: (position: (value: string) => Offset) => T): T | undefined {
  if (!el.getClientRects().length || !CSS.supports('translate', '1px')) return;
  const { style } = el;
  const properties = getComputedStyle(el).display === 'inline' ? ['display', 'translate'] : ['translate'];
  const original = properties.map(property => [property, style.getPropertyValue(property), style.getPropertyPriority(property)] as const);
  const hadStyle = el.hasAttribute('style');
  try {
    return withoutTransitions(el, () => {
      if (properties.includes('display')) style.setProperty('display', 'inline-block', 'important');
      try {
        return read(value => {
          style.setProperty('translate', value, 'important');
          const { x, y } = el.getBoundingClientRect();
          return [x, y];
        });
      } finally {
        for (const [property, value, priority] of original) style.setProperty(property, value, priority);
      }
    });
  } finally {
    if (!hadStyle && !style.length) el.removeAttribute('style');
  }
}

function pixels(value: string): Offset | undefined {
  const [x, y] = translation(value);
  if ([x, y].every(axis => /^-?(?:\d+\.?\d*|\.\d+)px$/.test(axis) || axis === '0'))
    return [parseFloat(x), parseFloat(y)];
}

export function translateTo(x: number, y: number, value: string) {
  const z = translation(value)[2];
  return `${rounded(x)}px ${rounded(y)}px${z === '0px' ? '' : ` ${z}`}`;
}

function projection(el: HTMLElement, value: string) {
  const at = (x: number, y: number) => translateTo(x, y, value);
  return measureStable(el, position => {
    const origin = position(at(0, 0));
    // The two basis vectors also account for a scaled or rotated ancestor.
    const [ax, ay] = difference(position(at(100, 0)), origin);
    const [bx, by] = difference(position(at(0, 100)), origin);
    const det = ax * by - ay * bx;
    if (Math.abs(det) < 0.0001) return;
    const local = (dx: number, dy: number): Offset => [
      100 * (dx * by - dy * bx) / det,
      100 * (dy * ax - dx * ay) / det,
    ];
    const start = pixels(value) ?? local(...difference(position(value), origin));
    return { start, local };
  });
}

export function movementFrom(el: HTMLElement, value: string) {
  const geometry = projection(el, value);
  if (!geometry) return;
  return (dx: number, dy: number) => {
    const [x, y] = geometry.start;
    const [horizontal, vertical] = geometry.local(dx, dy);
    return translateTo(x + horizontal, y + vertical, value);
  };
}

export function resizeFrom(el: HTMLElement, queued: (property: 'width' | 'height') => string | undefined) {
  const geometry = projection(el, settledStyle(el, 'translate'));
  if (!geometry) return [];
  const dimensions = ['width', 'height'] as const;
  const size = () => dimensions.map(property => queued(property) ?? settledStyle(el, property));
  const original = size();
  // Inline elements report auto until measured as inline-block, as in their preview.
  const used = original.every(value => value.endsWith('px')) ? original : measureStable(el, size);
  return dimensions.flatMap((property, axis) => {
    const value = used?.[axis];
    if (!value?.endsWith('px')) return [];
    const before = original[axis], pixels = parseFloat(value);
    return [{
      property, before,
      after(dx: number, dy: number) {
        const change = geometry.local(dx, dy)[axis];
        return change ? `${rounded(Math.max(1, pixels + change))}px` : before;
      },
    }];
  });
}

export function sizeSummary(axis: 'width' | 'height', before: string, after: string, el?: Element) {
  let extra = 0, scale = 1;
  if (el) {
    const style = getComputedStyle(el);
    if (style.boxSizing === 'content-box') {
      const edges = axis === 'width'
        ? [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth]
        : [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth];
      extra = edges.reduce((sum, edge) => sum + parseFloat(edge), 0);
    }
    const used = parseFloat(style[axis]) + extra;
    if (used > 0) scale = el.getBoundingClientRect()[axis] / used;
  }
  const show = (value: string) => value.endsWith('px') ? `${Math.round((parseFloat(value) + extra) * scale)}px` : value;
  return `${show(before)} → ${show(after)}`;
}

export function movementPixels(value: string, el?: HTMLElement) {
  return pixels(value) ?? (el && projection(el, value)?.start.map(rounded));
}

export function movementDistance(before: string, after: string, el?: HTMLElement): Offset | undefined {
  const onScreen = el && CSS.supports('translate', before) && CSS.supports('translate', after) &&
    measureStable(el, position => difference(position(after), position(before)));
  if (onScreen) return onScreen;
  const from = pixels(before), to = pixels(after);
  if (from && to) return difference(to, from);
}
