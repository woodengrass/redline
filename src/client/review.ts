import { h } from './dom.ts';
import type { Part } from './context.ts';
import { openNotesForApp } from '../shared/batch.ts';

export const reviewPart: Part<'review'> = ctx => {
  const connectedTitle = 'Send all open notes from this app';
  const disconnectedTitle = 'Ask the agent to open a review to submit a batch.';
  const status = h('span', { role: 'status' }, 'not connected');
  const progress = h('div', { class: 'progress-detail', popover: 'auto', role: 'region', 'aria-label': 'Agent progress' }, status.textContent);
  const showProgress = h('button', {
    type: 'button', class: 'progress-toggle', 'aria-label': 'Show full progress', title: 'Show full progress',
  }, status, h('span', { 'aria-hidden': 'true' }, '▴'));
  showProgress.popoverTargetElement = progress;
  function setStatus(message: string) {
    if (status.textContent === message) return;
    status.textContent = progress.textContent = message;
  }
  const submitButton = (className?: string) => h('button', {
    class: className, title: disconnectedTitle, disabled: true, onclick: () => post('submit', {}),
  }, 'Submit batch');
  const toolbarSubmit = submitButton(), panelSubmit = submitButton('btn primary');
  function renderScope() {
    const notes = openNotesForApp(ctx.notes, ctx.app);
    const pages = new Set(notes.map(n => n.page)).size;
    const label = notes.length
      ? `Submit ${notes.length} ${notes.length === 1 ? 'note' : 'notes'} · ${pages} ${pages === 1 ? 'page' : 'pages'}`
      : 'Submit batch';
    toolbarSubmit.textContent = panelSubmit.textContent = label;
  }
  function setSubmitState(connected: boolean, blocked = false) {
    for (const button of [toolbarSubmit, panelSubmit]) {
      button.disabled = !connected || blocked;
      button.title = connected ? connectedTitle : disconnectedTitle;
    }
  }
  const question = h('label');
  const input = h('input', { 'aria-label': 'Answer' });
  const form = h('form', { class: 'review-question', style: 'display:none', onsubmit: (event: Event) => {
    event.preventDefault(); void post('answer', { answer: input.value });
  } }, question, input, h('button', { type: 'submit' }, 'Send answer'));
  ctx.ui.append(form);
  const visualDraft = () => {
    const workspace = ctx.ui.querySelector('.edit-workspace:not([hidden])');
    const instruction = workspace?.querySelector<HTMLInputElement>('[aria-label="Instruction"]');
    return workspace?.querySelector<HTMLInputElement>('.edit-text') ?? (instruction?.value.trim() ? instruction : null);
  };
  async function post(route: string, body: object) {
    if (route === 'submit') {
      if (ctx.busy) { ctx.toast('Saving the current edit. Submit when it finishes.'); return; }
      const visual = visualDraft();
      const focus = ctx.draftFocus() ?? ctx.panelDraft() ?? (visual && (() => visual.focus()));
      if (focus) { focus(); ctx.toast('Save or cancel your draft before submitting.', true); return; }
    }
    try {
      const r = await fetch(`/__redline/${route}`, { method: 'POST', headers: { 'x-redline': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(await r.text());
      await refresh();
    } catch (e) { ctx.toast((e as Error).message, true); }
  }
  async function refresh() {
    try {
      const response = await fetch('/__redline/review');
      if (!response.ok) throw new Error('Review not connected');
      const data = await response.json();
      setStatus([data.state, data.message].filter(Boolean).join(': '));
      setSubmitState(true, data.queued || ['asking', 'answered', 'working'].includes(data.state));
      form.style.display = data.question ? '' : 'none';
      if (question.textContent !== data.question) { question.textContent = data.question; input.value = ''; }
      if (!ctx.busy && ctx.canReloadPanel() && !visualDraft() &&
        data.revision > Number(sessionStorage.getItem('redline:revision')) && ctx.stashDraft()) {
        sessionStorage.setItem('redline:revision', String(data.revision)); location.reload();
      }
    } catch {
      setStatus('not connected');
      setSubmitState(false);
    }
  }
  const poll = async () => { await refresh(); if (!ctx.life.ended) setTimeout(poll, 800); };
  void poll();
  return { review: { toolbar: h('span', { class: 'review' }, toolbarSubmit, showProgress, progress), panelSubmit, renderScope } };
};
