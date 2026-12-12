import type { Note } from './types.ts';

export function openNotesForApp<T extends Note>(notes: T[], app: string) {
  return notes.filter(n => !n.done && (n.app ?? '') === app);
}
