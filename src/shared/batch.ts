import type { Note } from './types.ts';

export function openNotesForApp(notes: Note[], app: string) {
  return notes.filter(n => !n.done && (n.app ?? '') === app);
}
