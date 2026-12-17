import { COLORS } from './sketch.ts';
import { h, isTyping } from './dom.ts';
import { ICON, type Ctx } from './context.ts';
import type { StringKey } from './strings.ts';
import type { Marks } from './marks.ts';

const tools = ['Box', 'Arrow', 'Pen', 'Label', 'Line'] as const;
type DrawingTool = typeof tools[number];

export function drawingPalette(ctx: Ctx, actions: {
  choose(tool: DrawingTool): void; history(redo: boolean): void;
  clear(): void; cancel(): void; done(): void; focus(): void;
}) {
  const { t } = ctx;
  const names = [t('box'), t('arrow'), t('pen'), t('sketchText'), '╱ Line'];
  const colourName = (name: string) => t(`color${name}` as StringKey);
  const saved = ctx.store.get('sketchColor', COLORS[0].c);
  let color = COLORS.find(x => x.c === saved) ?? COLORS[0];
  const bar = h('div', { class: 'tools', role: 'group', 'aria-label': 'Drawing tools' });
  const swatch = h('button', { class: 'sw current', 'aria-expanded': 'false', onclick: () => fold(!palette.isConnected) });
  const colors = h('span', { class: 'colors' }, swatch);
  const palette = h('span', { class: 'palette', role: 'radiogroup', 'aria-label': t('colour') });
  function fold(open = false) {
    swatch.setAttribute('aria-expanded', String(open));
    if (!open) { palette.remove(); return; }
    palette.replaceChildren(...COLORS.map(x => h('button', {
      class: 'sw' + (color === x ? ' on' : ''), role: 'radio', 'aria-checked': String(color === x),
      title: colourName(x.name), 'aria-label': colourName(x.name), style: `--c:${x.c}`, onclick: () => setColor(x),
    })));
    colors.append(palette);
    const r = colors.getBoundingClientRect(), w = palette.offsetWidth;
    const left = r.left + r.width / 2 - w / 2;
    palette.style.marginLeft = `${Math.max(8 - left, Math.min(0, innerWidth - 8 - left - w))}px`;
  }
  function showColor() {
    swatch.style.setProperty('--c', color.c);
    swatch.title = t('colourTitle', { name: colourName(color.name) });
    swatch.setAttribute('aria-label', `${t('colour')}: ${colourName(color.name)}`);
  }
  showColor();
  function setColor(next: typeof color) {
    color = next;
    ctx.store.set('sketchColor', color.c);
    showColor(); fold(); actions.focus();
  }
  function render(tool: string, marks: Marks, quick: boolean) {
    if (!bar.isConnected) ctx.ui.insertBefore(bar, ctx.el.bar);
    bar.replaceChildren(
      ...ctx.config.draggable ? [h('div', { class: 'brand grab', title: t('dragBar'), html: ICON })] : [],
      ...tools.map((name, i) => h('button', { class: tool === name ? 'on' : '', 'aria-pressed': String(tool === name),
        onclick: () => actions.choose(name) }, names[i], h('kbd', {}, String(i + 1)))),
      colors,
      h('button', { title: t('undoTitle'), onclick: () => actions.history(false), disabled: !marks.undo.length }, t('undo')),
      h('button', { title: 'Redo (Ctrl/Cmd+Shift+Z)', onclick: () => actions.history(true), disabled: !marks.redo.length }, '↷ Redo'),
      ...quick ? [
        h('button', { onclick: actions.clear, disabled: !marks.items.length }, t('clear')),
        h('button', { title: t('cancelTitle'), onclick: actions.cancel }, t('cancel')),
        h('button', { class: 'done', onclick: actions.done }, t('done'), h('kbd', {}, '↵')),
      ] : [],
    );
    ctx.placeTools();
  }
  function key(e: KeyboardEvent) {
    if (isTyping(e, ctx.shadow) || e.altKey) return false;
    const name = tools[Number(e.key) - 1];
    const k = e.key.toLowerCase();
    if (!bar.isConnected && !(name && ctx.state.mode === 'edit' && !e.ctrlKey && !e.metaKey)) return false;
    if (e.ctrlKey || e.metaKey) {
      if (k !== 'z' && k !== 'y') return false;
      actions.history(e.shiftKey || k === 'y');
    } else if (name) actions.choose(name);
    else if (k === 'c') setColor(COLORS[(COLORS.indexOf(color) + (e.shiftKey ? COLORS.length - 1 : 1)) % COLORS.length]);
    else if (k === 'escape' && palette.isConnected) fold();
    else if (k === 'escape' && ctx.state.mode === 'sketch') actions.cancel();
    else if (ctx.shield.isEnter(e) && ctx.state.mode === 'sketch') actions.done();
    else if (k !== ' ' || ctx.shadow.activeElement?.matches('button')) return false;
    e.preventDefault(); e.stopImmediatePropagation();
    return true;
  }
  return { render, key, fold, bar, close() { fold(); bar.remove(); },
    ink: () => color === COLORS[0] ? {} : { c: color.c } };
}
