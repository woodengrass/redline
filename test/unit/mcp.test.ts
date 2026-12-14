// `redline mcp` (D22): notes as MCP tools, through a running dev server (any store) or,
// with none running, straight from the markdown.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { runMcp } from '../../src/mcp.ts';
import { createStore } from '../../src/server/store.ts';
import type { Note } from '../../src/shared/types.ts';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

async function tmpRepo() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redline-mcp-'));
  await fs.mkdir(path.join(root, '.git'));
  return root;
}

/** An MCP client over in-memory pipes. */
function client(opts: { root: string }) {
  const input = new PassThrough(), output = new PassThrough();
  const done = runMcp({ ...opts, cwd: opts.root, input, output, version: 'test' });
  const waiting = new Map<number, (m: Record<string, unknown>) => void>();
  const messages: { id?: number; method?: string; params?: unknown }[] = [];
  createInterface({ input: output }).on('line', l => {
    const m = JSON.parse(l);
    messages.push(m);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  let id = 0;
  const send = (message: object) => input.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const rpc = (method: string, params?: unknown) => new Promise<Record<string, unknown>>(res => {
    waiting.set(++id, res);
    send({ id, method, params });
  });
  const call = async (name: string, args: Record<string, unknown> = {}, progressToken?: number) =>
    (await rpc('tools/call', { name, arguments: args, _meta: { progressToken } })).result as {
      content: { type: string; text?: string; data?: string }[]; isError?: boolean;
       structuredContent?: { id?: string; url?: string; notes?: (Note & { revision?: string })[] };
    };
  return { rpc, call, messages, get id() { return id; },
    cancel: (requestId: number) => send({ method: 'notifications/cancelled', params: { requestId } }),
    async close() { input.end(); await done; output.end(); } };
}

test('mcp: handshake and tools; without a dev server it works on the markdown directly', async () => {
  const root = await tmpRepo();
  const store = createStore({ root });
  const a = await store.create({ note: { type: 'comment', page: '/agents', url: 'http://x/agents', body: 'Make Save secondary.', target: { tag: 'button', text: 'Save', source: { file: 'src/A.tsx', line: 4 } } }, screenshot: PNG });
  await store.create({ note: { type: 'text', page: '/', url: 'http://x/', from: 'Old', to: 'New', body: '' } });
  const c = client({ root });
  try {
    const init = (await c.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).result as Record<string, unknown>;
    assert.equal(init.protocolVersion, '2025-06-18');
    assert.deepEqual(init.serverInfo, { name: 'redline', version: 'test' });
    assert.match(String(init.instructions), /list_notes/);
    const tools = ((await c.rpc('tools/list')).result as { tools: { name: string }[] }).tools.map(t => t.name);
    assert.deepEqual(tools, ['list_notes', 'get_note', 'update_note', 'open_review', 'wait_for_batch', 'report_progress', 'ask_user', 'finish_batch', 'close_review', 'check_page', 'page_console', 'note_dom']);

    const list = (await c.call('list_notes')).content[0].text!;
    assert.match(list, /^2 open notes from \.redline\/ \(markdown; no dev server running\):/);
    assert.match(list, new RegExp(`- ${a.id} \\[open\\] Comment · \`button\` “Save” · src/A.tsx:4`));
    assert.match(list, /  - Old\n  \+ New/);
    assert.match((await c.call('list_notes', { page: '/agents' })).content[0].text!, /^1 open note from/);

    const got = (await c.call('get_note', { id: a.id })).content;
    assert.match(got[0].text!, /In \.redline\/pages\/agents\.md:\n\n### \[ \] Comment/);
    assert.match(got[0].text!, /Make Save secondary\./);
    assert.equal(got[1].type, 'image');
    assert.equal(got[1].data, PNG.slice(22));

    const missing = await c.call('update_note', { id: a.id, done: true });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text!, /Pass revision from wait_for_batch or get_note/);
    const revision = /^Revision: ([0-9a-f]+)$/m.exec(got[0].text!)?.[1];
    const upd = await c.call('update_note', { id: a.id, revision, done: true, reply: 'Button is secondary now\n(A.tsx:4).' });
    assert.match(upd.content[0].text!, /\[done\][\s\S]*> Button is secondary now \(A\.tsx:4\)\./);
    assert.match(await fs.readFile(path.join(root, '.redline/pages/agents.md'), 'utf8'), /### \[x\] Comment[\s\S]*> Button is secondary now \(A\.tsx:4\)\./);

    const bad = await c.call('get_note', { id: 'nope' });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text!, /no note with id nope/);
    assert.equal(((await c.rpc('nope/method')).error as { code: number }).code, -32601);
  } finally { await c.close(); }
});

async function liveReview(t: TestContext) {
  const root = await tmpRepo();
  const c = client({ root });
  t.after(async () => { await c.close(); await fs.rm(root, { recursive: true, force: true }); });
  const browser = process.env.BROWSER;
  process.env.BROWSER = 'true';
  const upstream = 'http://127.0.0.1:5199';
  let url: string;
  try {
    const opened = await c.call('open_review', { url: upstream });
    url = opened.structuredContent!.url!;
  } finally {
    if (browser === undefined) delete process.env.BROWSER;
    else process.env.BROWSER = browser;
  }
  const store = createStore({ root });
  const note = await store.create({
    note: { type: 'comment', page: '/', url: upstream, body: 'Use a shorter label.' },
  });
  async function post(route: string, body: object = {}, expected = 200) {
    const response = await fetch(new URL(`/__redline/${route}`, url), {
      method: 'POST', headers: { 'x-redline': '1', 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, expected, text);
    return JSON.parse(text) as Note;
  }
  const status = async () => (await fetch(new URL('/__redline/review', url))).json();
  const batch = async () => {
    const waiting = c.call('wait_for_batch');
    await post('submit');
    const delivered = (await waiting).structuredContent!;
    return { batchId: delivered.id, revision: delivered.notes![0].revision };
  };
  const revise = async (revision?: string) => {
    const response = await fetch(new URL(`/__redline/notes/${note.id}`, url), {
      method: 'PATCH', headers: { 'x-redline': '1' }, body: JSON.stringify({ body: 'Keep the long label.', revision }),
    });
    assert.equal(response.status, 200, await response.text());
  };
  return { c, root, note, post, status, batch, revise, store };
}

test('reviewer close rejects active work, removes only this app’s done records and assets, and survives a gap between waits', async t => {
  const { c, post, store, note, batch, status } = await liveReview(t);
  const create = (app?: string) => store.create({ note: { type: 'sketch', app, page: '/', url: note.url, body: 'Sketch' },
    screenshot: PNG, sketch: '<svg/>' });
  const done = await create(), open = await create(), other = await create('other');
  await store.complete(other.id, other.revision);
  const { batchId } = await batch();
  await c.call('update_note', { id: done.id, revision: done.revision, done: true });
  await post('close', {}, 409);
  await c.call('finish_batch', { batchId, message: 'Ready' });
  await post('close');
  const result = await c.call('wait_for_batch');
  assert.deepEqual(result.structuredContent, { closed: true, message: 'Reviewer closed the review. Stop; do not wait again.' });
  assert.deepEqual(JSON.parse(result.content[0].text!), result.structuredContent);
  await assert.rejects(status, /fetch failed/);
  assert.deepEqual((await store.list()).map(n => n.id).sort(), [note.id, open.id, other.id].sort());
  for (const ext of ['png', 'svg']) {
    assert.equal(await store.asset(`${done.id}.${ext}`), null);
    assert.ok(await store.asset(`${open.id}.${ext}`));
    assert.ok(await store.asset(`${other.id}.${ext}`));
  }
});

test('note creation: retrying an acknowledged POST returns the existing note without duplicating it', async t => {
  const { c, post, store } = await liveReview(t);
  const request = { note: { id: 'redone', type: 'edit', page: '/', url: 'http://localhost/',
    body: 'Replace text', targets: [{ id: 'title' }],
    changes: [{ target: 0, property: 'text', before: 'Old', after: 'New' }] }, screenshot: PNG };
  const first = await post('notes', request, 201);
  await c.call('update_note', { id: 'redone', reply: 'I found the heading.' });

  const retried = await post('notes', request, 201);
  const edits = (await store.list()).filter(n => n.id === 'redone');
  assert.equal(edits.length, 1, 'a lost response must not duplicate the note ID');
  assert.deepEqual(retried, { ...first, reply: 'I found the heading.' });
});

test('note creation: a reused ID with different content conflicts across pages', async t => {
  const { post, store } = await liveReview(t);
  const note = { id: 'reused', type: 'comment', page: '/', url: 'http://localhost/', body: 'Original' };
  await post('notes', { note, screenshot: PNG }, 201);
  await post('notes', { note: { ...note, page: '/other', url: 'http://localhost/other' }, screenshot: PNG }, 409);
  await post('notes', { note: { ...note, body: 'Different' }, screenshot: PNG }, 409);
  await post('notes', { note, screenshot: 'data:image/png;base64,YQ==' }, 409);
  assert.deepEqual((await store.list()).filter(n => n.id === note.id).map(n => n.body), ['Original']);
  assert.equal((await store.asset('reused.png'))?.data.toString('base64'), PNG.slice(22));
});

for (const scenario of ['after finish', 'after restart', 'after the next batch']) {
  test(`mcp: delayed completion ${scenario} leaves the revision open`, { timeout: 4_000 }, async t => {
    const { c, root, note, batch, revise } = await liveReview(t);
    const first = await batch();
    await revise(first.revision);
    const old = { id: note.id, revision: first.revision, done: true, reply: 'Applied the short label.' };
    await c.call('update_note', old);
    await c.call('finish_batch', { batchId: first.batchId, message: 'Done' });
    let agent = c;
    if (scenario === 'after restart') {
      await c.close();
      agent = client({ root });
      t.after(() => agent.close());
    }
    if (scenario === 'after the next batch') await batch();
    const delayed = await agent.call('update_note', old);
    assert.match(delayed.content[0].text!, /\[open\]/);
    assert.match(delayed.content[0].text!, /Applied the short label/);
    assert.match((await agent.call('list_notes')).content[0].text!, /Keep the long label/);
  });
}

test('mcp: finish claims the batch before an overlapping question can interrupt it', { timeout: 4_000 }, async t => {
  const { c, batch, store, status } = await liveReview(t);
  const edit = await store.create({ note: { page: '/', type: 'edit', url: 'http://127.0.0.1:5199', body: '',
    targets: [{ tag: 'button' }], changes: [{ target: 0, property: 'width', before: '100px', after: '150px' }] } });
  const { batchId } = await batch();
  const finishing = c.call('finish_batch', { batchId, message: 'Finished' });
  const asking = c.call('ask_user', { question: 'Which label?' });
  const askId = c.id;
  const result = await finishing;
  if ((await status()).state === 'asking') c.cancel(askId);
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.match((await asking).content[0].text!, /No active batch/);
  assert.equal((await status()).revision, 1);
  assert.equal((await store.list()).find(n => n.id === edit.id)?.previewFinished, true);
});

test('mcp: finish without a batch id tells the agent where to get it', { timeout: 3_000 }, async t => {
  const { c, batch } = await liveReview(t);
  await batch();
  const result = await c.call('finish_batch', { message: 'Finished' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text!, /Pass .*batchId.* from wait_for_batch/);
});

test('mcp: the original wait receives a late submission while other calls still work', { timeout: 3_000 }, async t => {
  const { c, note, post, status } = await liveReview(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const waiting = c.call('wait_for_batch', {}, 0);
  const requestId = c.id;
  assert.match((await c.call('list_notes')).content[0].text!, /Use a shorter label/);
  assert.equal((await status()).state, 'listening');
  t.mock.timers.tick(21_000);
  assert.match((await c.call('list_notes')).content[0].text!, /Use a shorter label/);
  assert.equal(c.messages.some(m => m.id === requestId), false, 'list_notes must return while the original wait is still outstanding');
  const progress = c.messages.find(m => m.method === 'notifications/progress');
  assert.deepEqual(progress?.params, { progressToken: 0, progress: 1 });
  await post('submit');
  assert.equal((await waiting).structuredContent?.notes?.[0].id, note.id);
  t.mock.timers.tick(30_000);
  await c.rpc('ping');
  assert.equal(c.messages.filter(m => m.method === 'notifications/progress').length, 1);
});

test('mcp: a batch submitted between a cancelled wait and its replacement is queued', { timeout: 3_000 }, async t => {
  const { c, note, post, status } = await liveReview(t);
  void c.call('wait_for_batch');
  c.cancel(c.id);
  await c.rpc('ping');
  await post('submit');
  assert.equal((await status()).queued, true);
  assert.equal((await c.call('wait_for_batch')).structuredContent?.notes?.[0].id, note.id);
  assert.equal((await status()).queued, false);
});

test('mcp: cancellation lets the next wait take over immediately', { timeout: 3_000 }, async t => {
  const { c, note, post, status } = await liveReview(t);
  void c.call('wait_for_batch');
  const cancelledId = c.id;
  await c.rpc('ping');
  assert.equal((await status()).state, 'listening');
  c.cancel(cancelledId);
  await c.rpc('ping');
  assert.notEqual((await status()).state, 'listening', 'the page must stop showing a cancelled listener');
  const next = c.call('wait_for_batch');
  await c.rpc('ping');
  await post('submit');
  assert.equal((await next).structuredContent?.notes?.[0].id, note.id);
  assert.equal(c.messages.some(m => m.id === cancelledId), false);
});

test('mcp: cancelling as a queued batch is delivered cannot discard it', { timeout: 3_000 }, async t => {
  const { c, note, post } = await liveReview(t);
  await post('submit');
  const first = c.call('wait_for_batch');
  const firstId = c.id;
  c.cancel(firstId);
  const next = await c.call('wait_for_batch');
  const delivered = c.messages.some(m => m.id === firstId) ? await first : next;
  assert.equal(delivered.structuredContent?.notes?.[0].id, note.id, delivered.content[0].text);
});

test('mcp: a cancelled question keeps an answer received between calls', { timeout: 3_000 }, async t => {
  const { c, post, status } = await liveReview(t);
  await post('submit');
  await c.call('wait_for_batch');
  const question = 'Which label?';
  void c.call('ask_user', { question });
  const cancelledId = c.id;
  c.cancel(cancelledId);
  await c.rpc('ping');
  const open = await status();
  assert.equal(open.question, question);
  void c.call('ask_user', { question });
  const retry = c.id;
  await c.rpc('ping');
  assert.equal((await status()).questionId, open.questionId);
  c.cancel(retry);
  await c.rpc('ping');
  await post('answer', { answer: 'Count', questionId: open.questionId });
  const answered = await status();
  assert.equal(answered.state, 'answered');
  assert.equal(answered.question, '', 'the answer form must not remain visible after answering');
  assert.deepEqual((await c.call('ask_user', { question })).structuredContent, { answer: 'Count' });
  assert.equal(c.messages.some(m => m.id === cancelledId), false);
  assert.equal(c.messages.some(m => m.id === retry), false);
});

test('mcp: a delayed answer cannot satisfy a later question with the same wording', { timeout: 3_000 }, async t => {
  const { c, batch, post, status } = await liveReview(t);
  await batch();
  const question = 'Which label?';
  const first = c.call('ask_user', { question });
  await c.rpc('ping');
  const previous = (await status()).questionId;
  await post('answer', { questionId: previous, answer: 'Count' });
  assert.deepEqual((await first).structuredContent, { answer: 'Count' });
  const second = c.call('ask_user', { question });
  await c.rpc('ping');
  const current = (await status()).questionId;
  await post('answer', { questionId: previous, answer: 'Delayed' }, 409);
  assert.equal(typeof current, 'string');
  assert.notEqual(previous, current);
  assert.equal((await status()).questionId, current);
  await post('answer', { questionId: current, answer: 'Total' });
  assert.deepEqual((await second).structuredContent, { answer: 'Total' });
  await post('answer', { questionId: current, answer: 'Again' }, 409);
});

test('mcp: stdio disconnect closes a blocked review without writing its reply', { timeout: 3_000 }, async t => {
  const { c, status } = await liveReview(t);
  void c.call('wait_for_batch');
  const requestId = c.id;
  await c.rpc('ping');
  assert.equal((await status()).state, 'listening');
  await c.close();
  assert.equal(c.messages.some(m => m.id === requestId), false);
  await assert.rejects(status, /fetch failed/);
});
