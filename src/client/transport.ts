import type { EditUpdate, NewNoteRequest, NoteCommand, NotesResponse, Opened, RevisionChanges, StoredNote, LiveQueryRequest } from '../shared/types.ts';
import { API_BASE } from '../shared/types.ts';
import type { OverlayConfig } from './options.ts';
import { legacyDrawings } from './sketch.ts';

/** Where a live page is: its page key, path and title. */
export interface LiveQuery { page: string; path: string; title: string }
export type LiveAsk = LiveQueryRequest & { req: string };
export interface LiveHandlers { up(on: boolean): void; ask(a: LiveAsk): void }
export interface LiveConnection {
  close(): void;
  reply(req: string, data: unknown): void;
  /** The page moved on (client-side routing). */
  moved(q: LiveQuery): void;
}

export class NoteRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(API_BASE + path, { method, headers: { 'content-type': 'application/json', 'x-redline': '1' }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) {
    const message = r.headers.get('content-type')?.includes('application/json') ? (await r.json()).error : await r.text();
    throw new NoteRequestError(r.status, message || r.statusText);
  }
  return r.json();
}

type BrowserNoteCommand = Exclude<NoteCommand, { kind: 'reply' }>;

function send(command: BrowserNoteCommand) {
  if (command.kind === 'message') {
    const { id, kind, ...body } = command;
    return api<StoredNote>('PATCH', `/notes/${id}`, body);
  }
  const { id, revision } = command.opened;
  if (command.kind === 'remove') return api<void>('DELETE', `/notes/${id}`, { revision });
  const changes = command.kind === 'setDone' ? { done: command.done } : command.changes;
  return api<StoredNote>('PATCH', `/notes/${id}`, { ...changes, revision });
}

export function noteCommands(run: (command: BrowserNoteCommand, request: () => Promise<StoredNote | void>) => Promise<boolean>) {
  const execute = (command: BrowserNoteCommand) => run(command, () => send(command));
  return {
    setDone: (opened: Opened, done: boolean) => execute({ kind: 'setDone', opened, done }),
    revise: (opened: Opened, changes: RevisionChanges) => execute({ kind: 'revise', opened, changes }),
    remove: (opened: Opened) => execute({ kind: 'remove', opened }),
    message: (id: string, body: string) => execute({ kind: 'message', id, message: { body } }),
  };
}

export const transport = {
  config: async (): Promise<Partial<OverlayConfig>> => (await fetch(API_BASE + '/config')).json(),
  /** All notes, or `null` if their ETag hasn't changed. */
  async load(version?: string): Promise<NotesResponse | null> {
    const r = await fetch(`${API_BASE}/notes`, { headers: version ? { 'if-none-match': `"${version}"` } : {}, cache: 'no-store' });
    if (r.status === 304) return null;
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.statusText);
    const data: NotesResponse = await r.json();
    if (!Array.isArray(data?.notes) || typeof data.version !== 'string' || !data.version || typeof data.root !== 'string')
      throw new Error('Incomplete notes response');
    await Promise.all(data.notes.map(async note => {
      if (note.type !== 'sketch' || note.drawings || !note.sketch) return;
      const asset = await fetch(transport.assetUrl(note.sketch)).catch(() => undefined);
      if (asset?.ok) note.drawings = legacyDrawings(await asset.text(), note.scroll);
    }));
    return data;
  },
  create: (req: NewNoteRequest & { note: { type: 'comment' | 'text' | 'sketch' } }) => api<StoredNote>('POST', '/notes', req),
  createEdit: (req: NewNoteRequest) => api<StoredNote>('POST', '/notes', req),
  updateEdits: (req: EditUpdate) => api<StoredNote[]>('POST', '/edits', req),
  review: {
    status: () => api<{ state: string; message: string; queued: boolean; question: string; questionId?: string; revision: number; submittedEdits: string[] }>('GET', '/review'),
    submit: () => api('POST', '/submit', {}),
    close: () => api<{ origin: string }>('POST', '/close', {}),
    answer: (questionId: string, answer: string) => api('POST', '/answer', { questionId, answer }),
  },
  assetUrl: (rel: string) => `${API_BASE}/assets/${rel.split('/').pop()}`,
  live(q: LiveQuery, on: LiveHandlers): LiveConnection {
    let id = '';
    let latest = q;
    const es = new EventSource(`${API_BASE}/live?${new URLSearchParams({ ...q })}`);
    const post = (p: string, body: object) => fetch(`${API_BASE}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-redline': '1' }, body: JSON.stringify(body) }).catch(() => {});
    const publish = () => { if (id) void post('/live/moved', { conn: id, ...latest }); };
    es.addEventListener('open', () => on.up(true));
    es.addEventListener('hello', e => {
      id = JSON.parse((e as MessageEvent).data).id;
      if (latest !== q) publish();
    });
    es.addEventListener('ask', e => on.ask(JSON.parse((e as MessageEvent).data)));
    es.addEventListener('error', () => on.up(false));
    return {
      close: () => es.close(),
      reply: (req, data) => void post('/live/reply', { conn: id, req, data }),
      moved: q2 => { latest = q2; publish(); },
    };
  },
};
