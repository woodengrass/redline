import { test as base } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { cli, FIXTURES, upstreamFixtures } from './fixtures.ts';

export const test = base.extend<{}, { reviewProxy: void }>({
  reviewProxy: [async ({}, use) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'redline-e2e-'));
    const child = spawn(process.execPath, [cli, 'open', upstreamFixtures.vanilla.url], {
      cwd: dir, env: { ...process.env, BROWSER: 'true' }, stdio: ['ignore', 'pipe', 'inherit'],
    });
    const reader = createInterface({ input: child.stdout });
    try {
      const [url] = await once(reader, 'line');
      Object.assign(FIXTURES.vanilla, { dir, url: url.replace(/\/$/, '') });
      await use();
    } finally {
      reader.close(); child.kill();
      await rm(dir, { recursive: true, force: true });
    }
  }, { scope: 'worker', auto: true }],
});
