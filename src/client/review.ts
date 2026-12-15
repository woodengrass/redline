import { h } from './dom.ts';
import { disclosure } from './disclosure.ts';
import type { Part } from './context.ts';
import { openNotesForApp } from '../shared/batch.ts';
import { NoteRequestError } from './transport.ts';

export const reviewPart: Part<'review'> = ctx => {
  const connectedTitle = 'Send all open notes from this app';
  const disconnectedTitle = 'Ask the agent to open a review to submit a batch.';
  const status = h('span', { role: 'status' }, 'not connected');
  const progress = h('div', { id: 'redline-progress', class: 'progress-detail', role: 'region', 'aria-label': 'Agent progress' }, status.textContent);
  const detail = disclosure(progress, ctx.life);
  const showProgress = h('button', {
    type: 'button', class: 'progress-toggle', 'aria-label': 'Show full progress', title: 'Show full progress',
  }, status, h('span', { 'aria-hidden': 'true' }, '▴'));
  detail.target(showProgress);
  showProgress.addEventListener('click', () => detail.toggle(showProgress));
  function setStatus(message: string) {
    if (status.textContent === message) return;
    status.textContent = progress.textContent = message;
  }
  const submitButton = (className?: string) => h('button', {
    class: className, title: disconnectedTitle, disabled: true, onclick: () => submit(),
  }, 'Submit batch');
  const toolbarSubmit = submitButton(), panelSubmit = submitButton('btn primary');
  let closing = false;
  const close = h('button', { disabled: true, onclick: () => {
    if (ctx.work.before('endReview')) dialog.showModal();
  } }, ctx.t('closeReview'));
  const details = h('p');
  const cancel = h('button', { class: 'btn', onclick: () => dialog.close() }, 'Cancel');
  const confirm = h('button', { class: 'btn primary', onclick: endReview }, ctx.t('closeReview'));
  const dialog = h('dialog', { class: 'end-review', 'aria-label': 'Close Redline?', oncancel: (e: Event) => {
    if (closing) e.preventDefault();
  } }, h('strong', {}, 'Close Redline?'), details, h('footer', {}, cancel, confirm));
  ctx.ui.append(dialog);
  async function endReview() {
    if (!ctx.work.before('endReview')) { dialog.close(); return; }
    closing = cancel.disabled = confirm.disabled = true;
    try {
      const { origin } = await ctx.transport.review.close();
      ctx.work.returnToApp(origin);
    } catch (error) {
      closing = cancel.disabled = false;
      dialog.close();
      await refresh();
      ctx.toast((error as Error).message, true);
    }
  }
  function renderScope() {
    const notes = openNotesForApp(ctx.savedNotes, ctx.app);
    details.textContent = `This will end the review and delete this app’s completed notes and their assets. ` +
      `We’ll keep ${notes.length} open ${notes.length === 1 ? 'note' : 'notes'} and return you to the app.`;
    const pages = new Set(notes.map(n => n.page)).size;
    const label = notes.length
      ? `Submit ${notes.length} ${notes.length === 1 ? 'note' : 'notes'} · ${pages} ${pages === 1 ? 'page' : 'pages'}`
      : 'Submit batch';
    toolbarSubmit.textContent = panelSubmit.textContent = label;
  }
  function setActionState(connected: boolean, blocked = false) {
    close.disabled = confirm.disabled = closing || !connected || blocked;
    for (const button of [toolbarSubmit, panelSubmit]) {
      button.disabled = !connected || blocked;
      button.title = connected ? connectedTitle : disconnectedTitle;
    }
  }
  const question = h('label');
  const input = h('input', { 'aria-label': 'Answer' });
  let questionId: string | undefined;
  const form = h('form', { class: 'review-question', style: 'display:none', onsubmit: (event: Event) => {
    event.preventDefault();
    if (questionId && form.style.display !== 'none') void post(ctx.transport.review.answer(questionId, input.value));
  } }, question, input, h('button', { type: 'submit' }, 'Send answer'));
  ctx.ui.append(form);
  const submitting = new Set<string>();
  async function submit() {
    if (!ctx.work.before('submit', submit)) return;
    // A new gesture can start before the status response for this click arrives.
    for (const n of openNotesForApp(ctx.savedNotes, ctx.app)) if (n.type === 'edit') submitting.add(n.id);
    try { await post(ctx.transport.review.submit()); }
    finally { submitting.clear(); }
  }
  async function post(request: Promise<unknown>) {
    try { await request; await refresh(); }
    catch (e) {
      if (e instanceof NoteRequestError && e.status === 409) await refresh();
      ctx.toast((e as Error).message, true);
    }
  }
  let requestedStatus = 0, appliedStatus = 0;
  let submitted = new Set<string>();
  async function refresh() {
    const request = ++requestedStatus;
    const data = await ctx.transport.review.status().catch(() => undefined);
    // A refresh after a submit or answer can finish before the outstanding poll.
    if (request < appliedStatus || ctx.life.ended) return;
    appliedStatus = request;
    if (!data) {
      setStatus('not connected');
      setActionState(false);
      return;
    }
    setStatus([data.state, data.message].filter(Boolean).join(': '));
    const edits = new Set(data.submittedEdits);
    if (edits.size !== submitted.size || [...edits].some(id => !submitted.has(id))) {
      submitted = edits;
      ctx.syncEditor(true);
    }
    setActionState(true, data.queued || ['asking', 'answered', 'working', 'finishing', 'closing'].includes(data.state));
    form.style.display = data.question ? '' : 'none';
    if (data.questionId && questionId !== data.questionId) {
      questionId = data.questionId;
      question.textContent = data.question;
      input.value = '';
    }
    ctx.work.reload(data.revision);
  }
  const poll = async () => { await refresh(); if (!ctx.life.ended) setTimeout(poll, 800); };
  void poll();
  return { review: { toolbar: h('span', { class: 'review' }, toolbarSubmit, showProgress, progress), panelSubmit, close, renderScope,
    submitted: id => submitting.has(id) || submitted.has(id) } };
};
