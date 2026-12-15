import type { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import type { StoredNote } from './shared/types.ts';
import { relativeAge } from './shared/age.ts';
import { headingFor, serializeNote } from './server/format.ts';
import { createStore, type Store } from './server/store.ts';
import { openReview } from './server/handler.ts';
import { LIVE_TOOLS, liveTools } from './server/mcp-tools.ts';
import type { ReviewWait } from './server/review.ts';

export interface Backend {
  /** Where the notes come from, for the agent ("dev server http://…", ".redline/ (markdown)"). */
  label: string;
  list(): Promise<StoredNote[]>;
  agentReply: Store['agentReply'];
  complete: Store['complete'];
  asset(name: string): Promise<{ type: string; data: Buffer } | null>;
}

function fileBackend(store: Store): Backend {
  return {
    label: `${store.dir}/ (markdown; no dev server running)`,
    list: store.list,
    agentReply: store.agentReply,
    complete: store.complete,
    asset: store.asset,
  };
}

/* ---------- tools ---------- */

const TOOLS = [
  {
    name: 'list_notes',
    description: 'List Redline comments, compound annotations, text suggestions and live edits. Apply the snapshot delivered by wait_for_batch.',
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
    description: 'Read a full note and its revision token: source and DOM locators, instruction, ordered before/after changes, region coordinates, drawing geometry, reply and screenshot.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'update_note',
    description: 'Update a note. For done=true pass the revision from wait_for_batch (or get_note outside a batch) and a one-line reply saying what changed and where. If intent is ambiguous in a live review, use ask_user and leave unresolved notes open.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, reply: { type: 'string' }, done: { type: 'boolean' },
        revision: { type: 'string', minLength: 1, description: 'Required with done=true. Echo the revision of the instruction you applied.' } },
      required: ['id'],
      if: { properties: { done: { const: true } }, required: ['done'] },
      then: { required: ['revision'] },
    },
  },
];

const INSTRUCTIONS = 'Redline holds UI feedback on the running app. In a live session wait for a submitted batch before applying changes. Use list_notes to browse saved items and get_note for details '
  + '(look at the screenshot), make the change in the code following the repo\'s conventions, then update_note with done=true, the delivered revision, and a '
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
    const { file, revision, ...note } = n;
    const out: Content[] = [{ type: 'text', text: `In ${file}:\n\n${serializeNote(note).trim()}\n\nRevision: ${revision}` }];
    for (const rel of [n.screenshot]) {
      const a = rel ? await backend.asset(rel.split('/').pop()!) : null;
      if (a) out.push({ type: 'image', data: a.data.toString('base64'), mimeType: a.type });
    }
    return out;
  }
  if (name === 'update_note') {
    const patch: { reply?: string; done?: boolean } = {};
    if (typeof args.reply === 'string') patch.reply = args.reply.replace(/\s*\n\s*/g, ' ').trim();
    if (typeof args.done === 'boolean') patch.done = args.done;
    if (!Object.keys(patch).length) throw new ToolError('give reply and/or done');
    if (patch.done) {
      if (typeof args.revision !== 'string' || !args.revision.trim())
        throw new ToolError('Pass revision from wait_for_batch or get_note when done is true.');
      const result = await backend.complete(id, args.revision, patch.reply);
      if (!result) throw new ToolError(`no note with id ${id}`);
      const detail = result.matched ? '' : 'Completion skipped: that revision is no longer current or was not in the active batch.\n\n';
      return [{ type: 'text', text: detail + summary(result.note) }];
    }
    const n = await backend.agentReply(id, patch.reply, patch.done === false);
    if (!n) throw new ToolError(`no note with id ${id}`);
    return [{ type: 'text', text: summary(n) }];
  }
  throw new ToolError(`unknown tool ${name}`);
}

export class ToolError extends Error {}

/* ---------- JSON-RPC ---------- */

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export type JsonRpcMessage = { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown> };

const jsonContent = (value: unknown): Content[] => [{ type: 'text', text: JSON.stringify(value) }];
const toolFailure = (err: unknown) => ({ content: [{ type: 'text', text: `Error: ${(err as Error).message}` }], isError: true });

/** One JSON-RPC message in, its response out (null for notifications). */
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
        if (name === 'open_review' && extra?.[0]?.type === 'text') return reply({ structuredContent: JSON.parse(extra[0].text), content: extra });
        return reply({ content: extra ?? await callTool(await opts.backend(), name, args) });
      } catch (err) {
        // Tool failures go back as results, so the agent can read and recover.
        return reply(toolFailure(err));
      }
    }
    default:
      if (msg.method?.startsWith('notifications/')) return null;
      return fail(-32601, `method not found: ${msg.method}`);
  }
}

/* ---------- stdio ---------- */

function tool(name: string, description: string, ...fields: string[]) {
  return { name, description, inputSchema: { type: 'object', properties: Object.fromEntries(fields.map(field => [field, { type: 'string' }])), required: fields } };
}

function field(args: Record<string, unknown>, key: string) {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing ${key}`);
  return value;
}

export async function runMcp(opts: { root: string; cwd: string; version?: string; input?: Readable; output?: Writable }) {
  let session: Awaited<ReturnType<typeof openReview>> | undefined;
  let opening = false;
  const store = createStore({ root: opts.root });
  const files = fileBackend(store);
  const extra: ExtraTools = {
    tools: [tool('open_review', 'Open the local dev server with Redline in the browser.', 'url'),
      tool('wait_for_batch', 'Wait for a batch or reviewer close. On closed: true stop; do not wait again. For a batch keep its id for finish_batch and each note revision for update_note. Apply each instruction across its targets, regions and drawings. For changes, use targets[change.target] and implement before → after in source. Retry only on retry or interruption.'),
      tool('report_progress', 'Display a progress message on the page.', 'message'),
      tool('ask_user', 'Show a question and wait for the answer. If this call ends without an answer, retry with the same question.', 'question'),
      tool('finish_batch', 'Show the final result for batchId (the id from wait_for_batch) and refresh the page.', 'batchId', 'message'),
      tool('close_review', 'Stop the proxy and keep the saved notes.'), ...LIVE_TOOLS],
    instructions: 'After open_review call wait_for_batch. On closed: true the reviewer ended the review; stop and do not wait again. Otherwise work on the submitted notes, ask_user for clarification, update_note with the delivered revision for each completed note, then finish_batch with the delivered batchId and wait again.',
    async call(name, args) {
      if (name === 'open_review') {
        if (opening) throw new Error('A review is opening.');
        opening = true;
        try {
          const next = await openReview(field(args, 'url'), opts.root, opts.cwd, store);
          session?.close(); session = next; return jsonContent({ url: next.url });
        } finally { opening = false; }
      }
      if (!session) throw new Error('Call open_review first.');
      switch (name) {
        case 'close_review': session.close(); session = undefined; return jsonContent({ closed: true });
        case 'report_progress': case 'finish_batch': {
          const { review } = session;
          if (name === 'finish_batch') {
            const { batchId } = args;
            if (typeof batchId !== 'string' || !batchId.trim()) throw new ToolError('Pass the batchId from wait_for_batch.');
            await review.finish(batchId, field(args, 'message'));
          } else review.report(field(args, 'message'));
          return jsonContent(review.status());
        }
        default: return liveTools({ ...session, notes: session.store.list }).call(name, args);
      }
    },
  };
  const rl = createInterface({ input: opts.input ?? process.stdin, crlfDelay: Infinity });
  const out = opts.output ?? process.stdout;
  const send = (value: unknown) => { if (out.writable) out.write(JSON.stringify(value) + '\n'); };
  const pending = new Set<Promise<void>>();
  const waits = new Map<number | string, AbortController>();
  const disconnect = () => rl.close();
  out.on('close', disconnect).on('error', disconnect);
  async function serveWait(id: number | string, name: 'wait_for_batch' | 'ask_user', params: JsonRpcMessage['params']) {
    const controller = new AbortController();
    waits.set(id, controller);
    const respond = (result: unknown) => {
      if (!controller.signal.aborted) send({ jsonrpc: '2.0', id, result });
    };
    // Consume the queued result and write its reply in the same turn so a
    // cancellation cannot suppress the reply after the result was consumed.
    const reply = (value: unknown) => respond({ structuredContent: value, content: jsonContent(value) });
    const request: ReviewWait = { signal: controller.signal };
    const progressToken = (params?._meta as { progressToken?: unknown })?.progressToken;
    if (typeof progressToken === 'number' || typeof progressToken === 'string') {
      request.progress = progress => send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress } });
    }
    try {
      if (!session) throw new Error('Call open_review first.');
      if (name === 'wait_for_batch') {
        await session.review.listen(request, reply);
      } else {
        const args = (params?.arguments as Record<string, unknown>) ?? {};
        await session.review.ask(field(args, 'question'), request, reply);
      }
    } catch (err) {
      respond(toolFailure(err));
    } finally {
      waits.delete(id);
    }
  }
  try {
    for await (const line of rl) {
      let msg: JsonRpcMessage;
      try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); continue; }
      if (msg.method === 'notifications/cancelled' && msg.id === undefined) {
        const id = msg.params?.requestId;
        if (typeof id === 'number' || typeof id === 'string') waits.get(id)?.abort();
        continue;
      }
      const id = msg.id;
      const name = msg.params?.name;
      const task = id != null && msg.method === 'tools/call' && (name === 'wait_for_batch' || name === 'ask_user')
        ? serveWait(id, name, msg.params)
        : handleMcpMessage(msg, {
          backend: async () => {
            if (!session) return files;
            const { review } = session;
            return { ...files, complete: (id, revision, reply) => store.complete(id, revision, reply, review.delivered) };
          },
          extra, version: opts.version,
        }).then(r => { if (r) send(r); });
      pending.add(task);
      void task.finally(() => pending.delete(task));
    }
  } finally {
    for (const controller of waits.values()) controller.abort();
    session?.close();
    await Promise.all(pending);
    session?.close();
    out.off('close', disconnect).off('error', disconnect);
  }
}
