import type { Note, NewNoteRequest, NoteUpdateRequest, NotesResponse, Target } from '../shared/types.ts';
import { API_BASE } from '../shared/types.ts';
import type { OverlayConfig } from './options.ts';

export type StoredNote = Note & { file?: string };

export interface RedlineTransport {
  /** Settings supplied by the local proxy. */
  config(): Promise<Partial<OverlayConfig>>;
  /** All notes; `null` when nothing changed since `version` (an ETag). Throw when unreachable. */
  load(version?: string): Promise<NotesResponse | null>;
  create(req: NewNoteRequest): Promise<StoredNote>;
  update(id: string, patch: NoteUpdateRequest): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  /** The URL an image line in a note (`assets/<id>.png`) is shown from. */
  assetUrl(rel: string): string;
  /** Adds a message to the note's thread (D50). Leave it out and cards show no reply box. */
  message?(id: string, body: string): Promise<unknown>;
  /** An open tab receives live DOM and console queries over this stream. */
  live?(q: LiveQuery, on: LiveHandlers): LiveConnection;
}

/** Where a live page is: its page key, path and title. */
export interface LiveQuery { page: string; path: string; title: string }
export interface LiveAsk { req: string; kind: string; target?: Target }
export interface LiveHandlers { up(on: boolean): void; ask(a: LiveAsk): void }
export interface LiveConnection {
  close(): void;
  reply(req: string, data: unknown): void;
  /** The page moved on (client-side routing). */
  moved(q: LiveQuery): void;
}
export function httpTransport(): RedlineTransport {
  const base = API_BASE;
  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-redline': '1' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.statusText);
    return r.json();
  }
  const assetUrl = (rel: string) => `${base}/assets/${rel.split('/').pop()}`;

  return {
    config: async () => (await fetch(base + '/config')).json(),
    async load(version) {
      const r = await fetch(`${base}/notes`, { headers: version ? { 'if-none-match': `"${version}"` } : {}, cache: 'no-store' });
      if (r.status === 304) return null;
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.statusText);
      return r.json();
    },
    create: req => api('POST', '/notes', req),
    update: (id, patch) => api('PATCH', `/notes/${id}`, patch),
    remove: id => api('DELETE', `/notes/${id}`),
    // A thread reply (D52): a patch that appends to the note's messages.
    message: (id, body) => api('PATCH', `/notes/${id}`, { message: { body } }),
    assetUrl,
    live(q, on) {
        let id = '';
        const es = new EventSource(`${base}/live?${new URLSearchParams({ ...q })}`);
        es.addEventListener('open', () => on.up(true));
        es.addEventListener('hello', e => { id = JSON.parse((e as MessageEvent).data).id; });
        es.addEventListener('ask', e => on.ask(JSON.parse((e as MessageEvent).data)));
        // A server without live pages answers 404: EventSource stops by itself (no retry on a failed open).
        es.addEventListener('error', () => on.up(false));
        const post = (p: string, body: object) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-redline': '1' }, body: JSON.stringify(body) }).catch(() => {});
        return {
          close: () => es.close(),
          reply: (req, data) => void post('/live/reply', { conn: id, req, data }),
          moved: q2 => { if (id) void post('/live/moved', { conn: id, ...q2 }); },
        };
      },

  };
}
