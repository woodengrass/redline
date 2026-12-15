import { test, expect } from '@playwright/test';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { upstreamFixtures } from './fixtures.ts';
import { comment, gesture, mouseAt, recorded, ui, withClient } from './helpers.ts';

test('agent completion removes hovered pins, highlights and cards even before reload', async ({ page }) => {
  await withClient(async (client, dir) => {
    const call = (name: string, args = {}) => client.callTool({ name, arguments: args });
    const opened = await call('open_review', { url: upstreamFixtures.vanilla.url });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    const saved = await comment(page, page.getByTestId('agent-save'), 'Change me');
    await page.keyboard.press('n');
    await ui(page, '.bar .review button').first().click();
    await call('wait_for_batch');
    await ui(page, '.pin').hover();
    await expect(ui(page, '.hl')).toBeVisible();
    await call('update_note', { id: saved.id, revision: saved.revision, done: true });
    await expect(ui(page, '.card')).toHaveCount(0);
    await expect(ui(page, '.pin')).toHaveCount(0);
    await expect(ui(page, '.hl')).toBeHidden();
    await expect(ui(page, '.tip')).toBeHidden();
    expect(await readFile(path.join(dir, saved.file), 'utf8')).toContain('### [x]');
  });
});

test('Cancel keeps the review usable; Close Redline ends the wait and returns to the app', async ({ page }) => {
  await withClient(async (client, dir) => {
    const call = (name: string, args = {}) => client.callTool({ name, arguments: args });
    const url = upstreamFixtures.vanilla.url + '/#review';
    const opened = await call('open_review', { url });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    const saved = await comment(page, page.getByTestId('agent-save'), 'Handled');
    await ui(page, '.bar .review button').first().click();
    const batch = (await call('wait_for_batch')).structuredContent as { id: string };
    const close = page.getByRole('button', { name: 'Close Redline', exact: true });
    await expect(close).toBeDisabled();
    await call('update_note', { id: saved.id, revision: saved.revision, done: true });
    await Promise.all([page.waitForEvent('load'), call('finish_batch', { batchId: batch.id, message: 'Done' })]);
    const waiting = call('wait_for_batch');
    await comment(page, page.getByTestId('agent-delete'), 'Keep me');
    await close.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(/end the review.*delete.*completed.*keep 1 open note/i);
    await dialog.getByText('Cancel').click();
    await expect(dialog).toBeHidden();
    const markdown = () => readFile(path.join(dir, saved.file), 'utf8');
    expect(await markdown()).toContain('Handled');
    await expect(ui(page, '.pin')).toHaveCount(1);
    await close.click();
    await dialog.getByRole('button', { name: 'Close Redline' }).click();
    expect((await waiting).structuredContent).toMatchObject({ closed: true });
    await expect(page).toHaveURL(url);
    await expect(page.locator('redline-root')).toHaveCount(0);
    expect(await markdown()).toContain('Keep me');
    expect(await markdown()).not.toContain('Handled');
  });
});

test('SvelteKit SSR review submits from Notes, delivers the answer and refreshes on completion', async ({ page }) => {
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
    await expect(ui(page, '.bar button.on')).toHaveCount(0);
    await page.keyboard.press('e');
    const svelteTitle = page.locator('h1'), bounds = (await svelteTitle.boundingBox())!;
    await page.mouse.dblclick(bounds.x + 14, bounds.y + 8);
    await page.getByLabel('Replacement text').fill('Review title');
    const live = await recorded(page, () => page.keyboard.press('Enter'));
    await expect(svelteTitle).toHaveText('Review title');
    await page.keyboard.press('e');
    await ui(page, '.bar').getByRole('button', { name: /Notes/ }).click();
    const panelSubmit = ui(page, '.panel').getByRole('button', { name: /^Submit/ });
    const toolbarSubmit = ui(page, '.bar').getByRole('button', { name: /^Submit/ });
    await expect(panelSubmit).toHaveAttribute('title', 'Send all open notes from this app');
    await panelSubmit.click();
    const batch = (await waiting).structuredContent as { id: string };
    expect(batch).toMatchObject({ version: 1, notes: [
      { id: saved.id, body: 'Use a shorter label', target: { testid: 'card-action' }, screenshot: saved.screenshot },
      { id: live.id, changes: [{ target: 0, property: 'text', before: 'SvelteKit fixture', after: 'Review title' }] },
    ] });
    await expect(panelSubmit).toBeDisabled();
    await expect(toolbarSubmit).toBeDisabled();
    await page.setViewportSize({ width: 1200, height: 800 });
    const message = 'Editing the confirmation label and checking the updated button group with the surrounding form at several viewport sizes.';
    await call('report_progress', { message });
    const bar = ui(page, '.bar');
    const status = bar.getByRole('status');
    const notes = bar.getByRole('button', { name: /Notes/ });
    const close = bar.getByTitle(/^Close/);
    await expect(status).toHaveText(`working: ${message}`);
    const [notesBox, closeBox] = await Promise.all([notes.boundingBox(), close.boundingBox()]);
    expect.soft(Math.abs(notesBox!.y - closeBox!.y), 'Progress does not push Close below Notes').toBeLessThan(2);
    expect(await status.evaluate(node => node.clientHeight / parseFloat(getComputedStyle(node).lineHeight)),
      'Progress occupies one line').toBeCloseTo(1, 1);
    await bar.getByRole('button', { name: 'Show full progress' }).click({ timeout: 2000 });
    await expect(page.getByRole('region', { name: 'Agent progress' })).toHaveText(`working: ${message}`);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('region', { name: 'Agent progress' })).toBeHidden();
    await expect(ui(page, '.panel')).toBeVisible();
    const question = call('ask_user', { question: 'Which word?' });
    await expect(page.getByText('Which word?')).toBeVisible();
    await page.getByRole('textbox', { name: 'Answer' }).fill('Count');
    await page.getByRole('button', { name: 'Send answer' }).click();
    expect((await question).structuredContent).toEqual({ answer: 'Count' });
    const reloading = page.waitForEvent('load');
    await call('finish_batch', { batchId: batch.id, message: 'Label updated' });
    const next = call('wait_for_batch');
    try {
      await reloading;
      await expect(ui(page, '[role=status]')).toHaveText('done: Label updated', { timeout: 2500 });
      await expect(svelteTitle).toHaveText('SvelteKit fixture');
    } finally {
      await call('close_review');
      await next;
    }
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

test('Next refresh and dev fonts work through the proxy for an IP upstream URL', async ({ page }) => {
  await withClient(async client => {
    const fixture = upstreamFixtures.next;
    const source = path.join(fixture.dir, 'app/page.js');
    const original = await readFile(source, 'utf8');
    const opened = await client.callTool({ name: 'open_review', arguments: { url: fixture.url } });
    const consoleMessages: string[] = [];
    page.on('console', message => consoleMessages.push(message.text()));
    await page.goto((opened.structuredContent as { url: string }).url);

    const fontResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/__nextjs_font/geist-latin.woff2');
    const fontStatus = await page.evaluate(async () => {
      const font = new FontFace('Fixture Geist', 'url(/__nextjs_font/geist-latin.woff2)');
      await font.load().catch(() => {});
      return font.status;
    });
    expect.soft((await fontResponse).status()).toBe(200);
    expect.soft(fontStatus).toBe('loaded');
    await expect.poll(() => consoleMessages).toContain('[HMR] connected');

    const counter = page.getByRole('button', { name: /^Clicked / });
    await counter.click();
    await expect(counter).toHaveText('Clicked 1');
    try {
      await writeFile(source, original.replace('Next fixture', 'Next live update'));
      await expect(page.locator('h1')).toHaveText('Next live update');
      await expect(counter).toHaveText('Clicked 1');
    } finally { await writeFile(source, original); }
  });
});

test('live previews leave the server HTML intact until React hydrates their targets', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.react.url } });
    const url = (opened.structuredContent as { url: string }).url;
    await page.goto(new URL('/hydration.html', url).href);
    await ui(page, '.launcher').click();
    await page.keyboard.press('e');
    const heading = page.locator('h1');
    const bounds = (await heading.boundingBox())!;
    await page.mouse.dblclick(bounds.x + 14, bounds.y + 8);
    await page.getByLabel('Replacement text').fill('Pending preview');
    await recorded(page, () => page.keyboard.press('Enter'));
    await expect(heading).toHaveText('Pending preview');

    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    let startHydration!: () => void;
    const hydration = new Promise<void>(resolve => { startHydration = resolve; });
    await page.route('**/src/hydration.tsx', async route => {
      await hydration;
      await route.continue();
    });
    try {
      await page.reload({ waitUntil: 'commit' });
      await expect(ui(page, '.pin')).toBeVisible();
      expect(await heading.textContent()).toBe('Server-rendered heading');
    } finally {
      startHydration();
    }
    await page.waitForLoadState();
    await expect(heading).toHaveText('Pending preview');
    expect(errors).toEqual([]);
  });
});

test('a closed overlay drops fast timers and outline observation; an active selection still follows the page', async ({ page }) => {
  await page.addInitScript(() => {
    const browser: Window = window;
    const intervals = new Map<number, number>();
    const set = browser.setInterval, clear = browser.clearInterval;
    browser.setInterval = (fn, delay = 0, ...args) => {
      const id = set(fn, delay, ...args);
      intervals.set(id, delay);
      return id;
    };
    browser.clearInterval = id => { if (id !== undefined) intervals.delete(id); clear(id); };

    const stats = { outlineAndPreviewCallbacks: 0, fastTimers: () => [...intervals.values()].filter(ms => ms <= 1000) };
    Object.assign(window, { idleStats: stats });
    const Observer = window.MutationObserver;
    window.MutationObserver = class extends Observer {
      constructor(fn: MutationCallback) {
        super((records, observer) => {
          if (records.some(r => r.attributeName === 'data-idle-probe')) stats.outlineAndPreviewCallbacks++;
          fn(records, observer);
        });
      }
    };
  });
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.react.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    const launcher = ui(page, '.launcher');
    await launcher.click();
    await page.keyboard.press('e');
    const heading = page.getByTestId('edit-heading');
    const bounds = (await heading.boundingBox())!;
    await page.mouse.click(bounds.x + 490, bounds.y + 10);
    const handle = page.getByTitle('Drag to resize');
    const top = (await handle.boundingBox())!.y;
    await heading.evaluate(el => { el.style.translate = '0 30px'; });
    await expect.poll(async () => (await handle.boundingBox())?.y).toBe(top + 30);

    await page.keyboard.press('Alt+Shift+KeyR');
    await expect(launcher).toBeVisible();
    expect(await heading.evaluate(async el => {
      const stats = (window as unknown as { idleStats: { outlineAndPreviewCallbacks: number; fastTimers(): number[] } }).idleStats;
      el.setAttribute('data-idle-probe', 'closed');
      await Promise.resolve(); // deliver the mutation before reading the counters
      return { callbacks: stats.outlineAndPreviewCallbacks, fastTimers: stats.fastTimers() };
    })).toEqual({ callbacks: 1, fastTimers: [] }); // only pending-edit replay still watches the DOM
  });
});

test('React live edits survive refresh and reload, reach one batch and give way to the actual source', async ({ page }) => {
  await withClient(async client => {
    const call = (name: string, args = {}) => client.callTool({ name, arguments: args });
    const fixture = upstreamFixtures.react, source = path.join(fixture.dir, 'src/EditZone.tsx');
    const original = await readFile(source, 'utf8');
    const opened = await call('open_review', { url: fixture.url });
    const waiting = call('wait_for_batch');
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click(); await page.keyboard.press('e');
    const heading = page.getByTestId('edit-heading'), count = page.getByTestId('edit-dynamic');
    const at = async (el: typeof heading, offset = 30) => {
      const b = (await el.boundingBox())!; return [b.x + offset, b.y + b.height / 2] as const;
    };
    const tool = page.getByLabel('Selection tool');
    await page.mouse.click(...await at(heading, 490));
    await page.keyboard.down('Shift'); await page.mouse.click(...await at(count)); await page.keyboard.up('Shift');
    const background = await recorded(page, () => page.getByLabel('Background').fill('#225588'));
    for (const el of [heading, count]) await expect(el).toHaveCSS('background-color', 'rgb(34, 85, 136)');
    expect(background.changes).toEqual([0, 1].map(target => ({ target, property: 'background-color', before: 'rgba(0, 0, 0, 0)', after: '#225588' })));
    await page.getByLabel('Remove target or drawing').selectOption({ index: 2 });
    const colour = await recorded(page, () => page.getByLabel('Text colour').fill('#992222'));
    await expect(heading).toHaveCSS('color', 'rgb(153, 34, 34)');
    const from = await at(heading);
    const move = await recorded(page, () => gesture(page, [...from], [from[0] + 20, from[1] + 5]));
    expect(move.changes).toEqual([{ target: 0, property: 'translate', before: 'none', after: '20px 5px' }]);
    await expect(heading).toHaveCSS('translate', '20px 5px');
    const nudge = await recorded(page, () => page.keyboard.press('ArrowDown'));
    expect(nudge.id).toBe(move.id);
    expect(nudge.changes).toEqual([{ target: 0, property: 'translate', before: 'none', after: '20px 6px' }]);
    await expect(heading).toHaveCSS('translate', '20px 6px');
    const handle = (await page.getByTitle('Drag to resize').boundingBox())!;
    const old = (await heading.boundingBox())!;
    const resize = await recorded(page, () => gesture(page, [handle.x + 6, handle.y + 6], [handle.x - 74, handle.y + 16]));
    expect(resize.changes).toEqual([
      { target: 0, property: 'width', before: `${old.width}px`, after: `${old.width - 80}px` },
      { target: 0, property: 'height', before: `${old.height}px`, after: `${old.height + 10}px` },
    ]);
    expect((await heading.boundingBox())!.width).toBe(old.width - 80);
    expect((await heading.boundingBox())!.height).toBe(old.height + 10);
    await page.mouse.dblclick(...await at(heading)); await page.getByLabel('Replacement text').fill('Preview');
    await expect(heading).toHaveText('Preview');
    const text = await recorded(page, () => page.keyboard.press('Enter'));
    await tool.selectOption('Reorder');
    const reorder = await recorded(page, async () => gesture(page, [...await at(heading)], [...await at(count, 600)]));
    await expect(page.locator('.edit-zone > :last-child')).toHaveText('Preview');
    await tool.selectOption('Select'); await page.mouse.click(...await at(count));
    const deletion = await recorded(page, () => page.keyboard.press('Delete')); await expect(count).toBeHidden();
    expect(deletion.changes).toEqual([{ target: 0, property: 'display', before: 'block', after: 'none' }]);
    await page.keyboard.press('Control+z'); await expect(count).toBeVisible();
    await recorded(page, () => page.keyboard.press('Control+Shift+z')); await expect(count).toBeHidden();
    try {
      await page.keyboard.press('Alt+Shift+KeyR');
      await expect(ui(page, '.launcher')).toBeVisible();
      await page.evaluate(() => history.pushState({}, '', '/other-page'));
      await expect(heading).toHaveText('Static heading');
      await expect(ui(page, '.pin')).toHaveCount(0);
      await page.evaluate(() => history.back());
      await expect(heading).toHaveText('Preview');
      await expect(ui(page, '.pin').first()).toBeVisible();

      const originalNode = await heading.elementHandle();
      await writeFile(source, original.replace('<h2 data-testid', '<h2 key="replacement" data-testid')
        .replace('Static heading', 'Source heading').replace('Fish &amp;', 'Beans &amp;'));
      await expect(page.getByTestId('edit-rich')).toContainText('Beans');
      await expect(heading).toHaveText('Preview');
      expect(await originalNode!.evaluate(node => node.isConnected)).toBe(false);
      await expect(ui(page, '.pin').first()).toBeVisible();
      await page.evaluate(() => { document.title = 'Review tab with the toolbar closed'; });
      await expect.poll(async () => (await call('note_dom', { id: text.id })).content).toEqual([
        expect.objectContaining({ text: expect.stringContaining('Review tab with the toolbar closed') }),
      ]);
      await ui(page, '.launcher').click(); await page.keyboard.press('e');
      await page.reload(); await expect(heading).toHaveText('Preview'); await expect(count).toBeHidden();
      await tool.selectOption('Point'); await page.mouse.click(760, 300);
      const instruction = page.getByLabel('Instruction', { exact: true });
      await instruction.fill('Align with this point');
      const annotation = await recorded(page, () => instruction.press('Enter'));
      await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
      const batch = (await waiting).structuredContent as { id: string; notes: typeof text[] };
      expect(batch.notes.map(n => [n.id, n.changes])).toEqual([background, colour, nudge, resize, text, reorder, deletion, annotation].map(n => [n.id, n.changes]));
      expect(batch.notes.at(-1)).toMatchObject({ body: 'Align with this point', regions: [[760, 300, 0, 0]] });
      expect(text.changes).toEqual([{ target: 0, property: 'text', before: 'Static heading', after: 'Preview' }]);
      expect(reorder.changes).toEqual([{ target: 0, property: 'siblingIndex', before: '0', after: '2' }]);
      await page.mouse.click(...await at(page.getByTestId('edit-rich'), 600));
      await recorded(page, () => page.getByLabel('Text colour').fill('#204080'));
      await Promise.all([page.waitForEvent('load'), call('finish_batch', { batchId: batch.id, message: 'Inspect real source' })]);
      await expect(heading).toHaveText('Source heading'); await expect(count).toBeVisible();
      await expect(heading).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(page.locator('.edit-zone > :first-child')).toHaveText('Source heading');
      await expect(page.getByTestId('edit-rich')).toHaveCSS('color', 'rgb(32, 64, 128)');
    } finally { await writeFile(source, original); }
  });
});

async function selectColourTargets(page: Page, url: string, multiple = false) {
  await page.goto(url);
  await ui(page, '.launcher').click();
  await page.keyboard.press('e');
  const heading = page.locator('#title');
  await mouseAt(page, heading);
  const subtitle = page.locator('header');
  if (multiple) {
    await page.keyboard.down('Shift');
    await mouseAt(page, subtitle);
    await page.keyboard.up('Shift');
  }
  return { heading, subtitle, picker: page.getByLabel('Text colour') };
}

async function chooseColour(picker: Locator, value: string, ...events: string[]) {
  await picker.evaluate((node: HTMLInputElement, { value, events }) => {
    node.value = value;
    for (const type of events) node.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  }, { value, events });
}

test('an open colour picker previews both targets and saves one undoable edit and screenshot on close', async ({ page }) => {
  await withClient(async (client, dir) => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    const { heading, subtitle, picker } = await selectColourTargets(page, (opened.structuredContent as { url: string }).url, true);
    const posts: string[] = [];
    page.on('request', r => { if (r.url().endsWith('/__redline/notes') && r.method() === 'POST') posts.push(r.url()); });
    await picker.click();
    await expect(ui(page, 'input:open')).toBeFocused();
    const original = (await picker.elementHandle())!;
    for (const [value, rgb] of [['#114477', 'rgb(17, 68, 119)'], ['#226688', 'rgb(34, 102, 136)']]) {
      await chooseColour(picker, value, 'input');
      await expect.soft(heading).toHaveCSS('color', rgb, { timeout: 1_500 });
      await expect.soft(subtitle).toHaveCSS('color', rgb, { timeout: 1_500 });
      await picker.dispatchEvent('change', { bubbles: true, composed: true });
      await expect(ui(page, '.edit-workspace')).not.toHaveAttribute('aria-busy', 'true');
      expect(await original.evaluate(input => ({
        connected: input.isConnected, open: input.matches(':open'), focused: input.getRootNode() instanceof ShadowRoot &&
          (input.getRootNode() as ShadowRoot).activeElement === input,
      }))).toEqual({ connected: true, open: true, focused: true });
      expect(posts).toEqual([]);
    }

    const saved = await recorded(page, () => page.mouse.click(1100, 100));
    expect(saved.changes).toEqual([0, 1].map(target => ({
      target, property: 'color', before: 'rgb(34, 34, 34)', after: '#226688',
    })));
    expect(posts).toHaveLength(1);
    const pages = path.join(dir, '.redline/pages');
    const screenshot = path.join(pages, saved.screenshot!);
    expect((await stat(screenshot)).size).toBeGreaterThan(0);
    expect((await readdir(path.dirname(screenshot))).filter(file => file.endsWith('.png'))).toHaveLength(1);
    await page.keyboard.press('Control+z');
    await expect(heading).toHaveCSS('color', 'rgb(34, 34, 34)');
    await expect(subtitle).toHaveCSS('color', 'rgb(34, 34, 34)');
    await expect(picker).toHaveValue('#222222');
    await expect(ui(page, '.pin')).toHaveCount(0);
  });
});

test('returning to the original colour or pressing Escape leaves Edit mode open without saving', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    const { heading, picker } = await selectColourTargets(page, (opened.structuredContent as { url: string }).url);
    const posts: string[] = [];
    page.on('request', r => { if (r.url().endsWith('/__redline/notes') && r.method() === 'POST') posts.push(r.url()); });
    await picker.click();
    await expect(ui(page, 'input:open')).toBeFocused();
    await chooseColour(picker, '#884422', 'input');
    await expect.soft(heading).toHaveCSS('color', 'rgb(136, 68, 34)', { timeout: 1_500 });
    // The swatch's hex value and the target's computed RGB represent the same colour.
    await chooseColour(picker, '#222222', 'input', 'change');
    await page.mouse.click(1100, 100);
    await expect(ui(page, 'input:open')).toHaveCount(0);
    await expect(ui(page, '.edit-workspace')).not.toHaveAttribute('aria-busy', 'true');
    await expect.soft(heading).toHaveCSS('color', 'rgb(34, 34, 34)');
    expect.soft(posts).toEqual([]);

    await picker.click();
    await expect(ui(page, 'input:open')).toBeFocused();
    await chooseColour(picker, '#884422', 'input');
    await expect.soft(heading).toHaveCSS('color', 'rgb(136, 68, 34)', { timeout: 1_500 });
    // Chromium consumes keydown in the native picker; leave time for the
    // closed picker to be observed before the page sees the released key.
    await page.keyboard.down('Escape');
    await expect(ui(page, 'input:open')).toHaveCount(0);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.keyboard.up('Escape');
    await expect(ui(page, '.edit-menu')).toBeVisible();
    await expect(ui(page, '.edit-workspace')).not.toHaveAttribute('aria-busy', 'true');
    await expect.soft(heading).toHaveCSS('color', 'rgb(34, 34, 34)', { timeout: 1500 });
    expect.soft(posts).toEqual([]);

    const background = page.getByLabel('Background', { exact: true });
    await expect(background).toHaveValue('#808080');
    await background.click();
    await expect(ui(page, 'input:open')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(heading).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    // The native picker first restores its starting colour; a second Escape
    // closes it. The starting value here represents a transparent background.
    await page.keyboard.press('Escape');
    await expect(background).toHaveValue('#808080');
    await expect(ui(page, 'input:open')).toBeFocused();
    await page.keyboard.down('Escape');
    await expect(ui(page, 'input:open')).toHaveCount(0);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.keyboard.up('Escape');
    await expect(heading).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(ui(page, '.edit-menu')).toBeVisible();
    expect(posts).toEqual([]);
  });
});

for (const action of ['Submit', 'Edit'] as const) {
  test(`closing an adjusted colour picker with ${action} saves the adjustment first`, async ({ page }) => {
    await withClient(async client => {
      const call = (name: string, args = {}) => client.callTool({ name, arguments: args });
      const opened = await call('open_review', { url: upstreamFixtures.vanilla.url });
      const { heading } = await selectColourTargets(page, (opened.structuredContent as { url: string }).url);
      await recorded(page, () => page.getByLabel('Text colour').fill('#223344'));
      const picker = page.getByLabel('Background');
      await picker.click();
      await expect(picker).toBeFocused();
      await chooseColour(picker, '#11ffaa', 'input');
      await expect(heading).toHaveCSS('background-color', 'rgb(17, 255, 170)');
      const button = ui(page, '.bar').getByRole('button', { name: new RegExp(`^${action}`) });
      if (action === 'Submit') {
        const requests: string[] = [];
        page.on('request', r => {
          const path = new URL(r.url()).pathname;
          if (r.method() === 'POST' && ['/__redline/notes', '/__redline/submit'].includes(path)) requests.push(path);
        });
        // MCP can deliver the batch before Playwright reports the browser's Submit request.
        const [batch] = await Promise.all([
          call('wait_for_batch'),
          page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/__redline/submit'),
          button.click(),
        ]);
        expect(batch.structuredContent).toMatchObject({ notes: [
          { body: 'Text colour' }, { body: 'Background', changes: [{ after: '#11ffaa' }] },
        ] });
        expect(requests).toEqual(['/__redline/notes', '/__redline/submit']);
      } else {
        await button.click();
        await expect(ui(page, '.edit-workspace')).toBeHidden();
        await expect(ui(page, '.bar').getByRole('button', { name: /^Notes 2/ })).toBeVisible({ timeout: 2000 });
        await expect(heading).toHaveCSS('background-color', 'rgb(17, 255, 170)');
      }
    });
  });
}
