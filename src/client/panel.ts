// The notes panel: filters, note cards, batch submission and tab capture.

import type { Change, Note } from '../shared/types.ts';
import type { NoteType } from '../shared/types.ts';
import { isStale, relativeAge, STALE_DAYS } from '../shared/age.ts';
import { equivalent, pickerColour, revisedChanges } from '../shared/changes.ts';
import { clip } from './anchor.ts';
import { startTabCapture, stopTabCapture } from './capture.ts';
import { esc, h, inFrame } from './dom.ts';
import { movementDistance, movementPixels, translateTo } from './movement.ts';
import type { Ctx, Part } from './context.ts';
import type { StoredNote } from '../shared/types.ts';

const TYPE_ICON: Record<NoteType, string> = { comment: '💬', text: 'T', sketch: '✎', edit: '↔' };

function ordinal(index: string) {
  const n = Number(index) + 1;
  const last = n % 100;
  return `${n}${last >= 11 && last <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th')}`;
}

function colourSwatch(value: string) {
  const swatch = h('span', { class: 'colour-swatch', role: 'img', title: value, 'aria-label': value });
  swatch.style.backgroundColor = value;
  return swatch;
}

function summary(c: Change, el?: HTMLElement) {
  switch (c.property) {
    case 'siblingIndex': return [`Move from ${ordinal(c.before)} to ${ordinal(c.after)}`];
    case 'translate': {
      const offset = movementDistance(c.before, c.after, el);
      if (!offset) return ['Move'];
      const [dx, dy] = offset.map(axis => +axis.toFixed(3));
      const distance = [dx && `${dx < 0 ? 'left' : 'right'} ${Math.abs(dx)}px`, dy && `${dy < 0 ? 'up' : 'down'} ${Math.abs(dy)}px`]
        .filter(Boolean).join(', ');
      return [distance ? distance[0].toUpperCase() + distance.slice(1) : 'Move'];
    }
    case 'color': case 'background-color':
      return [c.property === 'color' ? 'Text colour: ' : 'Background colour: ', colourSwatch(c.before), ' → ', colourSwatch(c.after)];
    case 'display': return [c.after === 'none' ? 'Remove element' : 'Show element'];
    case 'width': case 'height': return [`${c.property === 'width' ? 'Width' : 'Height'}: ${c.before} → ${c.after}`];
    case 'text': return [`Text: “${c.before}” → “${c.after}”`];
  }
}

function editValue(form: HTMLElement, c: Change, name: string, el?: HTMLElement): () => string {
  const number = (label: string, value: string) => {
    const field = h('input', { type: 'number', step: 'any', required: true, value: parseFloat(value) || 0 });
    form.append(h('label', {}, `${name ? `${name} · ` : ''}${label} `, field));
    return field;
  };
  if (c.property === 'translate') {
    const offset = movementPixels(c.after, el);
    if (!offset) {
      form.append(h('div', {}, `${name ? `${name} · ` : ''}Movement unavailable on this page`));
      return () => c.after;
    }
    const [x, y] = offset;
    const left = number('Horizontal (px)', String(x)), top = number('Vertical (px)', String(y));
    return () => Number(left.value) === x && Number(top.value) === y
      ? c.after : translateTo(Number(left.value), Number(top.value), c.after);
  }
  if (c.property === 'width' || c.property === 'height' || c.property === 'siblingIndex') {
    const order = c.property === 'siblingIndex';
    const field = number(order ? 'Position' : c.property === 'width' ? 'Width (px)' : 'Height (px)',
      order ? String(Number(c.after) + 1) : c.after);
    field.min = '1';
    if (order) field.step = '1';
    return () => order ? String(Number(field.value) - 1) : `${field.value}px`;
  }
  if (c.property === 'display') {
    const field = h('input', { type: 'checkbox', checked: c.after === 'none' });
    form.append(h('label', {}, field, ` Remove ${name || 'element'}`));
    return () => field.checked ? 'none' : c.before;
  }
  const text = c.property === 'text', hex = pickerColour(c.after);
  const field = h('input', { type: text ? 'text' : 'color', value: text ? c.after : hex });
  const initial = field.value;
  form.append(h('label', {}, `${name ? `${name} · ` : ''}${text ? 'Text' : c.property === 'color' ? 'Text colour' : 'Background colour'} `, field));
  return () => field.value === initial ? c.after : field.value;
}

export const panelPart: Part<'renderPanel' | 'togglePanel' | 'closeZoom' | 'panelDraft' | 'canReloadPanel'> = ctx => {
  const { el, state, config, transport, t } = ctx;
  const panel = el.panel;
  const replyKey = `${ctx.ns}:replies:${ctx.app}`;
  const replyDrafts = new Map<string, string>();
  try { for (const [id, body] of JSON.parse(sessionStorage.getItem(replyKey) ?? '[]')) replyDrafts.set(id, body); } catch { /* storage unavailable */ }
  const sending = new Set<string>();
  let revision: { id: string; form: HTMLFormElement; focus(): void; saving: boolean } | undefined;
  let zoomDialog: HTMLDialogElement | undefined;
  let zoomTrigger: HTMLButtonElement | undefined;
  let refreshAfterZoom = false;
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;

  function saveReplyDrafts() {
    try { sessionStorage.setItem(replyKey, JSON.stringify([...replyDrafts])); } catch { /* keep the in-memory drafts */ }
  }

  function panelDraft() {
    if (revision) return () => { if (!state.panel) togglePanel(true); revision?.focus(); };
    const note = ctx.notes.find(n => replyDrafts.get(n.id)?.trim());
    if (!note) return;
    return () => {
      if (!ctx.pageNotes().includes(note)) state.scope = 'all';
      if (note.done) state.showDone = true;
      togglePanel(true);
      renderPanel();
      panel.querySelector<HTMLElement>(`[data-id="${CSS.escape(note.id)}"] .reply-box`)?.focus();
    };
  }

  function togglePanel(v = !state.panel) {
    if (!v) closeZoom();
    state.panel = v; if (v) state.open = true; ctx.persist(); ctx.renderAll();
  }

  function scrollCardIntoView() {
    requestAnimationFrame(() => panel.querySelector('.card.focus')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  const assetUrl = (rel?: string) => rel ? transport.assetUrl(rel) : '';

  function pencilFocus(n: StoredNote) {
    if (revision?.id !== n.id) return;
    return () => { if (!state.panel) togglePanel(true); revision?.focus(); };
  }

  function goTo(n: StoredNote, here: boolean) {
    if (!here) {
      const url = new URL(n.url, location.href);
      if (!['http:', 'https:'].includes(url.protocol)) return;
      if (revision) {
        if (revision.saving || !window.confirm('Discard your unsaved note revision and open another page?')) {
          revision.focus();
          return;
        }
      }
      location.href = (n.app ?? '') === ctx.app ? location.origin + url.pathname + url.search + url.hash : url.href;
      return;
    }
    const target = ctx.targetOf(n);
    const region = !target && n.regions?.[0];
    if (region) {
      const [x, y, width, height] = region;
      window.scrollTo({ left: Math.max(0, x - (innerWidth - width) / 2), top: Math.max(0, y - (innerHeight - height) / 2), behavior: 'instant' });
      ctx.hideHl();
      Object.assign(el.hl.style, { display: '', left: `${x - scrollX}px`, top: `${y - scrollY}px`,
        width: `${Math.max(8, width)}px`, height: `${Math.max(8, height)}px` });
      el.hl.className = 'hl';
      clearTimeout(highlightTimer);
      highlightTimer = setTimeout(() => { if (!ctx.draft) ctx.hideHl(); }, 1800);
      return;
    }
    if (!target) { ctx.toast(t('elementNotFound'), true); return; }
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => ctx.showHl(target, null), 350);
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => { if (!ctx.draft) ctx.hideHl(); }, 1800);
  }

  function closeZoom() {
    if (!zoomDialog) return false;
    const trigger = zoomTrigger;
    zoomDialog.close(); zoomDialog.remove(); zoomDialog = undefined;
    zoomTrigger = undefined;
    if (refreshAfterZoom) {
      refreshAfterZoom = false;
      renderPanel();
    }
    if (trigger?.isConnected) trigger.focus();
    else {
      const id = trigger?.closest<HTMLElement>('.card')?.dataset.id;
      const thumb = id && panel.querySelector<HTMLButtonElement>(`[data-id="${CSS.escape(id)}"] .shot`);
      (thumb || panel.querySelector<HTMLButtonElement>('header button'))?.focus();
    }
    return true;
  }

  function zoom(src: string, label: string, button: HTMLButtonElement) {
    const close = h('button', { class: 'btn zoom-close', 'aria-label': 'Close screenshot', onclick: closeZoom }, '✕');
    const z = h('dialog', { class: 'zoom', 'aria-label': label,
      onclick: (e: MouseEvent) => { if (e.target === z) closeZoom(); },
    }, h('img', { src, alt: label }), close);
    z.addEventListener('cancel', e => { e.preventDefault(); closeZoom(); });
    zoomDialog = z; zoomTrigger = button;
    ctx.ui.append(z);
    z.showModal();
    close.focus();
  }

  function action(label: string, icon: string, onclick: (e: Event) => void) {
    return h('button', { title: label, 'aria-label': label, onclick }, icon);
  }

  /** ✕ asks "Delete?" first; a second press within 2.5 s deletes. */
  function deleteButton(n: StoredNote) {
    let armed = false;
    return action(t('delete'), '✕', e => {
      const b = e.currentTarget as HTMLButtonElement;
      if (armed) { void ctx.removeNote(n.id, n.revision); return; }
      armed = true; b.textContent = t('deleteConfirm'); b.style.color = '#ff6b85';
      b.setAttribute('aria-label', t('deleteConfirm'));
      setTimeout(() => { armed = false; b.textContent = '✕'; b.style.color = ''; b.setAttribute('aria-label', t('delete')); }, 2500);
    });
  }

  function cardTop(c: () => HTMLElement, n: StoredNote, here: boolean) {
    const tg = n.target;
    const loc = n.whole || !tg ? n.regions?.length ? 'Page region' : t('wholePage')
      : `${tg.tag ?? ''}${tg.text ? ` “${clip(tg.text, 28)}”` : ''}${tg.source ? ` · ${tg.source.file.split('/').pop()}:${tg.source.line ?? ''}` : ''}`;
    return h('div', { class: 'top' },
      h('span', { class: 'num', title: n.type }, String(ctx.numberOf(n))),
      h('span', { class: 'loc', title: tg?.selector ?? '' }, `${TYPE_ICON[n.type]}  ${loc}`),
      h('span', { class: 'acts' },
        here && n.type === 'comment' ? action('Edit selection and drawings', '⌖', () => ctx.editSelection(n)) : null,
        !here || (!n.whole && tg) || n.regions?.length
          ? action(here ? t('showOnPage') : t('openPage'), here ? '◎' : '↗', () => goTo(n, here)) : null,
        action(n.done ? t('reopen') : t('markDone'), n.done ? '↺' : '✓', () => {
          void ctx.updateNote(n.id, { done: !n.done, revision: n.revision });
        }),
        action(t('edit'), '✎', () => editCard(c(), n)),
        deleteButton(n),
      ),
    );
  }


  // A thread (D50): the store's messages, oldest first, under the body.
  function thread(n: StoredNote): HTMLElement[] {
    const msgs = Array.isArray(n.messages) ? n.messages.filter(m => m && typeof m.body === 'string') : [];
    return msgs.map(m => h('div', { class: `msg${m.kind ? ' ' + String(m.kind).replace(/[^\w-]/g, '') : ''}` },
      m.at ? h('div', { class: 'by' }, relativeAge(m.at) ?? m.at) : null,
      m.body));
  }

  function replyBox(n: StoredNote) {
    const ta = h('textarea', { class: 'reply-box', rows: '1', placeholder: t('replyPlaceholder'), disabled: sending.has(n.id) });
    ta.value = replyDrafts.get(n.id) ?? '';
    ta.addEventListener('input', () => {
      if (ta.value) replyDrafts.set(n.id, ta.value); else replyDrafts.delete(n.id);
      saveReplyDrafts();
    });
    const go = async () => {
      const body = ta.value.trim();
      if (!body || sending.has(n.id)) return;
      sending.add(n.id);
      ta.disabled = send.disabled = true;
      const sent = await ctx.sendMessage(n.id, body);
      if (sent) { replyDrafts.delete(n.id); ta.value = ''; saveReplyDrafts(); }
      sending.delete(n.id);
      ta.disabled = send.disabled = false;
      renderPanel();
    };
    const send = h('button', { class: 'btn', disabled: sending.has(n.id), onclick: go }, t('send'));
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void go(); } });
    return h('div', { class: 'reply-row' }, ta, send);
  }

  function cardMeta(n: StoredNote, here: boolean) {
    const age = !n.done && isStale(n.at)
      ? h('span', { class: 'age stale', title: t('staleTitle', { at: n.at, days: STALE_DAYS }) }, `⏱ ${relativeAge(n.at)}`)
      : h('span', { class: 'age', title: n.at }, relativeAge(n.at) ?? n.at);
    const rest = `${n.viewport ? ` · ${n.viewport[0]}×${n.viewport[1]}` : ''}${n.theme ? ` · ${n.theme}` : ''}${here && n.target && !ctx.targetOf(n) ? ' · ' + t('notFoundOnPage') : ''}`;
    return h('div', { class: 'meta' }, age, rest);
  }

  function shot(rel: string, original?: boolean): HTMLElement {
    const src = assetUrl(rel) + `?v=${ctx.version}`;
    const label = original ? 'Original capture' : t('screenshotAlt');
    const button = h('button', { class: 'shot', 'aria-label': original ? 'Enlarge screenshot (original capture)' : 'Enlarge screenshot',
      onclick: () => zoom(src, label, button),
    }, h('img', { src, alt: label, loading: 'lazy' }));
    return h('div', {}, button, original && h('div', { class: 'meta' }, label));
  }

  function card(n: StoredNote, here: boolean): HTMLElement {
    const editor = revision?.id === n.id ? revision : undefined;
    const c: HTMLElement = h('div', { class: `card${n.done ? ' done' : ''}${ctx.focusId === n.id ? ' focus' : ''}`, 'data-id': n.id },
      cardTop(() => c, n, here),
      ...(n.changes ?? []).map(c => h('div', { class: 'diff change-summary' },
        (n.targets?.[c.target]?.name || n.targets?.[c.target]?.text) ? `${clip(n.targets[c.target].name || n.targets[c.target].text!, 28)} · ` : null,
        ...summary(c, c.property === 'translate' && here && n.targets?.[c.target]
          ? ctx.previewTarget(n.targets[c.target], n.id, c.target) : undefined))),
      n.type === 'text' ? h('div', { class: 'diff', html: `<div class="del">${esc(n.from ?? '')}</div><div class="ins">${esc(n.to ?? '')}</div>` }) : null,
      editor ? editor.form : n.body ? h('div', { class: 'body' }, n.body)
        : n.type === 'sketch' ? h('div', { class: 'body muted' }, t('seeSketch')) : null,
      n.screenshot ? shot(n.screenshot, n.screenshotOriginal) : null,
      n.reply ? h('div', { class: 'reply', 'data-who': t('agent') }, n.reply) : null,
      ...thread(n),
      replyBox(n),
      cardMeta(n, here),
    );
    if (editor?.saving) for (const button of c.querySelectorAll<HTMLButtonElement>('.acts button')) button.disabled = true;
    c.addEventListener('mouseenter', () => { const target = here ? ctx.targetOf(n) : null; if (target && !ctx.draft) ctx.showHl(target, null); });
    c.addEventListener('mouseleave', () => { if (!ctx.draft) ctx.hideHl(); });
    return c;
  }

  function editCard(c: HTMLElement, n: StoredNote) {
    if (revision) { revision.focus(); return; }
    const retarget = ctx.visualDraftFocus(n);
    if (retarget) { retarget(); return; }
    const ta = h('textarea', { 'aria-label': 'Note text' });
    ta.value = n.body;
    const form = h('form', { class: 'revise-edit' }, ta);
    const changes = n.previewFinished ? undefined : n.changes;
    const fields = changes?.map(change => {
      const target = n.targets?.[change.target];
      const el = change.property === 'translate' && target && ctx.pageNotes().includes(n)
        ? ctx.previewTarget(target, n.id, change.target) : undefined;
      return editValue(form, change, target?.name || clip(target?.text ?? '', 28), el);
    });
    const save = h('button', { class: 'btn', type: 'submit' }, 'Save changes');
    const cancel = h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel');
    const discard = h('button', { class: 'btn', type: 'button', onclick: () => void saveRevision(true) }, 'Discard edit');
    const confirmation = h('div', { hidden: true },
      h('p', {}, 'All changes are back to their original values. Discard this edit and restore the page? Sent discussion stays in Notes. An unsent reply will be lost if the note is removed.'),
      discard);
    form.append(save, cancel, confirmation);

    const editor = { id: n.id, form, saving: false, focus: () => ta.focus() };
    function close() {
      if (editor.saving) return;
      revision = undefined;
      renderPanel();
      panel.querySelector<HTMLElement>(`[data-id="${CSS.escape(n.id)}"] button[title="${CSS.escape(t('edit'))}"]`)?.focus();
    }

    async function saveRevision(discardEdit = false) {
      if (editor.saving || ctx.busy) return;
      const body = ta.value.trim();
      const afterValues = fields?.map(read => read());
      const revised = afterValues && revisedChanges(changes!, afterValues);
      if (revised && !revised.length && !discardEdit) {
        confirmation.hidden = false;
        discard.focus();
        return;
      }
      const visualChange = revised && (revised.length !== changes!.length ||
        revised.some((change, i) => !equivalent(change.property, change.after, changes![i].after)));
      editor.saving = true;
      ctx.busy = true;
      const controls = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>(
        'input, textarea, button')];
      controls.forEach(control => { control.disabled = true; });
      renderPanel();
      let saved = false;
      try {
        let screenshotData: string | undefined;
        if (n.screenshot && visualChange && revised?.length && !n.done && ctx.pageNotes().some(note => note.id === n.id)) {
          screenshotData = await ctx.captureRevision({ ...n, changes: revised }).catch(() => undefined);
        }
        saved = await ctx.updateNote(n.id, { revision: n.revision, body, afterValues, screenshotData, discardEdit });
        if (saved && discardEdit && !ctx.notes.some(note => note.id === n.id) && replyDrafts.delete(n.id)) saveReplyDrafts();
      } finally {
        editor.saving = false;
        ctx.busy = false;
        controls.forEach(control => { control.disabled = false; });
        if (saved) close(); else { renderPanel(); ta.focus(); }
      }
    }

    form.addEventListener('input', () => { confirmation.hidden = true; });
    form.addEventListener('submit', e => { e.preventDefault(); void saveRevision(); });
    form.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault(); e.stopPropagation(); form.requestSubmit();
      }
    });
    const old = c.querySelector('.body');
    if (old) old.replaceWith(form); else c.querySelector('.top')!.after(form);
    revision = editor;
    ta.focus();
  }

  const visible = (n: Note) => state.showDone || !n.done || revision?.id === n.id;

  function list(): HTMLElement {
    const listEl = h('div', { class: 'list' });
    if (state.scope === 'page') {
      const here = ctx.pageNotes().filter(visible);
      if (!here.length) listEl.append(h('div', { class: 'empty' }, ctx.pageNotes().length ? t('emptyPageDone') : t('emptyPage')));
      for (const n of here) listEl.append(card(n, true));
      return listEl;
    }
    // Grouped by app + page; in a monorepo other apps' notes are listed too (they open in their own app).
    const key = (n: Note) => `${n.app ?? ''}\u0000${n.page}`, mine = `${ctx.app}\u0000${ctx.page}`;
    const groups = [...new Set(ctx.notes.filter(visible).map(key))].sort((a, b) => (a === mine ? -1 : b === mine ? 1 : a.localeCompare(b)));
    if (!groups.length) listEl.append(h('div', { class: 'empty' }, t('emptyAll')));
    for (const g of groups) {
      const [gApp, gPage] = g.split('\u0000');
      const label = (gApp && gApp !== ctx.app ? `${gApp} · ` : '') + gPage;
      listEl.append(h('div', { class: 'group' }, g === mine ? t('thisPageGroup', { label }) : label));
      for (const n of ctx.notes.filter(x => key(x) === g && visible(x))) listEl.append(card(n, g === mine));
    }
    return listEl;
  }

  function filters(): HTMLElement {
    const filter = (change: () => void) => {
      if (revision) { revision.focus(); ctx.toast('Save or cancel your draft before changing filters.', true); return; }
      change(); ctx.persist(); renderPanel();
    };
    const scope = (s: 'page' | 'all', label: string) =>
      h('button', { class: state.scope === s ? 'on' : '', onclick: () => filter(() => { state.scope = s; }) }, label);
    return h('div', { class: 'filters' },
      h('div', { class: 'seg' },
        scope('page', t('thisPage', { n: ctx.pageNotes().filter(n => !n.done).length })),
        scope('all', t('all', { n: ctx.openCount() })),
      ),
      h('label', {}, h('input', { type: 'checkbox', checked: state.showDone, onchange: (e: Event) => {
        const field = e.target as HTMLInputElement;
        filter(() => { state.showDone = field.checked; });
        field.checked = state.showDone;
        ctx.renderPins();
      } }), t('showDone')),
    );
  }


  function footer(): HTMLElement {
    const file = ctx.pageNotes()[0]?.file;
    return h('footer', {},
      h('div', { class: 'file' }, file && state.scope === 'page' ? file : `${config.dir}/INDEX.md`),
      h('div', { class: 'row' }, ctx.review.panelSubmit),
      tabCaptureToggle(),
    );
  }

  // Mobile browsers have no getDisplayMedia.
  function tabCaptureToggle() {
    // In a frame, tab capture would show the whole tab (D60): DOM capture only.
    if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function' || inFrame()) return false;
    const tab = ctx.store.get('tabcapture', '0') === '1';
    return h('label', { title: t('tabCaptureTitle') },
      h('input', { type: 'checkbox', ...(tab ? { checked: true } : {}), onchange: async (e: Event) => {
        const on = (e.target as HTMLInputElement).checked;
        ctx.store.set('tabcapture', on ? '1' : '0');
        if (on) { if (!(await startTabCapture())) { ctx.store.set('tabcapture', '0'); ctx.toast(t('tabCaptureDenied'), true); renderPanel(); } }
        else stopTabCapture();
      } }),
      t('tabCapture'));
  }

  function renderPanel() {
    if (revision) {
      const note = ctx.notes.find(n => n.id === revision?.id);
      if (!note) revision = undefined;
      else if (state.scope === 'page' && !ctx.pageNotes().includes(note)) {
        state.scope = 'all';
        ctx.persist();
      }
    }
    const shown = state.open && state.panel;
    panel.style.display = shown ? '' : 'none';
    if (!shown) { closeZoom(); return; }
    if (zoomDialog) { refreshAfterZoom = true; return; }
    const active = ctx.shadow.activeElement;
    const replyId = active?.matches('.reply-box') ? active.closest<HTMLElement>('.card')?.dataset.id : undefined;
    const field = active instanceof HTMLTextAreaElement ? [active.selectionStart, active.selectionEnd, active.selectionDirection] as const : undefined;
    const scroll = panel.querySelector('.list')?.scrollTop ?? 0;
    panel.replaceChildren(
      h('header', {}, h('h2', {}, t('notes')), h('button', { title: t('closePanel'), onclick: () => togglePanel(false) }, '✕')),
      filters(),
      list(),
      footer(),
    );
    panel.querySelector('.list')!.scrollTop = scroll;
    const focus = replyId
      ? panel.querySelector<HTMLTextAreaElement>(`[data-id="${CSS.escape(replyId)}"] .reply-box`)
      : active instanceof HTMLElement && panel.contains(active) ? active : undefined;
    focus?.focus({ preventScroll: true });
    if (field && focus instanceof HTMLTextAreaElement) focus.setSelectionRange(...field);
    if (ctx.focusId) scrollCardIntoView();
  }

  return { renderPanel, togglePanel, closeZoom, panelDraft, pencilFocus, canReloadPanel: () => !revision && !sending.size };
};
