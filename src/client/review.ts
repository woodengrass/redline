import { h } from './dom.ts';
import type { Ctx } from './context.ts';

export function reviewControls(ctx: Ctx) {
  const status = h('span', { role: 'status' }, 'not connected');
  const submit = h('button', { title: 'Send all open notes from this app', onclick: () => post('submit', {}) }, 'Submit batch');
  const question = h('label');
  const input = h('input', { 'aria-label': 'Answer' });
  const form = h('form', { class: 'review-question', style: 'display:none', onsubmit: (event: Event) => {
    event.preventDefault(); void post('answer', { answer: input.value });
  } }, question, input, h('button', { type: 'submit' }, 'Send answer'));
  ctx.ui.append(form);
  async function post(route: string, body: object) {
    if (route === 'submit' && ctx.busy) { ctx.toast('Saving the current edit. Submit when it finishes.'); return; }
    try {
      const r = await fetch(`/__redline/${route}`, { method: 'POST', headers: { 'x-redline': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(await r.text());
      await refresh();
    } catch (e) { ctx.toast((e as Error).message, true); }
  }
  async function refresh() {
    try {
      const data = await (await fetch('/__redline/review')).json();
      status.textContent = [data.state, data.message].filter(Boolean).join(': ');
      submit.disabled = !data.connected || data.queued || ['asking', 'answered', 'working'].includes(data.state);
      submit.title = data.connected ? 'Send all open notes from this app' : 'Ask the agent to open a review to submit a batch.';
      form.style.display = data.question ? '' : 'none';
      if (question.textContent !== data.question) { question.textContent = data.question; input.value = ''; }
      if (!ctx.busy && data.revision > Number(sessionStorage.getItem('redline:revision'))) {
        sessionStorage.setItem('redline:revision', String(data.revision)); location.reload();
      }
    } catch { status.textContent = 'not connected'; }
  }
  const poll = async () => { await refresh(); if (!ctx.life.ended) setTimeout(poll, 800); };
  void poll();
  return h('span', { class: 'review' }, submit, status);
}
