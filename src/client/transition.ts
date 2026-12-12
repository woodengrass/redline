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
