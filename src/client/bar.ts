// The launcher button, the toolbar, the hover highlight, and the panel's footprint.

import { esc, h } from './dom.ts';
import { closeOpenDisclosure } from './disclosure.ts';
import { ICON, type Mode, type Part } from './context.ts';

export const barPart: Part<'renderBar' | 'renderLauncher' | 'syncPanel' | 'panelState' | 'showHl' | 'hideHl'> = ctx => {
  const { el, ui, config, state } = ctx;
  function renderLauncher() {
    el.launcher.style.display = !state.open && config.launcher ? '' : 'none';
    ctx.placeLauncher();
    for (const c of el.launcher.querySelectorAll('.badge, .dots, .ring')) c.remove();
    const open = ctx.pageNotes().filter(n => !n.done).length;
    if (open) el.launcher.append(h('span', { class: 'badge' }, String(open)));
  }

  function renderBar() {
    closeOpenDisclosure(el.bar);
    el.bar.style.display = state.open && state.mode !== 'sketch' ? '' : 'none';
    if (!state.open) return;
    const { t } = ctx;
    const brand = h('div', { class: config.draggable ? 'brand grab' : 'brand', title: config.draggable ? t('dragBar') : undefined, html: ICON + `<span>${esc(t('brand'))}</span>` });
    // No hint line: the buttons show their keys, and the extras live in the tooltips (D18).
    const btn = (m: Mode, label: string, key: string, how: string) =>
      h('button', { class: state.mode === m ? 'on' : '', title: `${label} (${key}): ${how}`, onclick: () => ctx.setMode(m) }, label, h('kbd', {}, key));
    el.bar.replaceChildren(
      h('div', { class: 'bar-modes' },
        brand,
        h('div', { class: 'sep' }),
        btn('edit', 'Edit', 'E', 'Select, annotate or change the page'),
        ...(state.mode === 'edit' ? [] : [
          btn('comment', t('comment'), 'C', t('commentHow')),
          btn('text', t('text'), 'T', t('textHow')),
          btn('sketch', t('sketch'), 'S', t('sketchHow')),
        ])),
      h('div', { class: 'bar-actions' },
        ctx.review.toolbar,
        h('div', { class: 'sep' }),
        h('button', { class: state.panel ? 'on' : '', title: t('notesTitle'), onclick: () => ctx.togglePanel() }, t('notes'), h('span', { class: 'count' }, String(ctx.openCount()))),
        h('button', { 'aria-label': 'Close toolbar', title: t('close', { hotkey: config.hotkey }), onclick: () => ctx.setOpen(false) }, '✕')),
    );
  }

  function panelState() {
    const open = state.open && state.panel;
    return { open, width: open ? Math.round(el.panel.getBoundingClientRect().width) : 0 };
  }
  function syncPanel() {
    const s = panelState();
    // A panel that fills (nearly) the whole width, as on phones, leaves nothing to move beside.
    ui.style.setProperty('--panel-w', s.open && s.width < innerWidth - 240 ? `${s.width}px` : '0px');
  }

  function showHl(target: Element, label: string | null, cls = '') {
    const r = target.getBoundingClientRect();
    Object.assign(el.hl.style, { display: '', left: `${r.x - 2}px`, top: `${r.y - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` });
    el.hl.className = 'hl ' + cls;
    if (!label) { el.hlLabel.style.display = 'none'; return; }
    el.hlLabel.textContent = label;
    el.hlLabel.style.display = '';
    const above = r.y > 26;
    el.hlLabel.style.left = `${Math.max(4, Math.min(r.x - 2, innerWidth - 300))}px`;
    el.hlLabel.style.top = above ? `${r.y - 24}px` : `${r.bottom + 4}px`;
  }
  function hideHl() { el.hl.style.display = 'none'; el.hlLabel.style.display = 'none'; }

  return { renderBar, renderLauncher, syncPanel, panelState, showHl, hideHl };
};
