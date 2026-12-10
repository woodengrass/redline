import { randomUUID } from 'node:crypto';
import type { Note } from '../shared/types.ts';

export type ReviewWait = { signal?: AbortSignal; progress?: (count: number) => void };
type Batch = { version: 1; id: string; notes: Note[] };
type Retry = { retry: string };

// Return a retry before OpenCode's default 12-hour execution cutoff.
const WAIT_LIMIT_MS = 11 * 60 * 60 * 1000;
const PROGRESS_INTERVAL_MS = 15_000;

export function reviewSession(connected: boolean) {
  let state = connected ? 'ready' : 'not connected', message = '', revision = 0;
  let pending: Batch | undefined;
  let answer = '', question = '';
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
  return {
    status() {
      const visibleState = pending ? 'submitted' : answer ? 'answered' :
        settle && state !== 'asking' ? 'listening' : state;
      return { state: visibleState, message, revision, question: answer ? '' : question, queued: !!pending };
    },
    submit(notes: Note[]) {
      if (pending || ['working', 'asking'].includes(state)) throw new Error('A batch is already in progress.');
      if (!notes.length) throw new Error('Save a note before submitting.');
      pending = { version: 1, id: randomUUID(), notes };
      settle?.();
    },
    async listen(request: ReviewWait, reply: (result: Batch | Retry) => void) {
      if (state === 'asking' || state === 'working') throw new Error('Finish the current batch first.');
      assertAvailable();
      message = '';
      if (!pending && !closed && !request.signal?.aborted) await wait(request);
      if (closed || request.signal?.aborted || !pending) return reply({ retry: 'Call wait_for_batch again.' });
      const batch = pending; pending = undefined; state = 'working';
      reply(batch);
    },
    async ask(text: string, request: ReviewWait, reply: (result: { answer: string } | Retry) => void) {
      if (state !== 'working' && state !== 'asking') throw new Error('No active batch.');
      if (question && text !== question) throw new Error('A different question is still open.');
      assertAvailable();
      state = 'asking'; question = text;
      if (!answer && !closed && !request.signal?.aborted) await wait(request);
      if (closed || request.signal?.aborted || !answer) return reply({ retry: 'Call ask_user again with the same question.' });
      const result = { answer }; answer = ''; question = ''; state = 'working';
      reply(result);
    },
    answer(text: string) {
      if (!question || answer || !text.trim()) throw new Error('No unanswered question or empty answer.');
      answer = text.trim(); settle?.();
    },
    report(text: string, done: boolean) {
      if (state !== 'working') throw new Error('No active batch or a question is still open.');
      message = text;
      if (done) { state = 'done'; revision++; }
    },
    close() { closed = true; settle?.(); },
  };
}
