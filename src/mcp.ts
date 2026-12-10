import type { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import type { Note } from './shared/types.ts';
import { relativeAge } from './shared/age.ts';
import { headingFor, serializeNote } from './server/format.ts';
import { createStore, type NotePatch } from './server/store.ts';
import { openReview } from './server/handler.ts';
import { LIVE_TOOLS, liveTools } from './server/mcp-tools.ts';

type StoredNote = Note & { file?: string };

export interface Backend {
  /** Where the notes come from, for the agent ("dev server http://…", ".redline/ (markdown)"). */
  label: string;
  list(): Promise<StoredNote[]>;
  update(id: string, patch: NotePatch): Promise<Note | null>;
  asset(name: string): Promise<{ type: string; data: Buffer } | null>;
}

export function fileBackend(root: string, dir = '.redline'): Backend {
  const store = createStore({ root, dir });
  return {
    label: `${dir}/ (markdown; no dev server running)`,
    list: () => store.list(),
    update: (id, patch) => store.update(id, patch),
    async asset(name) { const a = await store.asset(name); return a ? { type: a.type, data: Buffer.from(a.data) } : null; },
  };
}

/* ---------- tools ---------- */

const TOOLS = [
  {
    name: 'list_notes',
    description: 'List Redline UI feedback notes (comments, text changes, sketches the reviewer pinned on the running app). Start here; open notes are the work to do.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'done', 'all'], description: 'Default: open' },
        page: { type: 'string', description: 'Only notes for this page path, e.g. /settings' },
        app: { type: 'string', description: 'Monorepos: only notes from this app folder, e.g. apps/web' },
      },
    },
  },
  {
    name: 'get_note',
    description: 'One note in full: where the element is in source (target.source file:line, components), selector/test id/text to find it, the instruction or text diff, the reply, and the screenshot (the target outlined in red; sketches drawn on top).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'update_note',
    description: 'Close or answer a note. After applying it: done=true and a one-line reply saying what changed and where (end with the short commit hash if you committed). If it is ambiguous or conflicts: leave done unset and put your question in reply; the reviewer sees replies live.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, reply: { type: 'string' }, done: { type: 'boolean' } },
      required: ['id'],
    },
  },
];

const INSTRUCTIONS = 'Redline holds UI feedback a reviewer pinned on the running app. list_notes, then get_note for each open one '
  + '(look at the screenshot), make the change in the code following the repo\'s conventions, then update_note with done=true and a '
  + 'one-line reply. Keep to what the note asks; apply notes on the same element oldest first. Text notes show the current and wanted text.';

export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/** Tools a host adds (the dev server's live-page and agent-session tools, D65, D66): listed after the note tools. */
export interface ExtraTools { tools: object[]; instructions?: string; call(name: string, args: Record<string, unknown>): Promise<Content[] | undefined> }

function summary(n: StoredNote): string {
  const where = [n.page, n.app ? `app ${n.app}` : ''].filter(Boolean).join(' · ');
  const lines = [`- ${n.id} [${n.done ? 'done' : 'open'}] ${headingFor(n).replace(/^### \[[ x]\] /, '')}`, `  ${where} · ${relativeAge(n.at) ?? n.at}`];
  if (n.type === 'text') lines.push(`  - ${n.from ?? ''}`, `  + ${n.to ?? ''}`);
  if (n.body) lines.push(...n.body.split('\n').map(l => `  ${l}`));
  if (n.reply) lines.push(`  > ${n.reply}`);
  return lines.join('\n');
}

async function callTool(backend: Backend, name: string, args: Record<string, unknown>): Promise<Content[]> {
  if (name === 'list_notes') {
    const status = (args.status as string) ?? 'open';
    const notes = (await backend.list()).filter(n =>
      (status === 'all' || (status === 'done') === n.done) &&
      (!args.page || n.page === args.page) && (args.app === undefined || (n.app ?? '') === args.app));
    const head = `${notes.length} ${status === 'all' ? '' : status + ' '}note${notes.length === 1 ? '' : 's'} from ${backend.label}`;
    return [{ type: 'text', text: notes.length ? `${head}:\n\n${notes.map(summary).join('\n\n')}` : head + '.' }];
  }
  const id = String(args.id ?? '');
  if (name === 'get_note') {
    const n = (await backend.list()).find(x => x.id === id);
    if (!n) throw new ToolError(`no note with id ${id}`);
    const { file, ...note } = n;
    const out: Content[] = [{ type: 'text', text: `${file ? `In ${file}:\n\n` : ''}${serializeNote(note).trim()}` }];
    for (const rel of [n.screenshot]) {
      const a = rel ? await backend.asset(rel.split('/').pop()!) : null;
      if (a) out.push({ type: 'image', data: a.data.toString('base64'), mimeType: a.type });
    }
    return out;
  }
  if (name === 'update_note') {
    const patch: NotePatch = {};
    if (typeof args.reply === 'string') patch.reply = args.reply.replace(/\s*\n\s*/g, ' ').trim();
    if (typeof args.done === 'boolean') patch.done = args.done;
    if (!Object.keys(patch).length) throw new ToolError('give reply and/or done');
    const n = await backend.update(id, patch);
    if (!n) throw new ToolError(`no note with id ${id}`);
    return [{ type: 'text', text: summary(n) }];
  }
  throw new ToolError(`unknown tool ${name}`);
}

export class ToolError extends Error {}

/* ---------- JSON-RPC ---------- */

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export type JsonRpcMessage = { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown> };

/**
 * One JSON-RPC message in, its response out (null for notifications). Shared by the stdio
 * server below and the dev server's HTTP endpoint (POST /__redline/mcp, handler.ts).
 */
export async function handleMcpMessage(msg: JsonRpcMessage, opts: { backend: () => Promise<Backend>; version?: string; extra?: ExtraTools }): Promise<object | null> {
  const isCall = msg.id !== undefined;
  const reply = (result: unknown) => isCall ? { jsonrpc: '2.0', id: msg.id, result } : null;
  const fail = (code: number, message: string) => isCall ? { jsonrpc: '2.0', id: msg.id, error: { code, message } } : null;
  switch (msg.method) {
    case 'initialize': {
      const asked = String(msg.params?.protocolVersion ?? '');
      return reply({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'redline', version: opts.version ?? '0' },
        instructions: opts.extra?.instructions ? `${INSTRUCTIONS} ${opts.extra.instructions}` : INSTRUCTIONS,
      });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: [...TOOLS, ...(opts.extra?.tools ?? [])] });
    case 'tools/call': {
      const name = String(msg.params?.name ?? '');
      try {
        const args = (msg.params?.arguments as Record<string, unknown>) ?? {};
        const extra = TOOLS.some(t => t.name === name) ? undefined : await opts.extra?.call(name, args);
        if (extra && ['open_review', 'wait_for_batch', 'ask_user'].includes(name) && extra[0]?.type === 'text') return reply({ structuredContent: JSON.parse(extra[0].text), content: extra });
        return reply({ content: extra ?? await callTool(await opts.backend(), name, args) });
      } catch (err) {
        // Tool failures go back as results, so the agent can read and recover.
        return reply({ content: [{ type: 'text', text: `Error: ${(err as Error).message}` }], isError: true });
      }
    }
    default:
      if (msg.method?.startsWith('notifications/')) return null;
      return fail(-32601, `method not found: ${msg.method}`);
  }
}

/* ---------- stdio ---------- */

function tool(name: string, description: string, field?: string) {
  return { name, description, inputSchema: { type: 'object', properties: field ? { [field]: { type: 'string' } } : {}, required: field ? [field] : [] } };
}

export async function runMcp(opts: { root: string; cwd: string; version?: string; input?: Readable; output?: Writable }) {
  let session: Awaited<ReturnType<typeof openReview>> | undefined;
  let opening = false;
  let previewIds: string[] = [];
  const content = (value: unknown): Content[] => [{ type: 'text', text: JSON.stringify(value) }];
  const extra: ExtraTools = {
    tools: [tool('open_review', 'Open the local dev server with Redline in the browser.', 'url'),
      tool('wait_for_batch', 'Receive submitted notes. Apply each instruction across its targets, regions and drawings. For changes, use targets[change.target] and implement before → after in source: text, deletion, movement, size, colour or sibling order. On timeout call again.'),
      tool('report_progress', 'Display a progress message on the page.', 'message'),
      tool('ask_user', 'Show a question and wait for the answer. On timeout repeat the same question.', 'question'),
      tool('finish_batch', 'Show the final result and refresh the page.', 'message'),
      tool('close_review', 'Stop the proxy and keep the saved notes.'), ...LIVE_TOOLS],
    instructions: 'After open_review call wait_for_batch. Work on the submitted notes, ask_user for clarification, update_note for each completed note, then finish_batch.',
    async call(name, args) {
      function field(key: string) { const v = args[key]; if (typeof v !== 'string' || !v.trim()) throw new Error(`Missing ${key}`); return v; }
      if (name === 'open_review') {
        if (opening) throw new Error('A review is opening.');
        opening = true;
        try {
          const next = await openReview(field('url'), opts.root, opts.cwd, true);
          session?.close(); session = next; return content({ url: next.url });
        } finally { opening = false; }
      }
      if (!session) throw new Error('Call open_review first.');
      switch (name) {
        case 'close_review': session.close(); session = undefined; return content({ closed: true });
        case 'wait_for_batch': {
          const batch = await session.review.listen();
          if ('notes' in batch) previewIds = batch.notes.filter(n => n.type === 'edit').map(n => n.id);
          return content(batch);
        }
        case 'ask_user': return content(await session.review.ask(field('question')));
        case 'report_progress': case 'finish_batch': {
          const message = field('message');
          if (name === 'finish_batch' && session.review.status().state === 'working') {
            for (const id of previewIds) await session.store.update(id, { previewFinished: true });
          }
          session.review.report(message, name === 'finish_batch'); return content(session.review.status());
        }
        default: return liveTools({ ...session, notes: session.store.list }).call(name, args);
      }
    },
  };
  const rl = createInterface({ input: opts.input ?? process.stdin, crlfDelay: Infinity });
  const out = opts.output ?? process.stdout;
  const send = (value: unknown) => out.write(JSON.stringify(value) + '\n');
  const pending = new Set<Promise<void>>();
  const files = fileBackend(opts.root);
  try {
    for await (const line of rl) {
      let msg;
      try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); continue; }
      const task = handleMcpMessage(msg, { backend: async () => session ? { ...files, list: session.store.list, update: session.store.update } : files, extra, version: opts.version }).then(r => { if (r) send(r); });
      pending.add(task); void task.finally(() => pending.delete(task));
    }
  } finally { session?.close(); await Promise.all(pending); session?.close(); }
}
