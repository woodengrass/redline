import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../../src/server/store.ts';

test('store: concurrent processes retain every acknowledged note on a shared page', { timeout: 15_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'redline-process-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createStore({ root });
  const seed = { type: 'comment', page: '/', url: 'http://localhost/', body: 'existing '.repeat(10_000) } as const;
  await store.create({ note: { ...seed, id: 'seed' } });
  const writer = `
    import { createStore } from ${JSON.stringify(new URL('../../src/server/store.ts', import.meta.url).href)};
    const [root, prefix] = process.argv.slice(1);
    const store = createStore({ root });
    process.send('ready');
    await new Promise(resolve => process.once('message', resolve));
    const ids = await Promise.all(Array.from({ length: 20 }, (_, i) => store.create({
      note: { type: 'comment', page: '/', url: 'http://localhost/', body: prefix, id: prefix + i }
    }).then(note => note.id)));
    process.send(ids, () => process.disconnect());
  `;
  const children = ['left', 'right'].map(prefix => spawn(process.execPath, ['--input-type=module', '-e', writer, root, prefix], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  }));
  t.after(() => { for (const child of children) if (child.exitCode === null) child.kill(); });
  await Promise.all(children.map(child => once(child, 'message')));
  const replies = children.map(async child => {
    const [[ids], [code]] = await Promise.all([once(child, 'message'), once(child, 'exit')]);
    assert.equal(code, 0);
    return ids as string[];
  });
  for (const child of children) child.send('start');
  const acknowledged = (await Promise.all(replies)).flat();
  assert.equal(acknowledged.length, 40);
  assert.deepEqual((await store.list()).map(n => n.id).sort(), ['seed', ...acknowledged].sort());
  assert.match(await readFile(path.join(store.base, 'INDEX.md'), 'utf8'), /\*\*41 open notes\*\*/);
});
