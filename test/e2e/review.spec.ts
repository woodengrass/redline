import { test, expect } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { cli, upstreamFixtures } from './fixtures.ts';
import { comment, ui } from './helpers.ts';

async function withClient(run: (client: Client, dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'redline-review-'));
  const client = new Client({ name: 'reviewer', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', dir], env: { BROWSER: 'true' } }));
    await run(client, dir);
  } finally { await client.close(); await rm(dir, { recursive: true, force: true }); }
}

test('SvelteKit SSR review wakes the waiting agent, delivers the answer and refreshes on completion', async ({ page }) => {
  await withClient(async (client, dir) => {
    const call = (name: string, args = {}) => client.callTool({ name, arguments: args });
    const opened = await call('open_review', { url: upstreamFixtures.sveltekit.url });
    const waiting = call('wait_for_batch');
    await page.goto((opened.structuredContent as { url: string }).url);
    await expect(page.locator('h1')).toHaveText('SvelteKit fixture');
    await ui(page, '.launcher').click();
    await expect(ui(page, '[role=status]')).toHaveText('listening');
    const saved = await comment(page, page.getByTestId('card-action'), 'Use a shorter label');
    expect(await readFile(path.join(dir, saved.file), 'utf8')).toContain('Use a shorter label');
    await page.getByRole('button', { name: 'Submit batch' }).click();
    expect((await waiting).structuredContent).toMatchObject({ version: 1, notes: [{ id: saved.id, body: 'Use a shorter label', target: { testid: 'card-action' }, screenshot: saved.screenshot }] });
    await call('report_progress', { message: 'Editing label' });
    await expect(ui(page, '[role=status]')).toHaveText('working: Editing label');
    const question = call('ask_user', { question: 'Which word?' });
    await expect(page.getByText('Which word?')).toBeVisible();
    await page.getByRole('textbox', { name: 'Answer' }).fill('Count');
    await page.getByRole('button', { name: 'Send answer' }).click();
    expect((await question).structuredContent).toEqual({ answer: 'Count' });
    await Promise.all([page.waitForEvent('load'), call('finish_batch', { message: 'Label updated' })]);
    await expect(ui(page, '[role=status]')).toHaveText('done: Label updated');
  });
});

test('React refresh traverses the proxy websocket and preserves component state', async ({ page }) => {
  await withClient(async client => {
    const fixture = upstreamFixtures.react;
    const source = path.join(fixture.dir, 'src/App.tsx');
    const original = await readFile(source, 'utf8');
    const opened = await client.callTool({ name: 'open_review', arguments: { url: fixture.url } });
    const url = (opened.structuredContent as { url: string }).url;
    const socket = page.waitForEvent('websocket', ws => new URL(ws.url()).host === new URL(url).host);
    await page.goto(url); await socket;
    await expect(ui(page, '.launcher')).toBeVisible();
    await page.getByTestId('card-action').click();
    try {
      await writeFile(source, original.replace('React fixture', 'React live update'));
      await expect(page.locator('h1')).toHaveText('React live update');
      await expect(page.getByTestId('card-action')).toHaveText('Clicked 1');
    } finally { await writeFile(source, original); }
  });
});
