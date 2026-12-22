import type { Life } from './dom.ts';

const native = typeof HTMLElement.prototype.showPopover === 'function' &&
  typeof HTMLElement.prototype.hidePopover === 'function' &&
  'popoverTargetElement' in HTMLButtonElement.prototype &&
  CSS.supports('selector(:popover-open)');
const triggers = new WeakMap<HTMLElement, HTMLButtonElement>();

export function containsPopover(root: ParentNode) {
  return root.querySelector('[popover]') !== null;
}

export function disclosure(panel: HTMLElement, life: Life) {
  initDisclosure(panel, life);
  return {
    target(button: HTMLButtonElement, enabled = true) { setDisclosureTarget(button, enabled ? panel : null); },
    toggle(button: HTMLButtonElement) { toggleFallbackDisclosure(panel, button); },
    isOpen: () => isDisclosureOpen(panel),
    close: (focus = false) => closeDisclosure(panel, focus),
  };
}

function initDisclosure(panel: HTMLElement, life: Life) {
  if (native) {
    panel.setAttribute('popover', 'auto');
    return;
  }
  panel.hidden = true;
  panel.dataset.disclosureFallback = '';
  life.on(window, 'pointerdown', event => {
    if (panel.hidden) return;
    const path = event.composedPath();
    const trigger = triggers.get(panel);
    if (!path.includes(panel) && (!trigger || !path.includes(trigger))) closeDisclosure(panel);
  }, true);
}

function setDisclosureTarget(button: HTMLButtonElement, panel: HTMLElement | null) {
  if (native) button.popoverTargetElement = panel;
  else if (panel) {
    button.setAttribute('aria-controls', panel.id);
    button.setAttribute('aria-expanded', String(!panel.hidden && triggers.get(panel) === button));
  } else {
    button.removeAttribute('aria-controls');
    button.removeAttribute('aria-expanded');
  }
}

// With native popovers the invoker's default click action handles the toggle.
function toggleFallbackDisclosure(panel: HTMLElement, trigger: HTMLButtonElement) {
  if (native) return;
  const wasOpen = !panel.hidden && triggers.get(panel) === trigger;
  closeOpenDisclosure(trigger.getRootNode() as ShadowRoot);
  if (wasOpen) return;
  triggers.set(panel, trigger);
  trigger.setAttribute('aria-expanded', 'true');
  panel.hidden = false;
  panel.querySelector('button')?.focus({ preventScroll: true });
}

function isDisclosureOpen(panel: HTMLElement) {
  return native ? panel.matches(':popover-open') : !panel.hidden;
}

function closeDisclosure(panel: HTMLElement, focus = false) {
  if (native) panel.hidePopover();
  else {
    panel.hidden = true;
    const trigger = triggers.get(panel);
    if (trigger?.getAttribute('aria-controls') === panel.id) trigger.setAttribute('aria-expanded', 'false');
    if (focus) trigger?.focus({ preventScroll: true });
    triggers.delete(panel);
  }
}

export function closeOpenDisclosure(root: ParentNode, focus = false): boolean {
  const open = root.querySelector<HTMLElement>(native ? '[popover]:popover-open' : '[data-disclosure-fallback]:not([hidden])');
  if (!open) return false;
  closeDisclosure(open, focus);
  return true;
}
