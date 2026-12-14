import type { Note, Opened, StoredNote, Target } from '../shared/types.ts';
import type { Draft, ViewState } from './context.ts';
import { marksFrom, type Marks } from './marks.ts';
import type { EditStep } from './edit-history.ts';

export type Selection = {
  sketch?: boolean;
  targets: Target[]; marks: Marks; body: string; anchor: [number, number];
  tool?: string;
  menuPosition?: [number, number];
} & (Opened | { id?: never; revision?: never });
export function hasInstruction(draft: Selection) {
  return !!(draft.id || draft.body.trim() || draft.marks.items.length);
}
type SavedSelection = Selection & { suspended?: Selection; url: string };
export type CommentSnapshot = {
  draft: Pick<Draft, 'x' | 'y' | 'pos' | 'whole' | 'origin'>;
  target?: Target;
  body: string;
  screenshot: boolean;
  selection: [number, number, 'forward' | 'backward' | 'none'];
};

function read<T>(key: string): T | undefined {
  try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? undefined; }
  catch { return undefined; }
}
function write(key: string, value: unknown) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; }
}
function remove(key: string) {
  try { sessionStorage.removeItem(key); } catch { /* storage unavailable */ }
}

export function draftStore(ns: string, app: string) {
  const prefix = `${ns}:selection:${app}:`;
  const repliesKey = `${ns}:replies:${app}`;
  const commentKey = `${ns}:comment:${app}`;
  const returnKey = `${ns}:selection-return:${app}`;
  const selections = new Map<string, SavedSelection>();
  const history = new Map<string, EditStep[]>();
  const historyKey = (page: string) => `${ns}:edits:${app}:${page}`;
  const coloursKey = `${ns}:colours:${app}`;
  const recentColours = read<string[]>(coloursKey) ?? [];
  const replies = new Map<string, string>();
  try {
    for (const [id, body] of read<[string, string][]>(repliesKey) ?? []) replies.set(id, body);
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(prefix)) continue;
      const saved = read<SavedSelection>(key);
      const fresh = saved && saved.id === undefined && saved.revision === undefined;
      const revising = saved && typeof saved.id === 'string' && saved.id && typeof saved.revision === 'string' && saved.revision;
      if (saved && typeof saved.body === 'string' && (fresh || revising)) {
        for (const draft of [saved, saved.suspended]) {
          if (draft) draft.marks ??= marksFrom(draft as Selection & Pick<Note, 'regions' | 'drawings'>);
        }
        selections.set(key.slice(prefix.length), saved);
      }
      else remove(key);
    }
  } catch { /* Keep the in-memory drafts when storage is unavailable. */ }
  function saveSelection(page: string, saved: SavedSelection) {
    selections.set(page, saved);
    return write(prefix + page, saved);
  }
  function clearSelection(page: string) {
    const saved = selections.get(page);
    if (saved?.suspended) saveSelection(page, { ...saved.suspended, url: saved.url });
    else { selections.delete(page); remove(prefix + page); }
  }
  const saveReplies = () => write(repliesKey, [...replies]);
  const replyKey = (note: StoredNote) => (note.app ?? '') === app ? note.id : `${note.app ?? ''}:${note.id}`;
  return {
    recentColours,
    rememberColour(hex: string) {
      recentColours.splice(0, recentColours.length, ...new Set([hex, ...recentColours]));
      recentColours.splice(2);
      write(coloursKey, recentColours);
    },
    editSteps(page: string) {
      if (!history.has(page)) history.set(page, read<EditStep[]>(historyKey(page)) ?? []);
      return history.get(page)!;
    },
    saveSteps: (page: string) => write(historyKey(page), history.get(page)),
    viewStore: {
      read: () => read<ViewState>(`${ns}:state`),
      write: (state: ViewState) => write(`${ns}:state`, state),
      revision: () => read<number>(`${ns}:revision`) ?? 0,
      completed: (revision: number) => write(`${ns}:revision`, revision),
    },
    saveReplies,
    reply: (note: StoredNote) => replies.get(replyKey(note)) ?? '',
    setReply(note: StoredNote, body: string) {
      if (body) replies.set(replyKey(note), body);
      else replies.delete(replyKey(note));
      saveReplies();
    },
    reconcile(notes: StoredNote[]) {
      const present = new Set(notes.map(replyKey));
      let changed = false;
      for (const key of replies.keys()) if (!present.has(key)) { replies.delete(key); changed = true; }
      if (changed) saveReplies();
      for (const [route, saved] of selections) {
        if (saved.id && !present.has(saved.id)) clearSelection(route);
      }
    },
    saveComment: (snapshot: CommentSnapshot) => write(commentKey, snapshot),
    takeComment() {
      const snapshot = read<CommentSnapshot>(commentKey);
      if (snapshot) remove(commentKey);
      return snapshot;
    },
    selections: selections as ReadonlyMap<string, SavedSelection>,
    saveSelection, clearSelection,
    returnTo: (page: string) => write(returnKey, page),
    returning(page: string) {
      if (read<string>(returnKey) !== page) return false;
      remove(returnKey);
      return true;
    },
  };
}
export type DraftStore = ReturnType<typeof draftStore>;

/** Per-viewer settings under `<namespace>:` (localStorage). */
export function storage(ns: string) {
  return {
    get: (k: string, d: string) => { try { return localStorage.getItem(`${ns}:${k}`) ?? d; } catch { return d; } },
    set: (k: string, v: string) => { try { localStorage.setItem(`${ns}:${k}`, v); } catch { /* private mode */ } },
  };
}
export type Store = ReturnType<typeof storage>;
