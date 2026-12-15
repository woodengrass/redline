import { randomUUID } from 'node:crypto';
import type { StoredNote } from '../shared/types.ts';

export type ReviewWait = { signal?: AbortSignal; progress?: (count: number) => void };
type Batch = { version: 1; id: string; notes: StoredNote[] };
type Retry = { retry: string };
const reviewerClosed = { closed: true, message: 'Reviewer closed the review. Stop; do not wait again.' } as const;

// Return a retry before OpenCode's default 12-hour execution cutoff.
const WAIT_LIMIT_MS = 11 * 60 * 60 * 1000;
const PROGRESS_INTERVAL_MS = 15_000;

export function reviewSession(finishPreviews: (notes: StoredNote[]) => Promise<void>) {
  let state = 'ready', message = '', revision = 0;
  let pending: Batch | undefined;
  let active: Batch | undefined;
  let answer = '';
  let question: { id: string; text: string } | undefined;
  let settle: (() => void) | undefined;
  let closed = false;
  function wait({ signal, progress }: ReviewWait) {
    return new Promise<void>(resolve => {
      const timeout = setTimeout(finish, WAIT_LIMIT_MS);
      let count = 0;
      const heartbeat = progress && setInterval(() => progress(++count), PROGRESS_INTERVAL_MS);
      function finish() {
        clearTimeout(timeout);
        clearInterval(heartbeat);
        signal?.removeEventListener('abort', finish);
        settle = undefined;
        resolve();
      }
      settle = finish;
      signal?.addEventListener('abort', finish, { once: true });
    });
  }
  function assertAvailable() {
    if (settle) throw new Error('Another tool call is already waiting.');
  }
  function assertCanSubmit() {
    if (closed || state === 'closing') throw new Error('The review is closing.');
    if (pending || active) throw new Error('A batch is already in progress.');
  }
  const submittedEdits = () => (pending ?? active)?.notes.filter(n => n.type === 'edit').map(n => n.id) ?? [];
  return {
    submittedEdits,
    status() {
      const visibleState = pending ? 'submitted' : answer ? 'answered' :
        settle && state === 'ready' ? 'listening' : state;
      return { state: visibleState, message, revision, question: answer ? '' : question?.text ?? '',
        questionId: answer ? undefined : question?.id, queued: !!pending, submittedEdits: submittedEdits() };
    },
    assertCanSubmit,
    submit(notes: StoredNote[]) {
      assertCanSubmit();
      if (!notes.length) throw new Error('Save a note before submitting.');
      pending = { version: 1, id: randomUUID(), notes };
      settle?.();
    },
    async closeByReviewer(cleanup: () => Promise<void>) {
      if (pending || active || closed || state === 'closing') return false;
      const previous = state;
      state = 'closing';
      try { await cleanup(); }
      catch (error) { state = previous; throw error; }
      state = 'closed';
      closed = true;
      settle?.();
      return true;
    },
    async listen(request: ReviewWait, reply: (result: Batch | Retry | typeof reviewerClosed) => void) {
      if (active) throw new Error('Finish the current batch first.');
      assertAvailable();
      if (!pending && !closed && !request.signal?.aborted) await wait(request);
      if (state === 'closed') return reply(reviewerClosed);
      if (closed || request.signal?.aborted || !pending) return reply({ retry: 'Call wait_for_batch again.' });
      active = pending; pending = undefined; state = 'working'; message = '';
      reply(active);
    },
    async ask(text: string, request: ReviewWait, reply: (result: { answer: string } | Retry) => void) {
      if (state !== 'working' && state !== 'asking') throw new Error('No active batch.');
      if (question && text !== question.text) throw new Error('A different question is still open.');
      assertAvailable();
      state = 'asking'; question ??= { id: randomUUID(), text };
      if (!answer && !closed && !request.signal?.aborted) await wait(request);
      if (closed || request.signal?.aborted || !answer) return reply({ retry: 'Call ask_user again with the same question.' });
      const result = { answer }; answer = ''; question = undefined; state = 'working';
      reply(result);
    },
    answer(id: unknown, text: string) {
      if (!question || id !== question.id || answer) return false;
      answer = text.trim(); settle?.();
      return true;
    },
    delivered: () => active?.notes,
    report(text: string) {
      if (state !== 'working') throw new Error('No active batch or a question is still open.');
      message = text;
    },
    async finish(id: string, text: string) {
      if (state !== 'working' || !active) throw new Error('No working batch. A question or finish may already be in progress.');
      if (id !== active.id) throw new Error('This batch is no longer active. Pass the id from wait_for_batch as batchId.');
      state = 'finishing';
      try { await finishPreviews(active.notes); }
      catch (error) { state = 'working'; throw error; }
      active = undefined;
      message = text;
      state = 'done';
      revision++;
    },
    close() { closed = true; settle?.(); },
  };
}
