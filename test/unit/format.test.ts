import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pageSlug, parsePage, serializePage } from '../../src/server/format.ts';
import { cleanPatch, createStore, parseCommand } from '../../src/server/store.ts';
import { normaliseSource } from '../../src/server/root.ts';
import type { Note } from '../../src/shared/types.ts';

const base = (o: Partial<Note>): Note => ({
  id: 'abc123', type: 'comment', page: '/agents', url: 'http://localhost/agents', at: '2026-10-13 10:00',
  body: '', reply: '', done: false, ...o,
});

test('round-trips notes through markdown', () => {
  const notes: Note[] = [
    base({ body: 'Make this secondary.\n\nSecond paragraph.', target: { tag: 'button', text: 'Save -- draft', testid: 'save', source: { file: 'src/A.svelte', line: 4 } }, screenshot: '../assets/abc123.png' }),
    base({ id: 'def456', type: 'text', from: 'Old\nline', to: 'New line', body: '', reply: 'Changed in A.svelte', done: true, target: { tag: 'h1', text: 'Old' } }),
    base({ id: 'ghi789', type: 'sketch', whole: true, sketch: '../assets/ghi789.svg', body: '' }),
    base({ id: 'ink789', type: 'sketch', sketch: '../assets/ink789.svg', body: '',
      drawings: [{ t: 'rect', x1: 10, y1: 20, x2: 80, y2: 60, c: '#ffb020' }] }),
    base({ id: 'edit123', type: 'edit', targets: [{ selector: 'h1' }, { selector: 'footer' }],
      body: '\nUse this copy:\n> Quote\n### [ ] A heading\n\\literal\n', reply: '  revised  ',
      changes: [{ target: 1, property: 'text', before: '', after: 'Contact' }], regions: [[1, 2, 30, 40]],
      drawings: [{ t: 'arrow', x1: 10, y1: 20, x2: 50, y2: 35 }] }),
  ];
  const md = serializePage('/agents', 'http://localhost/agents', notes);
  assert.match(md, /wait_for_batch.*closed: true.*do not wait again/i);
  assert.match(md, /### \[ \] Comment · `button` “Save -- draft” · \[data-testid="save"\] · src\/A\.svelte:4/);
  assert.match(md, /```diff\n- Old\n- line\n\+ New line\n```/);
  assert.match(md, /Live edit · 2 elements, 1 region, 1 drawing/);
  assert.match(md, /drawing colour.*annotation/i);
  assert.ok(!md.includes('Save -- draft"'), 'no raw -- inside the html comment');
  const back = parsePage(md);
  assert.deepEqual(back, notes);
});

test('saved notes keep legacy target metadata and their heading', () => {
  const target = { tag: 'h2', text: 'Story', cms: { content: '5', property: 'Heading', node: 'n-1' }, extra: { label: 'a -- b' } };
  const anchor = { ...base({}), target };
  const heading = '### [x] Comment · `h2` “Story” · CMS 5 › Heading';
  const [note] = parsePage(`${heading}\n<!-- redline ${JSON.stringify(anchor)} -->\n\nShorter\n\n> Done.\n`);
  assert.deepEqual(note, { ...anchor, body: 'Shorter', reply: 'Done.', done: true });
  const rewritten = serializePage('/agents', undefined, [note]);
  assert.ok(rewritten.includes(`${heading}\n`));
  assert.deepEqual(parsePage(rewritten), [note]);
});

test('a store rewrite preserves legacy file and revision anchor fields', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redline-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pages = path.join(root, '.redline/pages');
  await fs.mkdir(pages, { recursive: true });
  const file = path.join(pages, 'agents.md');
  const legacy = { file: 'src/Agents.svelte', revision: { source: 7 } };
  const md = `### [ ] Comment · whole page\n<!-- redline ${JSON.stringify({ id: 'abc123', type: 'comment', page: '/agents', ...legacy })} -->\n\nOriginal\n`;
  await fs.writeFile(file, md);
  const store = createStore({ root });
  const [note] = await store.list();
  assert.equal(note.file, '.redline/pages/agents.md');
  assert.equal(typeof note.revision, 'string');
  await store.execute({ kind: 'revise', opened: note, changes: { body: 'Rewritten' } });
  const [rewritten] = parsePage(await fs.readFile(file, 'utf8'));
  assert.equal(rewritten.body, 'Rewritten');
  assert.deepEqual(rewritten, { ...parsePage(md)[0], body: 'Rewritten' });
});

test('a retained screenshot is identified as the original in markdown and round-trips', () => {
  const note = base({ body: 'Revised colour', screenshot: '../assets/abc123.png', screenshotOriginal: true });
  const md = serializePage(note.page, note.url, [note]);
  assert.ok(md.includes('![original capture](../assets/abc123.png)'));
  assert.deepEqual(parsePage(md), [note]);
});

test('retargeting labels a retained screenshot until a fresh capture replaces it', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redline-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = createStore({ root });
  const screenshot = 'data:image/png;base64,YQ==';
  const target = { testid: 'save' };
  const { id, revision } = await store.create({ note: base({ target, targets: [target] }), screenshot });
  const targets = [{ testid: 'delete' }];
  await store.execute({ kind: 'revise', opened: { id, revision }, changes: { targets } });
  assert.equal((await store.list())[0].screenshotOriginal, true);
  await store.execute({ kind: 'revise', opened: (await store.list())[0], changes: { targets, screenshotData: 'data:image/png;base64,Yg==' } });
  assert.equal((await store.list())[0].screenshotOriginal, undefined);
});

test('a fresh screenshot after discard supersedes the original edit image', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redline-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = createStore({ root });
  const { id, revision } = await store.create({ note: base({ type: 'edit', messages: [{ body: 'Keep' }],
    changes: [{ target: 0, property: 'text', before: 'Save', after: 'Send' }] }), screenshot: 'data:image/png;base64,YQ==' });
  const discarded = await store.execute({ kind: 'revise', opened: { id, revision }, changes: { afterValues: ['Save'], discardEdit: true } });
  await store.execute({ kind: 'revise', opened: discarded!, changes: { targets: [{ testid: 'delete' }], screenshotData: 'data:image/png;base64,Yg==' } });
  assert.equal((await store.list())[0].screenshotOriginal, undefined);
});

test('markdown from main preserves literal original capture images in the instruction', () => {
  const body = 'Compare with this:\n![original capture](./before.png)';
  const screenshot = '../assets/abc123.png';
  const md = `### [ ] Comment · whole page\n<!-- redline {"id":"abc123","type":"comment","screenshot":"${screenshot}"} -->\n\n${body}\n\n![screenshot](${screenshot})\n`;
  const [note] = parsePage(md);
  assert.equal(note.body, body);
  assert.deepEqual(parsePage(serializePage('/agents', undefined, [note])), [note]);
});

test('keeps agent edits: ticked box, replies, CRLF', () => {
  const md = serializePage('/x', undefined, [base({ body: 'Fix it' })])
    .replace(/^### \[ \]/m, '### [x]').replace('Fix it\n', 'Fix it\n\n> Done: renamed.\n> Second line.\n').replace(/\n/g, '\r\n');
  const [n] = parsePage(md);
  assert.equal(n.done, true);
  assert.equal(n.body, 'Fix it');
  assert.equal(n.reply, 'Done: renamed.\nSecond line.');
});

test('page slugs', () => {
  assert.equal(pageSlug('/'), 'index');
  assert.equal(pageSlug('/Acme/proj/agents/12'), 'acme-proj-agents-12');
  assert.equal(pageSlug('/da/om-os/#/x'), 'da-om-os-x');
  assert.ok(pageSlug('/' + 'a'.repeat(200)).length <= 80);
});

test('store: create, update keeps concurrent edits, remove cleans up', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redline-'));
  const store = createStore({ root });
  const png = 'data:image/png;base64,' + Buffer.from('fake').toString('base64');
  const a = await store.create({ note: { type: 'comment', page: '/', url: 'u', body: 'One' }, screenshot: png });
  const b = await store.create({ note: { type: 'comment', page: '/', url: 'u', body: 'Two' } });
  const file = path.join(root, '.redline/pages/index.md');
  // an agent closes note a by hand
  const md = await fs.readFile(file, 'utf8');
  await fs.writeFile(file, md.replace(/^### \[ \]/m, '### [x]').replace('One\n', 'One\n\n> fixed\n'));
  await store.execute({ kind: 'revise', opened: b, changes: { body: 'Two, edited' } });
  const all = await store.list();
  assert.equal(all.find(n => n.id === a.id)!.done, true);
  assert.equal(all.find(n => n.id === a.id)!.reply, 'fixed');
  assert.equal(all.find(n => n.id === b.id)!.body, 'Two, edited');
  assert.match(await fs.readFile(path.join(root, '.redline/INDEX.md'), 'utf8'), /\| `\/` \| 1 \| 1 \|/);
  assert.ok(await fs.stat(path.join(root, `.redline/assets/${a.id}.png`)));
  await store.execute({ kind: 'remove', opened: a });
  await assert.rejects(fs.stat(path.join(root, `.redline/assets/${a.id}.png`)));
  await store.execute({ kind: 'remove', opened: all.find(n => n.id === b.id)! });
  await assert.rejects(fs.stat(file));
});

test('store: a message patch appends to the thread; the page sets body and kind only, never the author (D52)', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redline-'));
  const store = createStore({ root });
  const n = await store.create({ note: { type: 'comment', page: '/', url: 'u', body: 'One' } });
  // Cleaning: trimmed body, a short kind word (else "reviewer"), no author or time from the page, empty bodies dropped.
  assert.deepEqual(cleanPatch({ message: { body: '  Bigger please ', author: 'mallory', at: '2000-01-01', kind: 'x y' } }), { message: { body: 'Bigger please', kind: 'reviewer' } });
  assert.deepEqual(cleanPatch({ message: { body: 'ok', kind: 'agent' } }), { message: { body: 'ok', kind: 'agent' } });
  assert.deepEqual(cleanPatch({ message: { body: '   ' } }), {});
  assert.deepEqual(cleanPatch({ message: 'not an object' }), {});
  assert.equal(cleanPatch({ message: { body: 'x'.repeat(5000) } }).message!.body.length, 4000);

  await store.execute(parseCommand(n.id, 'PATCH', { message: { body: 'Bigger please' } }));
  await store.execute(parseCommand(n.id, 'PATCH', { message: { body: 'Done, 20px now', kind: 'agent' }, done: true, revision: n.revision }));
  const [got] = await store.list();
  assert.deepEqual(got.messages!.map(m => [m.body, m.kind]), [['Bigger please', 'reviewer'], ['Done, 20px now', 'agent']]);
  assert.match(got.messages![0].at!, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);   // stamped by the store
  assert.equal(got.done, true);
  // In the anchor JSON: the markdown round-trips and the heading/reply lines are unchanged.
  const md = await fs.readFile(path.join(root, '.redline/pages/index.md'), 'utf8');
  assert.equal(parsePage(md)[0].messages!.length, 2);
  assert.match(md, /^### \[x\] /m);
});

test('store: reads always see all the notes during a page rewrite', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redline-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = createStore({ root });
  const notes = [];
  for (const id of ['first', 'second', 'third']) {
    notes.push(await store.create({ note: base({ id, body: id.repeat(32_000) }) }));
  }
  const counts: number[] = [];
  for (let i = 0; i < 30; i++) {
    await Promise.all([
      store.execute({ kind: 'reply', id: notes[0].id, reply: `Progress ${i}` }),
      (async () => { for (let j = 0; j < 6; j++) counts.push((await store.list()).length); })(),
    ]);
  }
  assert.deepEqual([...new Set(counts)], [3]);
});

test('source paths are repo-relative even when root is reached through a link', async () => {
  // Frameworks may report the canonical path while root came from cwd through a symlink/junction
  // (macOS /var → /private/var, Windows 8.3 short names). Used to give ../../../<abs path>.
  const realRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'redline-src-'));
  const linkRoot = realRoot + '-link';
  await fs.mkdir(path.join(realRoot, 'src/pages'), { recursive: true });
  await fs.writeFile(path.join(realRoot, 'src/pages/index.astro'), '');
  await fs.symlink(realRoot, linkRoot, 'junction');
  try {
    const abs = path.join(realRoot, 'src/pages/index.astro');
    assert.equal(normaliseSource(abs, linkRoot, linkRoot), 'src/pages/index.astro');
    assert.equal(normaliseSource(path.join(linkRoot, 'src/pages/index.astro'), realRoot, realRoot), 'src/pages/index.astro');
    assert.equal(normaliseSource('src/pages/index.astro', linkRoot, linkRoot), 'src/pages/index.astro');
  } finally {
    await fs.rm(linkRoot, { recursive: true, force: true });
    await fs.rm(realRoot, { recursive: true, force: true });
  }
});
