import { h } from './dom.ts';
import { bgOf, blockText } from './page-dom.ts';
import type { Draft, Part } from './context.ts';

const COPY = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign', 'textTransform',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'color', 'wordSpacing', 'textIndent'] as const;

/** An editor laid exactly over `block`, in its font and colours. */
function editorOver(block: Element, from: string): HTMLElement {
  const r = block.getBoundingClientRect();
  const cs = getComputedStyle(block);
  const ed = h('div', { class: 'ed', contenteditable: 'plaintext-only', spellcheck: 'true' });
  ed.textContent = from;
  for (const k of COPY) (ed.style as unknown as Record<string, string>)[k] = cs[k];
  Object.assign(ed.style, { left: `${r.x}px`, top: `${r.y}px`, minWidth: `${r.width}px`, maxWidth: `${Math.max(r.width, innerWidth - r.x - 8)}px`, minHeight: `${r.height}px`, background: bgOf(block) });
  ed.style.width = cs.display.startsWith('inline') ? 'auto' : `${r.width}px`;
  return ed;
}

function caretAtEnd(ed: HTMLElement) {
  const sel = getSelection(); const range = document.createRange();
  range.selectNodeContents(ed); range.collapse(false); sel?.removeAllRanges(); sel?.addRange(range);
}

export const textPart: Part<'startTextEdit'> = ctx => {
  async function startTextEdit(block: Element) {
    const r = block.getBoundingClientRect();
    const from = blockText(block);
    const pending: Draft = { type: 'text', origin: ctx.work.origin(ctx.page), el: block, x: r.right, y: r.bottom, from };
    ctx.draft = pending;
    ctx.showHl(block, null, 'text');
    const ed = editorOver(block, from);
    ctx.el.popLayer.replaceChildren(ed);
    ctx.draft = { ...pending, editor: ed };
    ctx.renderBar();
    ed.focus();
    caretAtEnd(ed);   // where the user clicked would be nicer

    const commit = () => {
      const to = ed.innerText.replace(/\n$/, '').trim();
      if (to === from) { ctx.cancelDraft(); return; }
      const d = ctx.draft!;
      d.to = to;
      ed.contentEditable = 'false';
      const er = ed.getBoundingClientRect();
      d.x = er.left; d.y = er.bottom;
      ctx.renderPop();
      ctx.el.popLayer.prepend(ed);   // keep the new text showing under the popover
    };
    ed.addEventListener('keydown', e => {
      if (ctx.shield.isEnter(e) && !e.shiftKey) { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); ctx.cancelDraft(); }
    });
    ed.addEventListener('blur', () => setTimeout(() => { if (ctx.draft?.editor === ed && ed.isContentEditable) commit(); }, 120));
  }

  return { startTextEdit };
};
