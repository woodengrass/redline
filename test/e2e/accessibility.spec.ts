import { expect, test } from '@playwright/test';
import { upstreamFixtures } from './fixtures.ts';
import { comment, ui, withClient } from './helpers.ts';

const longProgress = 'Checking the updated buttons at narrow and wide viewport sizes.';

test('at 320px progress remains visible and Notes and Close remain reachable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    await comment(page, page.getByTestId('agent-save'), 'Check this label');
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await client.callTool({ name: 'wait_for_batch' })).isError).toBeFalsy();
    await client.callTool({ name: 'report_progress', arguments: { message: longProgress } });
    const bar = ui(page, '.bar');
    const status = bar.getByRole('status');
    await expect(status).toHaveText(`working: ${longProgress}`);
    const { clientWidth, scrollWidth } = await status.evaluate(node => ({
      clientWidth: node.clientWidth, scrollWidth: node.scrollWidth,
    }));
    expect.soft(clientWidth, 'The truncated status needs room for at least part of a word').toBeGreaterThanOrEqual(24);
    expect(clientWidth).toBeLessThan(scrollWidth);
    await bar.getByRole('button', { name: 'Show full progress' }).click();
    const detail = page.getByRole('region', { name: 'Agent progress' });
    await expect(detail).toHaveText(`working: ${longProgress}`);
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();

    const notes = bar.getByRole('button', { name: /Notes/ });
    const close = bar.getByTitle(/^Close/);
    for (const action of [notes, close]) {
      expect(await action.evaluate(button => {
        const r = button.getBoundingClientRect();
        return button.contains((button.getRootNode() as ShadowRoot).elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })).toBe(true);
    }
    await notes.click();
    await expect(ui(page, '.panel')).toBeVisible();
    await ui(page, '.panel > header button').click();
    await close.click();
    await expect(bar).toBeHidden();
  });
});

test('at 320px a Save draft pin leaves Delete clear without measuring offscreen controls', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    await comment(page, page.getByTestId('agent-save'), 'Rename Save draft');
    const pin = page.getByRole('button', { name: 'Note 1', exact: true });
    await expect(pin).toBeVisible();
    const [marker, control] = await Promise.all([pin.boundingBox(), page.getByTestId('agent-delete').boundingBox()]);
    expect(marker!.x < control!.x + control!.width && control!.x < marker!.x + marker!.width &&
      marker!.y < control!.y + control!.height && control!.y < marker!.y + marker!.height,
    'The pin must leave the entire Delete hit area clear').toBe(false);
    const calls = await page.evaluate(async () => {
      const offscreen = document.createElement('section');
      offscreen.style.cssText = 'position:absolute;top:2000px';
      offscreen.append(...Array.from({ length: 1200 }, () => document.createElement('button')));
      document.body.append(offscreen);
      const getClientRects = Element.prototype.getClientRects;
      let total = 0, outside = 0;
      Element.prototype.getClientRects = function () {
        if (this.matches('button')) {
          total++;
          if (this.parentElement === offscreen) outside++;
        }
        return getClientRects.call(this);
      };
      try {
        for (let i = 0; i < 24; i++) {
          window.dispatchEvent(new Event('scroll'));
          await new Promise(requestAnimationFrame);
        }
        return { total, outside };
      } finally {
        Element.prototype.getClientRects = getClientRects;
      }
    });
    expect(calls, '24 pin layouts with 1,200 offscreen buttons').toEqual({ total: 0, outside: 0 });
    await pin.click();
    await expect(ui(page, '.card.focus')).toContainText('Rename Save draft');
  });
});

test('pin numbers and open and done card text meet small-text contrast', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    await comment(page, page.getByTestId('agent-save'), 'Check contrast');
    const pin = page.getByRole('button', { name: 'Note 1', exact: true });
    await pin.click();
    const card = ui(page, '.card');
    const text = [card.locator('.num'), card.locator('.meta'), card.locator('.loc')];

    for (const done of [false, true]) {
      if (done) {
        await ui(page, '.filters input[type=checkbox]').check();
        await card.getByTitle('Mark done').click();
        await expect(card).toHaveClass(/\bdone\b/);
        await expect(pin).toHaveCount(0);
      }
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        for (const node of done ? text : [pin, ...text]) {
          const contrast = await node.evaluate(element => {
            const rgb = (value: string) => value.match(/[\d.]+/g)!.map(Number);
            const mix = (top: number[], bottom: number[], opacity: number) =>
              bottom.map((channel, i) => channel * (1 - opacity) + top[i]! * opacity);
            const path: Element[] = [];
            for (let el: Element | null = element; el; el = el.parentElement) path.unshift(el);
            let background = [255, 255, 255];
            let opacity = 1;
            for (const el of path) {
              const style = getComputedStyle(el);
              opacity *= Number(style.opacity);
              const fill = rgb(style.backgroundColor);
              background = mix(fill, background, (fill[3] ?? 1) * opacity);
            }
            const foreground = mix(rgb(getComputedStyle(element).color), background, opacity);
            const luminance = (color: number[]) => color.reduce((light, byte, i) => {
              const c = byte / 255;
              return light + [0.2126, 0.7152, 0.0722][i]! * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
            }, 0);
            const [a, b] = [luminance(foreground), luminance(background)];
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          });
          expect.soft(contrast, `${node} in ${colorScheme} (${done ? 'done' : 'open'})`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

test('single pins, cluster choices and progress work without the Popover API', async ({ page }) => {
  await page.addInitScript(() => {
    for (const property of ['popover', 'showPopover', 'hidePopover', 'togglePopover'])
      Reflect.deleteProperty(HTMLElement.prototype, property);
    for (const property of ['popoverTargetElement', 'popoverTargetAction'])
      Reflect.deleteProperty(HTMLButtonElement.prototype, property);
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    const target = page.getByTestId('agent-save');
    await comment(page, target, 'First change');
    await page.getByRole('button', { name: 'Note 1', exact: true }).click();
    expect.soft(errors).toEqual([]);
    await expect(ui(page, '.card.focus')).toContainText('First change', { timeout: 2000 });
    await ui(page, '.panel > header button').click();

    for (const body of ['Second change', 'Third change', 'Fourth change']) await comment(page, target, body);
    const cluster = page.getByRole('button', { name: '4 notes', exact: true });
    const choices = page.getByRole('group', { name: 'Notes in this cluster' });
    await expect(choices).toBeHidden();
    await cluster.click();
    await expect(choices).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(choices).toBeHidden();
    await expect(cluster).toBeFocused();
    await cluster.click();
    await choices.getByRole('button', { name: /Third change/ }).click();
    await expect(ui(page, '.card.focus')).toContainText('Third change');

    await ui(page, '.panel').getByRole('button', { name: /^Submit/ }).click();
    expect((await client.callTool({ name: 'wait_for_batch' })).isError).toBeFalsy();
    await client.callTool({ name: 'report_progress', arguments: { message: longProgress } });
    const progress = page.getByRole('button', { name: 'Show full progress' });
    const detail = page.getByRole('region', { name: 'Agent progress' });
    await expect(detail).toBeHidden();
    await progress.click();
    await expect(detail).toHaveText(`working: ${longProgress}`);
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(progress).toBeFocused();
    await expect(ui(page, '.panel')).toBeVisible();
    await progress.click();
    await ui(page, '.panel h2').click();
    await expect(detail).toBeHidden();
    expect(errors).toEqual([]);
  });
});
