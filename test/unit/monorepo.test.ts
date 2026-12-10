// Monorepos (D17): one .redline/ at the repo root, notes tagged with the app that wrote them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, existsSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { appOf, findRoot } from '../../src/server/root.ts';

import { pageFile, parsePage, serializePage } from '../../src/server/format.ts';
import type { Note } from '../../src/shared/types.ts';

async function monorepo() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redline-mono-'));
  await fs.mkdir(path.join(root, '.git'));
  for (const app of ['apps/web', 'apps/admin']) {
    await fs.mkdir(path.join(root, app, 'src'), { recursive: true });
    await fs.writeFile(path.join(root, app, 'src/App.tsx'), 'export {}\n');
  }
  return root;
}

test('appOf: the dev server folder relative to the root, "" at or outside it', async () => {
  const root = await monorepo();
  assert.equal(appOf(root, path.join(root, 'apps/web')), 'apps/web');
  assert.equal(appOf(root, root), '');
  assert.equal(appOf(path.join(root, 'apps/web'), root), '');
  assert.equal(findRoot(path.join(root, 'apps/web/src')), root);
});
