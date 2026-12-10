import { randomUUID } from 'node:crypto';
import type { Note } from '../shared/types.ts';

export function reviewSession() {
  let state = 'not connected', message = '', revision = 0;
  let pending: { version: 1; id: string; notes: Note[] } | undefined;
  let answer = '', question = '';
  let wake: (() => void) | undefined;
  function wait() {
    if (wake) throw new Error('Another tool call is already waiting.');
    return new Promise<void>(resolve => {
      const timer = setTimeout(() => wake?.(), 20_000);
      wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
    });
  }
  return {
    status: () => ({ state, message, revision, question, queued: !!pending }),
    submit(notes: Note[]) {
      if (pending || ['working', 'asking'].includes(state)) throw new Error('A batch is already in progress.');
      if (!notes.length) throw new Error('Save a note before submitting.');
      pending = { version: 1, id: randomUUID(), notes };
      wake?.();
    },
    async listen() {
      if (state === 'asking' || state === 'working') throw new Error('Finish the current batch first.');
      state = 'listening'; message = '';
      if (!pending) await wait();
      if (!pending) { state = 'not connected'; return { retry: 'Call wait_for_batch again.' }; }
      const batch = pending; pending = undefined; state = 'working';
      return batch;
    },
    async ask(text: string) {
      if (state !== 'working' && state !== 'asking') throw new Error('No active batch.');
      if (question && text !== question) throw new Error('A different question is still open.');
      state = 'asking'; question = text;
      if (!answer) await wait();
      if (!answer) return { retry: 'Call ask_user again with the same question.' };
      const result = { answer }; answer = ''; question = ''; state = 'working'; return result;
    },
    answer(text: string) {
      if (!question || answer || !text.trim()) throw new Error('No unanswered question or empty answer.');
      answer = text.trim(); wake?.();
    },
    report(text: string, done: boolean) {
      if (state !== 'working') throw new Error('No active batch or a question is still open.');
      message = text;
      if (done) { state = 'done'; revision++; }
    },
    close() { wake?.(); },
  };
}
