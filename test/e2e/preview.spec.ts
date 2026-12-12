import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { upstreamFixtures } from './fixtures.ts';
import { gesture, mouseAt, recorded, ui, withClient } from './helpers.ts';

async function openEdit(page: Page, url: string) {
  await page.goto(url);
  await ui(page, '.launcher').click();
  await page.keyboard.press('e');
}

async function replaceText(page: Page, target: Locator, value: string) {
  const { x, y, height } = (await target.boundingBox())!;
  await page.mouse.dblclick(x + 10, y + height / 2);
  await page.getByLabel('Replacement text').fill(value);
  await expect(target).toHaveText(value);
  return recorded(page, () => page.keyboard.press('Enter'));
}

test('a legacy positional reorder replays once on reload and leaves the page usable', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    const { url } = opened.structuredContent as { url: string };
    const target = {
      selector: 'main > section:nth-of-type(1) > button:nth-of-type(2)',
      xpath: '/html/body/main/section[1]/button[2]', tag: 'button', text: 'Publish',
    };
    const response = await page.request.post(new URL('/__redline/notes', url).href, {
      headers: { 'x-redline': '1' },
      data: { note: { type: 'edit', body: 'Reorder', page: '/', url, target, targets: [target],
        changes: [{ target: 0, property: 'siblingIndex', before: '4', after: '3' }] } },
    });
    expect(response.status()).toBe(201);
    // Bound the baseline's synchronous mutation loop without changing any successful replay.
    await page.addInitScript(() => {
      const insertBefore = Node.prototype.insertBefore;
      let count = 0;
      Node.prototype.insertBefore = function (this: Node, node, child) {
        if (node instanceof HTMLButtonElement && this instanceof HTMLElement && this.matches('main > .card:first-child')) {
          ++count;
          if (count > 21) return node;
          document.documentElement.dataset.reorderWrites = String(count);
          if (count === 21) throw new Error('Reorder kept writing to the same parent');
        }
        return insertBefore.call(this, node, child);
      } as typeof insertBefore;
    });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    await page.reload();
    await expect(page.locator('main > .card:first-child > button')).toHaveText(['Publish', 'Save draft', 'Delete'], { timeout: 1500 });
    await page.getByTestId('agent-save').click();
    expect(await page.evaluate(() => (window as Window & { clicked?: number }).clicked)).toBe(1);
    expect(errors).toEqual([]);
    expect(await page.locator('html').getAttribute('data-reorder-writes')).toBe('1');
  });
});

test('nudge and drag each record one edit on a transitioning button', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const button = page.getByTestId('agent-save');
    await button.evaluate(el => { el.style.transition = 'all .25s'; });
    await mouseAt(page, button);
    const { x, y } = (await button.boundingBox())!;
    await page.keyboard.press('ArrowRight');
    await expect(button).toHaveCSS('translate', '1px', { timeout: 1500 });
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 1' })).toBeVisible();
    const move = await recorded(page, () => gesture(page, [x + 25, y + 12], [x + 65, y + 12]));
    expect(move.changes).toEqual([{ target: 0, property: 'translate', before: '1px', after: '41px 0px' }]);
    expect((await button.boundingBox())!.x - x).toBeCloseTo(41);
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 2' })).toBeVisible();
  });
});

test('a React index-key sort without IDs suspends an ambiguous movement', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.react.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const choices = page.getByRole('region', { name: 'Choices without IDs' });
    const a = choices.getByRole('button', { name: 'Choose A', exact: true });
    const b = choices.getByRole('button', { name: 'Choose B', exact: true });
    const first = (await a.elementHandle())!;
    await mouseAt(page, a);
    await recorded(page, () => page.keyboard.press('ArrowRight'));
    await expect(a).toHaveCSS('translate', '1px');
    await page.keyboard.press('Alt+Shift+KeyR');
    await page.getByRole('button', { name: 'Reverse choices' }).click();
    expect(await first.textContent()).toBe('Choose B');
    await expect(b).toHaveCSS('translate', 'none', { timeout: 1500 });
    await expect(a).toHaveCSS('translate', 'none');
  });
});

test('a duplicate SvelteKit test ID does not gain identity when HMR removes the picked button', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.sveltekit.url } });
    const source = path.join(upstreamFixtures.sveltekit.dir, 'src/lib/EditZone.svelte');
    const original = await readFile(source, 'utf8');
    try {
      await openEdit(page, (opened.structuredContent as { url: string }).url);
      const a = page.getByRole('button', { name: 'Publish A' });
      const b = page.getByRole('button', { name: 'Publish B' });
      await expect.poll(() => a.evaluate(el => '__svelte_meta' in el)).toBe(true);
      await mouseAt(page, a);
      await recorded(page, () => page.keyboard.press('ArrowRight'));
      await expect(a).toHaveCSS('translate', '1px');
      await writeFile(source, original.replace('<button data-testid="publish">Publish A</button>', ''));
      await expect(a).toHaveCount(0);
      await expect(b).toHaveCSS('translate', 'none', { timeout: 1500 });
      await page.reload();
      await expect(ui(page, '.bar').getByRole('button', { name: 'Submit 1 note · 1 page' })).toBeVisible();
      await expect(b).toHaveCSS('translate', 'none', { timeout: 1500 });
    } finally {
      await writeFile(source, original);
    }
  });
});

test('note_dom inspects the same SvelteKit duplicate that text and movement preview', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.sveltekit.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const buttons = page.locator('.publish-actions button');
    await expect.poll(() => buttons.first().evaluate(el => '__svelte_meta' in el)).toBe(true);
    const text = await replaceText(page, buttons.first(), 'Release');
    const moved = await recorded(page, () => page.keyboard.press('ArrowRight'));
    await expect(buttons.first()).toHaveCSS('translate', '1px');
    for (const note of [text, moved]) {
      const result = await client.callTool({ name: 'note_dom', arguments: { id: note.id } });
      expect(result.content).toEqual([expect.objectContaining({ text: expect.stringContaining('"text": "Release"') })]);
      expect(result.content).toEqual([expect.objectContaining({ text: expect.stringContaining('"index": 0') })]);
    }
  });
});

test('the synthetic grey picker value can be saved over transparent', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const heading = page.locator('#title');
    await mouseAt(page, heading);
    const picker = page.getByLabel('Background', { exact: true });
    await expect(picker).toHaveValue('#808080');
    await picker.evaluate((el: HTMLInputElement) => {
      el.value = '#ff0000';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(heading).toHaveCSS('background-color', 'rgb(255, 0, 0)');
    await picker.fill('#808080');
    await expect(heading).toHaveCSS('background-color', 'rgb(128, 128, 128)', { timeout: 1500 });
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 1' })).toBeVisible();
  });
});

test('React Fast Refresh can replace the children of a previewed multi-node element', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.react.url } });
    const source = path.join(upstreamFixtures.react.dir, 'src/EditZone.tsx');
    const original = await readFile(source, 'utf8');
    try {
      await openEdit(page, (opened.structuredContent as { url: string }).url);
      const counter = page.getByTestId('card-action');
      await expect(counter).toHaveText('Clicked 0');
      await replaceText(page, page.getByTestId('edit-dynamic'), 'Preview count');
      await writeFile(source, original.replace('Count {n}', '<span>Source count {n}</span>'));
      await expect(page.getByTestId('edit-dynamic').locator('span')).toBeAttached({ timeout: 4500 });
      await expect(counter).toHaveText('Clicked 0');
      await page.keyboard.press('Alt+Shift+KeyR');
      await counter.click();
      await expect(counter).toHaveText('Clicked 1');
    } finally {
      await writeFile(source, original);
    }
  });
});

test('undo restores the inline style and settled swatch on a transitioning background', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const button = page.getByTestId('agent-save');
    await button.evaluate(el => {
      el.style.backgroundColor = '#204060';
      el.style.transition = 'background-color 150ms';
    });
    const original = await button.getAttribute('style');
    await mouseAt(page, button);
    const picker = page.getByLabel('Background', { exact: true });
    await expect.soft(picker).toHaveValue('#204060', { timeout: 1500 });
    const saved = await recorded(page, () => picker.fill('#ff0000'));
    expect.soft(saved.changes?.[0].before).toBe('rgb(32, 64, 96)');
    await expect(button).toHaveCSS('background-color', 'rgb(255, 0, 0)');
    await page.keyboard.press('Control+z');
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 0' })).toBeVisible();
    await expect(button).toHaveAttribute('style', original!, { timeout: 1500 });
    await expect(button).toHaveCSS('background-color', 'rgb(32, 64, 96)');
    await expect(picker).toHaveValue('#204060');
  });
});
