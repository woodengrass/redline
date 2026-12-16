import { expect, test, type Page } from '@playwright/test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { NewNoteRequest, StoredNote } from '../../src/shared/types.ts';
import type { WorkKind } from '../../src/client/work.ts';
import { upstreamFixtures } from './fixtures.ts';
import { comment, gesture, mouseAt, recorded, ui, withClient, type DeliveredBatch } from './helpers.ts';

async function review(page: Page, run: (call: (name: string, args?: object) => ReturnType<Client['callTool']>) => Promise<void>,
  fixture = upstreamFixtures.vanilla) {
  await withClient(async client => {
    const call = (name: string, args = {}) => client.callTool({ name, arguments: args });
    const opened = await call('open_review', { url: fixture.url });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    await run(call);
  });
}

const notes = (page: Page) => ui(page, '.panel');
const target = (page: Page) => page.getByTestId('agent-save');
const draft = (page: Page) => ui(page, '.pop textarea');
const openNotes = (page: Page) => ui(page, '.bar').getByRole('button', { name: /^Notes/ }).click();

test('replacement stays visible while typing and Notes previews a revision until Escape', async ({ page }) => {
  await review(page, async () => {
    await page.keyboard.press('e');
    const button = target(page), { x, y } = (await button.boundingBox())!;
    await page.mouse.dblclick(x + 10, y + 10);
    const field = page.getByLabel('Replacement text');
    await field.fill('儲存');
    await expect(button).toHaveText('儲存');
    const a = (await button.boundingBox())!, b = (await field.boundingBox())!;
    expect.soft(b.y + b.height <= a.y || b.y >= a.y + a.height || b.x + b.width <= a.x || b.x >= a.x + a.width).toBe(true);
    await recorded(page, () => field.press('Enter'));
    await openNotes(page);
    await notes(page).getByTitle('Edit', { exact: true }).click();
    const revision = notes(page).locator('.revise-edit input[type=text]');
    await revision.fill('變更');
    expect(await button.innerText()).toBe('變更');
    await revision.press('Escape');
    await expect(button).toHaveText('儲存');
  });
});

test('IME Enter confirms the replacement before a separate Enter delivers the Chinese text', async ({ page }) => {
  await review(page, async call => {
    await page.keyboard.press('e');
    const { x, y } = (await target(page).boundingBox())!;
    await page.mouse.dblclick(x + 10, y + 10);
    const field = page.getByLabel('Replacement text');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'ㄔㄨ', selectionStart: 2, selectionEnd: 2 });
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...enter });
    expect(await field.isVisible()).toBe(true);
    await cdp.send('Input.insertText', { text: '儲存草稿' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
    await expect(target(page)).toHaveText('儲存草稿');
    await recorded(page, () => field.press('Enter'));
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({
      notes: [{ changes: [{ before: 'Save draft', after: '儲存草稿' }] }],
    });
  });
});

test('Instruction ignores IME keyCode 229 and Safari compositionend before Enter', async ({ page }) => {
  await review(page, async () => {
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const field = page.getByLabel('Instruction', { exact: true });
    await field.fill('繁體中文');
    await field.evaluate(el => {
      const enter = { key: 'Enter', bubbles: true, composed: true, cancelable: true };
      el.dispatchEvent(new KeyboardEvent('keydown', { ...enter, keyCode: 229 }));
      el.dispatchEvent(new KeyboardEvent('keyup', enter));
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true }));
      el.dispatchEvent(new KeyboardEvent('keydown', enter));
      el.dispatchEvent(new KeyboardEvent('keyup', enter));
    });
    await expect(ui(page, '.edit-workspace')).not.toHaveAttribute('aria-busy', 'true');
    await expect(field).toHaveValue('繁體中文');
    expect((await recorded(page, () => field.press('Enter'))).body).toBe('繁體中文');
  });
});

async function rewrite(page: Page, id: string, text: string) {
  await openNotes(page);
  const card = notes(page).locator(`[data-id="${id}"]`);
  await card.getByTitle('Edit', { exact: true }).click();
  const body = card.locator('textarea:not(.reply-box)');
  await body.fill(text);
  await body.press('Control+Enter');
  await expect(card.locator('.body')).toHaveText(text);
  await notes(page).getByTitle(/^Close panel/).click();
}

test('repeated reorder delivers the instruction on the other sibling', async ({ page }) => {
  await review(page, async call => {
    await page.keyboard.press('e');
    const rows = page.locator('.scroller p');
    async function move(index: number, distance: number) {
      const row = rows.nth(index), { x, y } = (await row.boundingBox())!;
      await mouseAt(page, row);
      await page.getByLabel('Selection tool').selectOption('Reorder');
      const saved = await recorded(page, () => gesture(page, [x + 20, y + 8], [x + 20, y + 8 + distance]));
      await ui(page, '.edit-menu').getByText('Clear').click();
      return saved;
    }
    await move(1, 32);
    const second = await move(0, 64);
    const text = 'Also pin Line 1 in collapsed mode.';
    await rewrite(page, second.id, text);
    await move(1, 32);
    expect((await rows.allTextContents()).slice(0, 3)).toEqual(['Line 3', 'Line 1', 'Line 2']);
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    const batch = (await call('wait_for_batch')).structuredContent as DeliveredBatch;
    expect(batch.notes.map(n => n.body).join('\n')).toContain(text);
  });
});

for (const revision of [false, true]) test(`Sketch cannot hide a suspended ${revision ? 'revision' : 'arrow'} from Submit`, async ({ page }) => {
  await review(page, async call => {
    await comment(page, target(page), 'Original instruction');
    const field = page.getByLabel('Instruction', { exact: true });
    if (revision) {
      await openNotes(page);
      await page.getByTitle('Edit selection and drawings').click();
      await field.fill('Critical correction');
      await field.press('Escape');
    } else {
      await page.keyboard.press('e');
      await page.getByLabel('Selection tool').selectOption('Arrow');
      await gesture(page, [560, 320], [260, 160]);
    }
    await page.keyboard.press('s');
    await expect(ui(page, '.tools .done')).toBeVisible();
    await page.keyboard.press('n');
    const submit = notes(page).getByRole('button', { name: /^Submit/ });
    await submit.click();
    await expect(field).toBeFocused({ timeout: 1500 });
    await field.press('Enter');
    await expect(field).toBeHidden();
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({
      notes: revision ? [{ body: 'Critical correction' }] : [{ body: 'Original instruction' }, { drawings: [{ t: 'arrow' }] }],
    });
  });
});

test('instruction-only revision keeps individual nudge undo steps', async ({ page }) => {
  await review(page, async () => {
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const move = await recorded(page, () => page.keyboard.press('ArrowRight'));
    await recorded(page, () => page.keyboard.press('ArrowRight'));
    await recorded(page, () => page.keyboard.press('ArrowRight'));
    await rewrite(page, move.id, 'Keep the gap');
    await recorded(page, () => ui(page, '.edit-surface').press('Meta+z'));
    await expect(target(page)).toHaveCSS('translate', '2px', { timeout: 1500 });
    const earlier = await recorded(page, () => page.keyboard.press('Meta+z'));
    await expect(target(page)).toHaveCSS('translate', '1px');
    expect(earlier.body).toBe('Keep the gap');
  });
});

test('undo restores a discussed movement before touching the heading', async ({ page }) => {
  await review(page, async () => {
    await page.keyboard.press('e');
    await mouseAt(page, page.locator('#title'));
    await recorded(page, () => page.keyboard.press('Shift+ArrowRight'));
    await mouseAt(page, target(page));
    const move = await recorded(page, () => page.keyboard.press('Shift+ArrowRight'));
    await openNotes(page);
    const card = notes(page).locator(`[data-id="${move.id}"]`);
    await card.locator('.reply-box').fill('Keep this discussion');
    await card.locator('.reply-box').press('Control+Enter');
    await expect(card.locator('.msg')).toContainText('Keep this discussion');
    await notes(page).getByTitle(/^Close panel/).click();
    await recorded(page, () => ui(page, '.edit-surface').press('Shift+ArrowLeft'));
    await expect(target(page)).toHaveCSS('translate', 'none');
    await page.keyboard.press('Meta+z');
    await expect(target(page)).toHaveCSS('translate', '10px', { timeout: 1500 });
    await expect(page.locator('#title')).toHaveCSS('translate', '10px');
    await openNotes(page);
    await expect(card.locator('.msg')).toContainText('Keep this discussion');
  });
});

test('clicking the corner makes arrows resize instead of move', async ({ page }) => {
  await review(page, async () => {
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const before = (await target(page).boundingBox())!;
    await page.getByTitle('Drag to resize').click();
    await recorded(page, () => page.keyboard.press('Shift+ArrowRight'));
    expect((await target(page).boundingBox())!.width).toBeCloseTo(before.width + 10, 1);
  });
});

for (const pick of ['narrow', 'pair', 'heading']) test(`native popup clears the ${pick} selection when it flips on either axis`, async ({ page }) => {
  await page.setViewportSize(pick === 'narrow' ? { width: 390, height: 844 } : { width: 1150, height: 800 });
  await review(page, async () => {
    await page.keyboard.press('e');
    const picks = pick === 'pair' ? [target(page), page.getByTestId('agent-delete')] :
      [pick === 'heading' ? page.locator('#title') : target(page)];
    await mouseAt(page, picks[0]);
    if (picks[1]) {
      await page.keyboard.down('Shift'); await mouseAt(page, picks[1]); await page.keyboard.up('Shift');
    }
    const input = page.getByLabel('Background', { exact: true });
    await input.click();
    await expect(ui(page, 'input:open')).toBeFocused();
    const r = (await input.boundingBox())!;
    for (const el of picks) {
      const box = (await el.boundingBox())!;
      expect(r.x + r.width - 235 >= box.x + box.width || r.x + 235 <= box.x ||
        r.y - 255 >= box.y + box.height || r.y + r.height + 255 <= box.y).toBe(true);
    }
  });
});

test('a viewport-sized selection gets a live colour sample', async ({ page }) => {
  await review(page, async () => {
    const heading = page.locator('#title');
    await heading.evaluate(el => { el.style.cssText = 'position:fixed;inset:0;margin:0;z-index:10'; });
    await page.keyboard.press('e');
    await mouseAt(page, heading);
    await page.getByLabel('Background', { exact: true }).click();
    await expect(ui(page, 'input:open')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(heading).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const sample = ui(page, '.colour-sample');
    await expect(sample).toHaveText('Agent settings', { timeout: 1500 });
    await expect(sample).toHaveCSS('background-color', await heading.evaluate(el => getComputedStyle(el).backgroundColor));
  });
});

test('a mark pin opens in Edit, shows the full note and lets me replace just the arrow', async ({ page }) => {
  await review(page, async call => {
    await page.keyboard.press('e');
    const tool = page.getByLabel('Selection tool'), field = page.getByLabel('Instruction', { exact: true });
    await tool.selectOption('Region'); await gesture(page, [80, 105], [340, 220]);
    await tool.selectOption('Arrow'); await gesture(page, [560, 320], [260, 160]);
    await field.fill('Align');
    const saved = await recorded(page, () => field.press('Enter'));
    const pin = page.getByRole('button', { name: 'Note 1', exact: true });
    await expect(pin).toBeVisible();
    const ink = ui(page, '.note-marks path[stroke-width="3"]');
    await pin.hover();
    await expect(ink).toHaveCount(2);
    await pin.click();
    await expect(ui(page, '.card.focus')).toContainText('Align');
    await page.getByTitle('Show on page').click();
    await page.mouse.move(10, 400);
    await expect(ink.first()).toHaveAttribute('d', 'M80 105h260v115h-260Z');
    await expect(ink.last()).toHaveAttribute('d', /^M560 320L260 160/);
    await page.getByTitle('Edit selection and drawings').click();
    await page.mouse.click(260, 160);
    const menu = ui(page, '.edit-menu');
    await menu.getByText('Redraw', { exact: true }).click();
    await gesture(page, [550, 300], [210, 170]);
    await page.keyboard.press('Meta+z');
    await expect(ui(page, '.edit-outlines path').last()).toHaveAttribute('d', /^M560 320L260 160/);
    await page.keyboard.press('Meta+Shift+z');
    await menu.getByText('Update note').click();
    await expect(field).toBeHidden();
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({ notes: [{
      id: saved.id, regions: [[80, 105, 260, 115]], drawings: [{ t: 'arrow', x2: 210, y2: 170 }],
    }] });
  });
});

test('Sketch history, page anchoring and pencil revision preserve the remaining coloured mark', async ({ page }) => {
  await review(page, async call => {
    await page.keyboard.press('s');
    await page.keyboard.press('c');
    await gesture(page, [130, 190], [310, 270]);
    await page.keyboard.press('2'); await gesture(page, [490, 340], [240, 230]);
    const ink = ui(page, '.rl-sketch path[stroke-width="3"]');
    await page.keyboard.press('Meta+z');
    await expect(ink).toHaveCount(1);
    await page.keyboard.press('Meta+Shift+z');
    await expect(ink).toHaveCount(2);
    const before = (await ink.first().boundingBox())!;
    await page.keyboard.press('Space');
    await page.mouse.wheel(0, 80);
    await expect.poll(async () => (await ink.first().boundingBox())?.y).toBe(before.y - 80);
    await page.keyboard.press('Enter');
    const saved = await recorded(page, () => draft(page).press('Control+Enter'));
    await openNotes(page);
    await notes(page).getByTitle('Edit', { exact: true }).click();
    await page.mouse.click(240, 150);
    await ui(page, '.edit-menu').getByText('Remove', { exact: true }).click();
    await page.getByText('Update note', { exact: true }).click();
    await expect(page.getByText('Update note', { exact: true })).toBeHidden();
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({ notes: [{
      id: saved.id, drawings: [{ t: 'rect', y1: 190, y2: 270, c: '#ffb020' }],
    }] });
    const svg = await page.request.get(new URL(`/__redline/assets/${saved.sketch!.split('/').pop()}`, page.url()).href);
    const content = await svg.text();
    expect(content).toContain('M130 190h180v80h-180Z');
    expect(content).not.toContain('M490 340');
  });
});

test('a viewport-only sketch reopens at its original document position', async ({ page }) => {
  await review(page, async call => {
    const r = await page.request.post(new URL('/__redline/notes', page.url()).href, {
      headers: { 'x-redline': '1' },
      data: {
        note: { type: 'sketch', whole: true, scroll: [0, 80], body: 'Old sketch', page: '/', url: page.url() },
        sketch: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 800"><g>
          <path d="M130 110h180v80h-180Z" stroke="black" stroke-width="8"/>
          <path d="M130 110h180v80h-180Z" stroke="#ffb020" stroke-width="3"/>
          <text x="350" y="200" fill="#ff2d55">Label</text></g></svg>`,
      },
    });
    const saved = await r.json();
    await page.reload();
    await openNotes(page);
    await notes(page).getByTitle('Edit', { exact: true }).click();
    await expect(ui(page, '.edit-outlines text')).toHaveText('Label');
    await page.keyboard.press('Backspace');
    await page.getByText('Update note', { exact: true }).click();
    await expect(page.getByText('Update note', { exact: true })).toBeHidden();
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({ notes: [{
      id: saved.id, drawings: [{ t: 'rect', y1: 190, y2: 270, c: '#ffb020' }],
    }] });
  });
});

test('Submit stops at an uncaptioned Edit arrow before delivering any notes', async ({ page }) => {
  await review(page, async call => {
    await comment(page, target(page), 'First');
    await page.keyboard.press('e');
    await page.getByLabel('Selection tool').selectOption('Arrow');
    await gesture(page, [630, 435], [520, 370]);
    const submit = ui(page, '.bar').getByRole('button', { name: /^Submit/ });
    await submit.click();
    await expect(ui(page, '.toast')).toContainText('Save or cancel your draft before submitting.');
    const field = page.getByLabel('Instruction', { exact: true });
    await expect(field).toBeFocused();
    await recorded(page, () => field.press('Enter'));
    await submit.click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({
      notes: [{ body: 'First' }, { drawings: [{ t: 'arrow', x2: 520, y2: 370 }] }],
    });
  });
});

test('mark history never reaches the earlier reorder, even at the end of the draft history', async ({ page }) => {
  await review(page, async call => {
    await page.keyboard.press('e');
    const rows = page.locator('.scroller p'), tool = page.getByLabel('Selection tool');
    const first = (await rows.first().boundingBox())!;
    await mouseAt(page, rows.first());
    await tool.selectOption('Reorder');
    const reorder = await recorded(page, () => gesture(page, [first.x + 20, first.y + 8], [first.x + 20, first.y + 72]));
    await ui(page, '.edit-menu').getByText('Clear').click();
    await tool.selectOption('Region'); await gesture(page, [60, 100], [380, 230]);
    await tool.selectOption('Arrow'); await gesture(page, [600, 270], [280, 160]);
    const parts = page.getByLabel('Remove target or drawing').locator('option');
    await page.keyboard.press('Meta+z');
    await expect(parts).toHaveText(['1 selected', 'Remove: Region']);
    await page.keyboard.press('Control+y');
    await ui(page, '.edit-menu').getByRole('button', { name: 'Undo arrow' }).click();
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect(rows.first()).toHaveText('Line 2');
    await page.keyboard.press('Meta+Shift+z');
    await expect(parts).toHaveText(['1 selected', 'Remove: Region']);
    await page.getByLabel('Instruction', { exact: true }).fill('Keep the region');
    await recorded(page, () => page.keyboard.press('Enter'));
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({
      notes: [{ id: reorder.id }, { regions: [[60, 100, 320, 130]], drawings: [] }],
    });
  });
});

test('Backspace in a retarget draft removes the arrow and Cancel leaves both buttons and the suspended draft intact', async ({ page }) => {
  await review(page, async call => {
    await page.keyboard.press('e');
    const save = target(page), remove = page.getByTestId('agent-delete'), tool = page.getByLabel('Selection tool');
    await mouseAt(page, save);
    await page.keyboard.down('Shift'); await mouseAt(page, remove); await page.keyboard.up('Shift');
    const field = page.getByLabel('Instruction', { exact: true });
    await field.fill('Pair them');
    const item = await recorded(page, () => field.press('Enter'));
    await tool.selectOption('Point'); await page.mouse.click(850, 140);
    await field.fill('In progress');
    await openNotes(page);
    await page.getByTitle('Edit selection and drawings').click();
    await tool.selectOption('Arrow'); await gesture(page, [580, 330], [255, 260]);
    await page.keyboard.press('Backspace');
    const parts = page.getByLabel('Remove target or drawing').locator('option');
    await expect(parts).toHaveText(['2 selected', 'Remove: Save draft', 'Remove: Delete']);
    await page.keyboard.press('Control+z');
    await expect(parts.last()).toHaveText('Remove: Arrow');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Delete');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTitle('Drag to resize')).toBeHidden();
    await expect(tool.locator('[value=Reorder]')).toHaveCount(0);
    await tool.selectOption('Select');
    const b = (await save.boundingBox())!;
    await gesture(page, [b.x + 5, b.y + 5], [b.x + 50, b.y + 15]);
    await page.mouse.dblclick(b.x + 5, b.y + 5);
    await expect(page.getByLabel('Replacement text')).toBeHidden();
    await ui(page, '.edit-menu').getByText('Cancel').click();
    await expect(field).toHaveValue('In progress');
    await expect(parts).toHaveText(['1 selected', 'Remove: Point']);
    for (const button of [save, remove]) {
      await expect(button).toBeVisible();
      await expect(button).toHaveCSS('translate', 'none');
    }
    await ui(page, '.edit-menu').getByText('Clear').click();
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({ notes: [{
      id: item.id, revision: item.revision, targets: [{ testid: 'agent-save' }, { testid: 'agent-delete' }],
    }] });
  });
});

test('marquee around Actions shows and delivers just the visible component below the clipped Logs', async ({ page }) => {
  await review(page, async call => {
    const box = (await page.locator('.menu-wrap').boundingBox())!;
    await page.evaluate(y => {
      for (const [i, style] of ['visibility:hidden', 'opacity:0', 'width:0', 'z-index:-1'].entries()) {
        const el = document.createElement('div');
        el.textContent = 'Hidden';
        el.style.cssText = `position:absolute;left:${160 + i * 70}px;top:${y + 10}px;width:60px;height:30px;${style}`;
        document.body.append(el);
      }
    }, box.y);
    await page.keyboard.press('e');
    await page.getByLabel('Selection tool').selectOption('Marquee');
    await gesture(page, [box.x - 4, box.y - 5], [box.x + box.width + 4, box.y + box.height + 5]);
    await expect(page.getByLabel('Remove target or drawing').locator('option')).toHaveText(['1 selected', /Remove: Actions/]);
    await page.getByLabel('Instruction', { exact: true }).fill('Change Actions');
    await recorded(page, () => page.keyboard.press('Enter'));
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({
      notes: [{ targets: [{ tag: 'section', text: expect.stringContaining('Actions') }] }],
    });
  });
});

test.describe('canvas gestures', () => {
  test('a marquee around words previews the rows, returns to Select and offers empty boxes as regions', async ({ page }) => {
    await review(page, async () => {
      await page.keyboard.press('e');
      const tool = page.getByLabel('Selection tool'), rows = page.locator('.scroller p');
      const { x, y } = (await rows.nth(1).boundingBox())!;
      await tool.selectOption('Marquee');
      await page.mouse.move(x - 3, y - 2); await page.mouse.down(); await page.mouse.move(x + 70, y + 58);
      await expect(ui(page, '.edit-workspace')).toContainText('2 items');
      await page.mouse.up();
      await expect(tool).toHaveValue('Select');
      const parts = page.getByLabel('Remove target or drawing').locator('option');
      await expect(parts).toHaveText(['2 selected', 'Remove: Line 2', 'Remove: Line 3']);
      await recorded(page, () => gesture(page, [x + 10, y + 8], [x + 20, y + 8]));
      for (const i of [1, 2]) await expect(rows.nth(i)).toHaveCSS('translate', '10px');
      await gesture(page, [900, 160], [960, 240]);
      await page.getByRole('button', { name: 'Use as region' }).click();
      await expect(parts).toHaveText(['1 selected', 'Remove: Region']);
    });
  });

  test('Reorder previews the gap and Shift+Up moves earlier instead of translating', async ({ page }) => {
    await review(page, async () => {
      await page.keyboard.press('e');
      const rows = page.locator('.scroller p'), { x, y } = (await rows.first().boundingBox())!;
      await mouseAt(page, rows.first());
      await page.getByLabel('Selection tool').selectOption('Reorder');
      await page.mouse.move(x + 10, y + 8); await page.mouse.down(); await page.mouse.move(x + 10, y + 60);
      await expect(ui(page, '.insertion-line')).toBeVisible();
      await recorded(page, () => page.mouse.up());
      await expect(rows.nth(1)).toHaveText('Line 1');
      await page.keyboard.press('Shift+ArrowUp');
      await expect(rows.first()).toHaveText('Line 1');
      await expect(rows.first()).toHaveCSS('translate', 'none');
      await expect(ui(page, '.edit-workspace')).not.toHaveAttribute('aria-busy', 'true');
      await recorded(page, () => page.getByRole('button', { name: 'Move later' }).click());
      await expect(rows.nth(1)).toHaveText('Line 1');
    });
  });

  test('wheel and a held reorder near the edge scroll Logs rather than the page', async ({ page }) => {
    await review(page, async () => {
      await page.keyboard.press('e');
      const list = page.locator('.scroller'), { x, y, height } = (await list.boundingBox())!;
      await page.mouse.move(x + 20, y + 22); await page.mouse.wheel(0, 32);
      const top = () => list.evaluate(el => el.scrollTop);
      await expect.poll(top).toBeGreaterThan(0);
      await page.mouse.click(x + 20, y + 22);
      await page.getByLabel('Selection tool').selectOption('Reorder');
      await page.mouse.down(); await page.mouse.move(x + 20, y + height - 4);
      await expect.poll(top).toBeGreaterThan(100);
      await recorded(page, () => page.mouse.up());
      expect(await page.evaluate(() => scrollY)).toBe(0);
    });
  });

  test('Reorder explains a mixed selection instead of moving a subset', async ({ page }) => {
    await review(page, async () => {
      await page.keyboard.press('e');
      const rows = page.locator('.scroller p'), { x, y } = (await rows.first().boundingBox())!;
      await mouseAt(page, rows.first());
      await page.keyboard.down('Shift'); await mouseAt(page, target(page)); await page.keyboard.up('Shift');
      await page.getByLabel('Selection tool').selectOption('Reorder');
      await gesture(page, [x + 10, y + 8], [x + 10, y + 40]);
      await expect(rows.first()).toHaveText('Line 1');
      await expect(ui(page, '.edit-menu')).toContainText('same group');
    });
  });

  test('a small card move persists and Select parent names the card', async ({ page }) => {
    await review(page, async () => {
      await page.keyboard.press('e');
      await mouseAt(page, page.locator('#title'));
      await page.getByRole('button', { name: 'Select parent' }).click();
      await page.mouse.move(34, 100);
      await expect(ui(page, '.edit-surface')).toHaveCSS('cursor', 'move');
      await expect(page.getByText('Agent settings · Card', { exact: true })).toBeVisible();
      await page.mouse.down(); await page.mouse.move(37, 100); await page.mouse.up();
      await expect(page.locator('.card').first()).toHaveCSS('translate', '3px');
    });
  });

  test('double-click edits only Delete, blank space clears without a point and bulk edit is explicit', async ({ page }) => {
    await review(page, async call => {
      await page.keyboard.press('e');
      const remove = page.getByTestId('agent-delete'), save = target(page);
      await mouseAt(page, save);
      await page.keyboard.down('Shift'); await mouseAt(page, remove); await page.keyboard.up('Shift');
      const { x, y } = (await remove.boundingBox())!;
      await page.mouse.dblclick(x + 8, y + 8);
      const field = page.getByLabel('Replacement text');
      await expect(field).toHaveValue('Delete');
      await field.fill('Remove'); await expect(save).toHaveText('Save draft');
      await recorded(page, () => field.press('Enter'));
      await page.mouse.click(910, 150);
      await expect(page.getByLabel('Remove target or drawing')).toBeHidden();
      await mouseAt(page, save);
      await page.keyboard.down('Shift'); await mouseAt(page, remove); await page.keyboard.up('Shift');
      await page.getByRole('button', { name: 'Replace text on 2 items' }).click();
      await field.fill('Review'); await expect(save).toHaveText('Review'); await expect(remove).toHaveText('Review');
      await field.press('Escape');
      await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
      expect((await call('wait_for_batch')).structuredContent).toMatchObject({
        notes: [{ targets: [{ testid: 'agent-delete' }], changes: [{ before: 'Delete', after: 'Remove' }] }],
      });
    });
  });

  test('resize shows rounded bounds, keyboard resizes both and delivery retains fractions', async ({ page }) => {
    await review(page, async call => {
      await page.keyboard.press('e');
      const save = target(page), remove = page.getByTestId('agent-delete');
      await save.evaluate(el => { el.style.width = '163.875px'; });
      await mouseAt(page, save);
      await page.keyboard.down('Shift'); await mouseAt(page, remove); await page.keyboard.up('Shift');
      const handle = page.getByTitle('Drag to resize'), { x, y } = (await handle.boundingBox())!;
      const before = (await remove.boundingBox())!;
      await page.mouse.move(x + 14, y + 14); await page.mouse.down(); await page.mouse.move(x + 27, y + 14);
      await expect(ui(page, '.edit-workspace')).toContainText(`177 × ${before.height}`);
      await recorded(page, () => page.mouse.up());
      await handle.focus(); await recorded(page, () => page.keyboard.press('Shift+ArrowRight'));
      expect((await remove.boundingBox())!.width).toBeCloseTo(before.width + 23, 1);
      await openNotes(page);
      await expect(notes(page)).toContainText('Width: 164px → 187px');
      await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
      const batch = (await call('wait_for_batch')).structuredContent as DeliveredBatch;
      expect(batch.notes[0].changes?.[0]).toMatchObject({ before: '163.875px', after: '186.875px' });
    });
  });

  test('Notes identifies an arrow-only instruction', async ({ page }) => {
    await review(page, async () => {
      await page.keyboard.press('e');
      await page.getByLabel('Selection tool').selectOption('Arrow');
      await gesture(page, [600, 270], [280, 160]);
      await page.getByLabel('Instruction', { exact: true }).fill('Here');
      await recorded(page, () => page.keyboard.press('Enter'));
      await openNotes(page);
      await expect(notes(page).locator('.loc')).toContainText('Arrow');
    });
  });
});

test('move, resize and nudges undo by gesture and deliver one revisable movement across reload', async ({ page }) => {
  await review(page, async call => {
    await page.keyboard.press('e');
    const card = page.locator('main section').first();
    await page.mouse.click(34, 100);
    const move = await recorded(page, () => gesture(page, [34, 100], [50, 108]));
    const handle = (await page.getByTitle('Drag to resize').boundingBox())!;
    const resize = await recorded(page, () => gesture(page, [handle.x + 8, handle.y + 8], [handle.x - 22, handle.y + 20]));
    for (const key of ['ArrowRight', 'ArrowRight', 'Shift+ArrowDown']) await page.keyboard.press(key);
    await expect(card).toHaveCSS('translate', '18px 18px');
    const workspace = ui(page, '.edit-workspace');
    await expect(workspace).not.toHaveAttribute('aria-busy', 'true');
    await page.reload();
    await expect(card).toHaveCSS('translate', '18px 18px');
    await ui(page, '.edit-surface').focus();
    for (const [i, value] of ['18px 8px', '17px 8px', '16px 8px', '17px 8px', '18px 8px', '18px 18px'].entries()) {
      await page.keyboard.press(i < 3 ? 'Control+z' : 'Control+Shift+z');
      await expect(card).toHaveCSS('translate', value);
      await expect(workspace).not.toHaveAttribute('aria-busy', 'true');
    }
    await openNotes(page);
    const movement = notes(page).locator(`[data-id="${move.id}"]`);
    await movement.getByTitle('Edit', { exact: true }).click();
    await movement.getByLabel('Horizontal (px)').fill('65');
    await movement.getByRole('button', { name: 'Save changes' }).click();
    await expect(movement.locator('.revise-edit')).toHaveCount(0);
    await expect(card).toHaveCSS('translate', '65px 18px');
    await ui(page, '.edit-surface').press('Control+z');
    await expect(workspace).not.toHaveAttribute('aria-busy', 'true');
    await expect(card).toHaveCSS('translate', '18px 18px', { timeout: 1500 });
    await page.keyboard.press('Control+Shift+z');
    await expect(workspace).not.toHaveAttribute('aria-busy', 'true');
    await expect(card).toHaveCSS('translate', '65px 18px');
    await notes(page).getByRole('button', { name: /^Submit/ }).click();
    const batch = (await call('wait_for_batch')).structuredContent as DeliveredBatch;
    expect(batch.notes).toMatchObject([
      { id: move.id, changes: [{ target: 0, property: 'translate', before: 'none', after: '65px 18px' }] },
      { id: resize.id, changes: resize.changes },
    ]);
    expect(batch.notes[0].revision).not.toBe(move.revision);
    await notes(page).getByTitle(/^Close panel/).click();
    await ui(page, '.edit-surface').focus();
    const next = await recorded(page, () => page.keyboard.press('ArrowRight'));
    expect(next.id).not.toBe(move.id);
    expect(next.changes).toMatchObject([{ before: '65px 18px', after: '66px 18px' }]);
    await call('update_note', { id: move.id, revision: batch.notes[0].revision, done: true });
    await Promise.all([page.waitForEvent('load'), call('finish_batch', { batchId: batch.id, message: 'Done' })]);
    await expect(card).toHaveCSS('translate', '66px 18px');
  });
});

async function startComment(page: Page, text: string) {
  await page.keyboard.press('c');
  await mouseAt(page, target(page));
  await draft(page).fill(text);
}

for (const detached of [false, true]) {
  test(`a comment keeps its original target when navigation ${detached ? 'removes' : 'reuses'} its element`, async ({ page }) => {
    await review(page, async () => {
      await target(page).evaluate(el => { el.textContent = 'First'; });
      await startComment(page, 'Keep the original pick');
      await target(page).evaluate((el, detached) => {
        history.pushState({}, '', '#/away');
        if (detached) el.remove();
        else el.textContent = 'Other Page Entry';
      }, detached);
      await expect(page).toHaveURL(/#\/away$/);
      const saved = await recorded(page, () => draft(page).press('Control+Enter'));
      expect(saved).toMatchObject({ page: '/', target: { text: 'First', testid: 'agent-save' } });
      expect(saved.target?.box?.[2]).toBeGreaterThan(0);
      expect(saved.target?.box?.[3]).toBeGreaterThan(0);
    });
  });
}

test('a nudge after query-only navigation records the current URL', async ({ page }) => {
  await review(page, async () => {
    await page.evaluate(() => history.replaceState({}, '', '?view=a'));
    await page.reload();
    await page.keyboard.press('e');
    await mouseAt(page, page.getByTestId('edit-heading'));
    await page.evaluate(() => history.pushState({}, '', '?view=b'));
    const saved = await recorded(page, () => page.keyboard.press('ArrowRight'));
    expect(saved.page).toBe('/');
    expect(new URL(saved.url).search).toBe('?view=b');
  }, upstreamFixtures.react);
});

async function seed(page: Page, override: Partial<NewNoteRequest['note']>, screenshot?: string): Promise<StoredNote> {
  const r = await page.request.post(new URL('/__redline/notes', page.url()).href, {
    headers: { 'x-redline': '1' },
    data: { note: { type: 'comment', body: 'Keep this', page: '/', url: page.url(), ...override }, screenshot },
  });
  expect(r.status()).toBe(201);
  return r.json();
}

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=';
const editTarget = { testid: 'agent-save', selector: '[data-testid="agent-save"]' };

const draftFields = {
  comment: '.pop textarea', text: '.pop textarea', sketch: '.rl-sketch-input', sketchGesture: '.tools .done',
  pencil: '.revise-edit textarea', reply: '.reply-box', selection: '[aria-label="Instruction"]',
  retarget: '[aria-label="Instruction"]', inline: '.edit-text', drag: '.edit-surface',
  nudge: '.edit-surface', colour: '[aria-label="Text colour"]',
} satisfies Record<WorkKind, string>;

for (const kind of Object.keys(draftFields) as WorkKind[]) {
  for (const transition of ['toolbar Submit', 'panel Submit', 'reload', 'SPA', 'Open page', 'switchMode', 'close']) {
    test(`work: ${kind} through ${transition}`, async ({ page }) => {
      await review(page, async call => {
        const here = await seed(page, { target: editTarget });
        const away = await seed(page, { page: '/#/away', url: new URL('#/away', page.url()).href });
        await page.reload();
        const bar = ui(page, '.bar');
        const card = notes(page).locator(`[data-id="${here.id}"]`);
        const open = notes(page).locator(`[data-id="${away.id}"]`).getByTitle('Open page');
        const submit = bar.getByRole('button', { name: /^Submit/ });
        let batchId = '';
        if (transition === 'reload') {
          await submit.click();
          batchId = ((await call('wait_for_batch')).structuredContent as DeliveredBatch).id;
        }
        await openNotes(page);
        await notes(page).getByRole('button', { name: /^All/ }).click();
        await expect(open).toBeVisible();
        const field = kind === 'reply' ? card.locator('.reply-box') : ui(page, draftFields[kind]);
        const body = `Exact ${kind} draft`;
        const selection = kind === 'selection' || kind === 'retarget';
        const panel = kind === 'reply' || kind === 'pencil';
        const submitAction = transition.endsWith('Submit');
        const leave = transition === 'switchMode' || transition === 'close';
        const flush = kind === 'colour' && transition !== 'reload' ||
          kind === 'nudge' && (leave || transition === 'SPA');
        if (kind === 'comment' || kind === 'text') {
          await bar.getByRole('button', { name: kind === 'comment' ? /^Comment/ : /^Text/ }).click();
          await mouseAt(page, target(page));
          if (kind === 'text') {
            await ui(page, '.ed').fill('Replacement');
            await ui(page, '.ed').press('Enter');
          }
        } else if (kind === 'sketch' || kind === 'sketchGesture') {
          await bar.getByRole('button', { name: /^Sketch/ }).click();
          if (kind === 'sketch') {
            await page.keyboard.press('4');
            await page.mouse.click(300, 320);
          } else {
            await page.mouse.move(300, 320);
            await page.mouse.down();
            await page.mouse.move(350, 370);
          }
        } else if (kind === 'pencil') await card.getByTitle('Edit', { exact: true }).click();
        else if (kind === 'retarget') await card.getByTitle('Edit selection and drawings').click();
        else if (!panel) {
          await bar.getByRole('button', { name: /^Edit/ }).click();
          await mouseAt(page, target(page));
          if (kind === 'inline') await ui(page, '.edit-surface').dispatchEvent('dblclick');
          if (kind === 'nudge') await page.keyboard.down('ArrowRight');
          if (kind === 'drag') {
            await page.mouse.down();
            const box = (await target(page).boundingBox())!;
            await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2);
          }
          if (kind === 'colour') await field.evaluate(input => {
            (input as HTMLInputElement).value = '#123456';
            input.dispatchEvent(new Event('input', { bubbles: true }));
          });
        }
        if (!['nudge', 'drag', 'colour', 'sketchGesture'].includes(kind)) await field.fill(body);
        const writes: string[] = [];
        page.on('request', r => {
          const path = new URL(r.url()).pathname;
          if (r.method() !== 'GET' && /^\/__redline\/(notes|submit)/.test(path)) writes.push(path);
        });
        const saved = flush ? page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/__redline/notes')) : undefined;
        // Keep the pointer/key held and the editor focused: a mouse click would settle it on blur first.
        const activate = async (selector: string) => ui(page, selector).dispatchEvent('click');
        if (submitAction) {
          if (transition === 'panel Submit' && !await notes(page).isVisible()) await openNotes(page);
          await activate(transition === 'toolbar Submit' ? '.bar .review > button:first-child' : '.panel footer .primary');
          if (flush) await expect(ui(page, '[role=status]')).toHaveText('submitted');
          else {
            await expect(ui(page, '.toast')).toContainText('Save or cancel your draft before submitting.');
            await expect(field).toBeFocused();
          }
        } else if (transition === 'reload') {
          const load = ['comment', 'reply'].includes(kind) ? page.waitForEvent('load') : undefined;
          await call('finish_batch', { batchId, message: 'Complete' });
          await load;
          await expect(ui(page, '[role=status]')).toHaveText('done: Complete');
        } else if (transition === 'SPA' || transition === 'Open page') {
          if (transition === 'SPA') await page.evaluate(() => history.pushState({}, '', '#/away'));
          else {
            if (!await notes(page).isVisible()) await openNotes(page);
            if (kind === 'pencil') page.once('dialog', dialog => dialog.dismiss());
            await open.dispatchEvent('click');
          }
          if (transition === 'SPA' || selection || kind === 'reply' || flush) {
            await expect(page).toHaveURL(/#\/away$/);
            if (!await notes(page).isVisible()) await openNotes(page);
            await expect(card.getByTitle('Open page')).toBeVisible();
            await page.goBack();
            await expect(open).toBeVisible();
          } else {
            await expect(field).toBeFocused();
            await expect(page).toHaveURL(/\/$/);
          }
        } else {
          await activate(transition === 'close' ? '.bar [aria-label="Close toolbar"]' : '.bar-modes button[title^="Edit "]');
          if (selection || panel || flush) {
            if (transition === 'close') await ui(page, '.launcher').click();
            if (selection) await bar.getByRole('button', { name: /^Edit/ }).click();
            if (panel && !await notes(page).isVisible()) await openNotes(page);
          } else await expect(field).toBeFocused();
        }
        if (saved) {
          expect(await (await saved).json()).toMatchObject({ page: '/', changes: [
            { after: kind === 'colour' ? '#123456' : '1px 0px' },
          ] });
        } else {
          await expect(field).toBeInViewport();
          if (kind === 'drag' || kind === 'nudge') await expect(target(page)).toHaveCSS('translate', kind === 'drag' ? '20px' : '1px');
          else if (kind === 'sketchGesture') {
            await page.mouse.up();
            await expect(ui(page, '.rl-sketch path').last()).toHaveAttribute('d', 'M300 320h50v50h-50Z');
          }
          else await expect(field).toHaveValue(kind === 'colour' ? '#123456' : body);
        }
        expect(writes).toEqual(flush ? ['/__redline/notes', ...submitAction ? ['/__redline/submit'] : []] : []);
      });
    });
  }
}

async function holdRequest(page: Page, path: string) {
  let intercepted!: () => void, release!: () => void;
  const reached = new Promise<void>(resolve => { intercepted = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/__redline/${path}`, async route => {
    intercepted();
    await held;
    await route.continue();
  }, { times: 1 });
  const response = page.waitForResponse(r => r.url().endsWith(`/__redline/${path}`));
  return { reached, release, response };
}

for (const action of ['Mark done', 'Reopen', 'Save changes', 'Discard edit', 'Delete']) {
  test(`held ${action} cannot change another tab’s newer instruction`, async ({ page, context }) => {
    await review(page, async () => {
      const n = await seed(page, { type: 'edit', target: editTarget, targets: [editTarget],
        changes: [{ target: 0, property: 'width', before: '90px', after: '100px' }] });
      const other = await context.newPage();
      await other.goto(page.url());
      await ui(other, '.launcher').click();
      for (const tab of [page, other]) {
        await openNotes(tab);
        await notes(tab).getByLabel(/Show done/).check();
      }
      if (action === 'Reopen') {
        await notes(page).getByTitle('Mark done').click();
        await expect(notes(page).getByTitle('Reopen')).toBeVisible();
      }
      const held = await holdRequest(page, `notes/${n.id}`);
      const editing = action === 'Save changes' || action === 'Discard edit';
      try {
        if (editing) {
          await notes(page).getByTitle('Edit', { exact: true }).click();
          await page.getByLabel('Note text').fill('Still mine');
          if (action === 'Discard edit') await page.getByLabel(/Width \(px\)/).fill('90');
          await notes(page).getByText('Save changes').click();
          if (action === 'Discard edit') await notes(page).getByText('Discard edit').click();
        } else {
          await notes(page).getByTitle(action, { exact: true }).click();
          if (action === 'Delete') await notes(page).getByRole('button', { name: 'Delete?' }).click();
        }
        await held.reached;
        await notes(other).getByTitle('Edit', { exact: true }).click();
        await other.getByLabel('Note text').fill('Newer instruction');
        await notes(other).getByText('Save changes').click();
        await expect(notes(other).locator('.body')).toHaveText('Newer instruction');
      } finally { held.release(); }
      const response = await held.response;
      expect(response.request().postDataJSON().revision).toBe(n.revision);
      expect(response.status()).toBe(409);
      await expect(ui(page, '.toast')).toContainText('This note changed');
      if (editing) await expect(page.getByLabel('Note text')).toHaveValue('Still mine');
      const snapshot = await page.request.get(new URL('/__redline/notes', page.url()).href);
      expect((await snapshot.json()).notes).toMatchObject([{ id: n.id, body: 'Newer instruction', done: false, type: 'edit' }]);
    });
  });
}

for (const next of ['Which label?', 'Which colour?']) {
  test(`held browser answer cannot reach the next question: ${next}`, async ({ page, context }) => {
    await review(page, async call => {
      await comment(page, target(page), 'First');
      const other = await context.newPage();
      await other.goto(page.url());
      await ui(other, '.launcher').click();
      await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
      const { id: batchId } = (await call('wait_for_batch')).structuredContent as DeliveredBatch;
      const first = call('ask_user', { question: 'Which label?' });
      const held = await holdRequest(page, 'answer');
      try {
        await page.getByLabel('Answer', { exact: true }).fill('Delayed');
        await page.getByText('Send answer').click();
        await held.reached;
        await other.getByLabel('Answer', { exact: true }).fill('Count');
        await other.getByText('Send answer').click();
        expect((await first).structuredContent).toEqual({ answer: 'Count' });
        const second = call('ask_user', { question: next });
        await expect.poll(async () => (await (await page.request.get(new URL('/__redline/review', page.url()).href)).json()).question).toBe(next);
        held.release();
        expect((await held.response).status()).toBe(409);
        await expect(page.getByLabel('Answer', { exact: true })).toHaveValue('');
        await page.getByLabel('Answer', { exact: true }).fill('Blue');
        await page.getByText('Send answer').click();
        expect((await second).structuredContent).toEqual({ answer: 'Blue' });
        await call('finish_batch', { batchId, message: 'Finished' });
        const listening = call('wait_for_batch');
        await expect(ui(page, '[role=status]')).toHaveText('done: Finished');
        await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
        expect((await listening).structuredContent).toMatchObject({ notes: [{ body: 'First' }] });
      } finally { held.release(); }
    });
  });
}

test('a delayed status response leaves the next question and its typed answer intact', async ({ page }) => {
  await review(page, async call => {
    await comment(page, target(page), 'First batch');
    const batch = call('wait_for_batch');
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    await batch;
    const first = call('ask_user', { question: 'First question?' });
    const answer = page.getByLabel('Answer', { exact: true });
    const form = ui(page, '.review-question');
    await expect(form).toContainText('First question?');

    let captured!: () => void, releaseStatus!: () => void, releaseAnswer!: () => void;
    let polledAgain!: () => void, releaseNext!: () => void;
    const capturedStatus = new Promise<void>(resolve => { captured = resolve; });
    const heldStatus = new Promise<void>(resolve => { releaseStatus = resolve; });
    const heldAnswer = new Promise<void>(resolve => { releaseAnswer = resolve; });
    const nextPoll = new Promise<void>(resolve => { polledAgain = resolve; });
    const heldNext = new Promise<void>(resolve => { releaseNext = resolve; });
    let requests = 0;
    await page.route('**/__redline/review', async route => {
      const number = ++requests;
      if (number === 1) {
        const response = await route.fetch();
        expect((await response.json()).question).toBe('First question?');
        captured();
        await heldStatus;
        await route.fulfill({ response });
      } else {
        // Hold the next poll before it can cover up a repaint from the stale response.
        if (number === 3) { polledAgain(); await heldNext; }
        await route.continue();
      }
    });
    await page.route('**/__redline/answer', async route => {
      const response = await route.fetch();
      await heldAnswer;
      await route.fulfill({ response });
    });
    try {
      await capturedStatus;
      await answer.fill('First answer');
      await page.getByText('Send answer').click();
      expect((await first).structuredContent).toEqual({ answer: 'First answer' });
      const second = call('ask_user', { question: 'Second question?' });
      void second.catch(() => {}); // The stdio client closes if an assertion fails before answering.
      const status = new URL('/__redline/review', page.url()).href;
      await expect.poll(async () => (await (await page.request.get(status)).json()).question).toBe('Second question?');
      releaseAnswer();
      await expect(form).toContainText('Second question?');
      await answer.fill('Second answer');
      releaseStatus();
      await nextPoll;
      await expect(form).toContainText('Second question?', { timeout: 1500 });
      await expect(answer).toHaveValue('Second answer');
      releaseNext();
      await page.getByText('Send answer').click();
      expect((await second).structuredContent).toEqual({ answer: 'Second answer' });
    } finally { releaseStatus(); releaseAnswer(); releaseNext(); }
  });
});

test('Parent and Page keep the same comment field, selection, screenshot choice and position', async ({ page }) => {
  await review(page, async () => {
    await startComment(page, 'Keep my exact text');
    const pop = ui(page, '.pop'), field = draft(page);
    const position = () => pop.evaluate(el => [(el as HTMLElement).style.left, (el as HTMLElement).style.top]);
    const before = await position();
    await pop.getByRole('checkbox').uncheck();
    await field.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(3, 7));
    for (const label of ['Parent', 'Page']) {
      await pop.getByRole('button', { name: new RegExp(`${label}$`) }).click();
      await expect(field).toHaveValue('Keep my exact text', { timeout: 800 });
      expect(await field.evaluate(el => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd])).toEqual([3, 7]);
      expect(await position()).toEqual(before);
      await expect(pop.getByRole('checkbox')).not.toBeChecked();
    }
    await expect(ui(page, '.hl')).toBeHidden();
  });
});

test('switching modes asks the reviewer to finish a nonempty draft', async ({ page }) => {
  await review(page, async () => {
    await startComment(page, 'Finish this first');
    const text = ui(page, '.bar').getByRole('button', { name: /^Text/ });
    await text.click();
    await expect(draft(page)).toHaveValue('Finish this first', { timeout: 800 });
    await expect(draft(page)).toBeFocused();
    await ui(page, '.pop').getByRole('button', { name: 'Cancel' }).click();
    await text.click();
    await expect(text).toHaveClass('on');
  });
});

test('both Submit buttons focus an unsaved comment without sending', async ({ page }) => {
  await review(page, async () => {
    await comment(page, target(page), 'Saved item');
    await openNotes(page);
    await startComment(page, 'Not saved yet');
    const requests: string[] = [];
    await page.route('**/__redline/submit', route => { requests.push(route.request().method()); return route.abort(); });
    for (const container of [ui(page, '.bar'), notes(page)]) {
      await container.getByRole('button', { name: /^Submit/ }).click();
      await expect(ui(page, '.toast')).toContainText('Save or cancel your draft before submitting.', { timeout: 800 });
      await expect(draft(page)).toBeFocused();
      expect(requests).toEqual([]);
    }
  });
});

test('a comment started while the agent works survives the completion reload', async ({ page }) => {
  await review(page, async call => {
    await comment(page, target(page), 'First batch');
    const batch = call('wait_for_batch');
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    const { id: batchId } = (await batch).structuredContent as DeliveredBatch;
    await startComment(page, 'Continue after reload');
    await ui(page, '.pop').getByRole('checkbox').uncheck();
    await Promise.all([page.waitForEvent('load'), call('finish_batch', { batchId, message: 'Finished' })]);
    await expect(draft(page)).toHaveValue('Continue after reload', { timeout: 1200 });
    await expect(ui(page, '.pop').getByRole('checkbox')).not.toBeChecked();
    const saved = page.waitForResponse(r => r.url().endsWith('/__redline/notes') && r.request().method() === 'POST');
    await draft(page).press('Control+Enter');
    expect(await (await saved).json()).toMatchObject({ body: 'Continue after reload', target: { testid: 'agent-save' } });
  });
});

for (const anotherRoute of [false, true]) test(`Submit returns to a suspended retarget revision ${anotherRoute ? 'on another route' : 'on this page'}`, async ({ page }) => {
  await review(page, async call => {
    const saved = await comment(page, target(page), 'Original target');
    await openNotes(page);
    await page.getByTitle('Edit selection and drawings').click();
    await mouseAt(page, page.getByTestId('agent-delete'));
    const field = page.getByLabel('Instruction', { exact: true });
    await field.fill('Retargeted instruction');
    const edit = ui(page, '.bar').getByRole('button', { name: /^Edit/ });
    await edit.click();
    await expect(field).toBeHidden();
    if (anotherRoute) await page.evaluate(() => history.pushState({}, '', '/second'));
    const submit = ui(page, '.bar').getByRole('button', { name: /^Submit/ });
    const posts: string[] = [];
    await page.route('**/__redline/submit', route => { posts.push(route.request().method()); return route.abort(); });
    await submit.click();
    if (anotherRoute) {
      await expect(page.getByRole('button', { name: 'Return to draft' })).toBeVisible({ timeout: 1500 });
      expect(posts).toEqual([]);
      await page.getByRole('button', { name: 'Return to draft' }).click();
      await expect(page).toHaveURL(/\/$/);
    } else await expect(ui(page, '.toast')).toContainText('Save or cancel your draft before submitting.', { timeout: 1500 });
    await expect(field).toBeFocused();
    expect(posts).toEqual([]);
    await field.press('Enter');
    await expect(field).toBeHidden();
    await page.unroute('**/__redline/submit');
    const batch = call('wait_for_batch');
    await submit.click();
    expect((await batch).structuredContent).toMatchObject({
      notes: [{ id: saved.id, body: 'Retargeted instruction', target: { testid: 'agent-delete' } }],
    });
  });
});

test('the selection editor keeps multiline instructions and Shift+Enter inserts a line break', async ({ page }) => {
  await review(page, async () => {
    const body = 'Change the label to:\nSave\n> not Publish';
    await comment(page, target(page), body);
    await openNotes(page);
    await page.getByTitle('Edit selection and drawings').click();
    const field = page.getByLabel('Instruction', { exact: true });
    await expect(field).toHaveValue(body, { timeout: 1500 });
    await field.press('Control+End');
    await field.press('Shift+Enter');
    await expect(field).toHaveValue(`${body}\n`);
    await mouseAt(page, page.getByTestId('agent-delete'));
    const response = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes('/__redline/notes/'));
    await field.press('Enter');
    expect(await (await response).json()).toMatchObject({ body, target: { testid: 'agent-delete' } });
  });
});

for (const saveFirst of [false, true]) test(`retarget saved ${saveFirst ? 'before' : 'after'} agent completion reaches the next batch`, async ({ page }) => {
  await review(page, async call => {
    const saved = await comment(page, target(page), 'First batch');
    const submit = ui(page, '.bar').getByRole('button', { name: /^Submit/ });
    const first = call('wait_for_batch');
    await submit.click();
    const delivered = (await first).structuredContent as DeliveredBatch;
    await openNotes(page);
    await page.getByTitle('Edit selection and drawings').click();
    await mouseAt(page, page.getByTestId('agent-delete'));
    const field = page.getByLabel('Instruction', { exact: true });
    await field.fill('Second batch');
    if (saveFirst) {
      await field.press('Enter');
      await expect(field).toBeHidden();
    }
    const reload = page.waitForEvent('load');
    const complete = { id: saved.id, revision: delivered.notes[0].revision, done: true, reply: 'First change done' };
    await call('update_note', complete);
    await call('finish_batch', { batchId: delivered.id, message: 'Finished' });
    if (!saveFirst) {
      await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 0' })).toBeVisible();
      await field.press('Enter');
    }
    await reload;
    expect((await call('update_note', complete)).content).toMatchObject([{ text: expect.stringContaining('[open]') }]);
    await expect(submit).toHaveText('Submit 1 note · 1 page', { timeout: 2500 });
    const second = call('wait_for_batch');
    await submit.click();
    expect((await second).structuredContent).toMatchObject({
      notes: [{ body: 'Second batch', target: { testid: 'agent-delete' }, reply: 'First change done' }],
    });
  });
});

test('a follow-up gesture stays on the first duplicate after changing its text', async ({ page }) => {
  await review(page, async () => {
    const buttons = page.locator('main button:not([data-testid])');
    await buttons.first().evaluate(el => el.after(el.cloneNode(true)));
    await page.keyboard.press('e');
    const b = (await buttons.first().boundingBox())!;
    await page.mouse.dblclick(b.x + 10, b.y + 10);
    await page.getByLabel('Replacement text').fill('Release');
    await expect(buttons).toHaveText(['Release', 'Publish']);
    const text = await recorded(page, () => page.keyboard.press('Enter'));
    expect(await buttons.allTextContents()).toEqual(['Release', 'Publish']);
    const move = await recorded(page, () => page.keyboard.press('ArrowRight'));
    await expect(buttons.first()).toHaveCSS('translate', '1px', { timeout: 1000 });
    expect(text.target?.anchorId).toBeTruthy();
    expect(move.target?.anchorId).toBe(text.target?.anchorId);
  });
});

test('source-normalized SvelteKit text saves and follow-up gestures keep the picked duplicate', async ({ page }) => {
  await review(page, async () => {
    const buttons = page.locator('.publish-actions button');
    await expect.poll(() => buttons.first().evaluate(el => '__svelte_meta' in el)).toBe(true);
    // Vite can report the source as an absolute file URL instead of a relative path.
    await buttons.first().evaluate((el, dir) => {
      const { loc } = (el as unknown as { __svelte_meta: { loc: { file: string } } }).__svelte_meta;
      loc.file = `file://${dir}/src/lib/EditZone.svelte`;
    }, upstreamFixtures.sveltekit.dir);
    await page.keyboard.press('e');
    const b = (await buttons.first().boundingBox())!;
    await page.mouse.dblclick(b.x + 10, b.y + 10);
    await page.getByLabel('Replacement text').fill('Release');
    await expect(buttons).toHaveText(['Release', 'Publish']);
    const request = page.waitForRequest(r => r.url().endsWith('/__redline/notes') && r.method() === 'POST');
    const saved = await recorded(page, () => page.keyboard.press('Enter'));
    const picked = (await request).postDataJSON().note.target;
    expect(saved.target?.source?.file).not.toBe(picked.source.file);
    expect(await buttons.allTextContents()).toEqual(['Release', 'Publish']);
    await recorded(page, () => page.keyboard.press('ArrowRight'));
    await expect(buttons.first()).toHaveCSS('translate', '1px', { timeout: 1000 });
    await expect(buttons.last()).toHaveCSS('translate', 'none');
  }, upstreamFixtures.sveltekit);
});

test('replacing a duplicate with the requested text preserves its markup and movement', async ({ page }) => {
  await review(page, async () => {
    const buttons = page.locator('main button:not([data-testid])');
    await buttons.first().evaluate(el => el.after(el.cloneNode(true)));
    await page.keyboard.press('e');
    const b = (await buttons.first().boundingBox())!;
    await page.mouse.dblclick(b.x + 10, b.y + 10);
    await page.getByLabel('Replacement text').fill('Release');
    await recorded(page, () => page.keyboard.press('Enter'));
    await recorded(page, () => page.keyboard.press('ArrowRight'));
    await buttons.first().evaluate(el => {
      const replacement = document.createElement('button');
      replacement.innerHTML = '<span>Release</span>';
      el.replaceWith(replacement);
    });
    await expect(buttons.first()).toHaveCSS('translate', '1px', { timeout: 1200 });
    await expect(buttons.last()).toHaveText('Publish');
    await expect(buttons.last()).toHaveCSS('translate', 'none');
    await expect(buttons.first().locator('span')).toHaveText('Release');
  });
});

test('a React sort that reuses the DOM nodes follows the recorded test ID', async ({ page }) => {
  await review(page, async () => {
    const a = page.getByTestId('choice-A'), b = page.getByTestId('choice-B');
    const firstSlot = await a.elementHandle();
    await page.keyboard.press('e');
    await mouseAt(page, a);
    await recorded(page, () => page.keyboard.press('ArrowRight'));
    await page.keyboard.press('Alt+Shift+KeyR');
    await page.getByRole('button', { name: 'Reverse choices' }).click();
    expect(await firstSlot!.getAttribute('data-testid')).toBe('choice-B');
    await expect(a).toHaveCSS('translate', '1px', { timeout: 1200 });
    await expect(b).toHaveCSS('translate', 'none');
  }, upstreamFixtures.react);
});

test('the pencil and retarget editors return to the active draft in either order', async ({ page }) => {
  await review(page, async () => {
    await comment(page, target(page), 'Original');
    await openNotes(page);
    const pencil = notes(page).getByTitle('Edit', { exact: true });
    const retarget = page.getByTitle('Edit selection and drawings');
    await pencil.click();
    const body = page.getByLabel('Note text');
    await body.fill('Pencil update');
    await retarget.click();
    await expect(body).toBeFocused({ timeout: 1000 });
    await expect(body).toHaveValue('Pencil update');
    await body.press('Escape');
    await retarget.click();
    const field = page.getByLabel('Instruction', { exact: true });
    await field.fill('Retarget update');
    await openNotes(page);
    await pencil.click();
    await expect(field).toBeFocused();
    await expect(body).toHaveCount(0);
    await expect(field).toHaveValue('Retarget update');
  });
});

test('the pencil on another route returns the reviewer to the suspended retarget draft', async ({ page }) => {
  await review(page, async () => {
    await comment(page, target(page), 'Original');
    await page.keyboard.press('e');
    await mouseAt(page, page.getByTestId('agent-delete'));
    const field = page.getByLabel('Instruction', { exact: true });
    await field.fill('New selection');
    await openNotes(page);
    await notes(page).getByRole('button', { name: /^All/ }).click();
    await page.getByTitle('Edit selection and drawings').click();
    await field.fill('Retarget draft');
    await page.evaluate(() => history.pushState({}, '', '/second'));
    await openNotes(page);
    await notes(page).getByTitle('Edit', { exact: true }).click();
    await expect(page.getByLabel('Note text')).toHaveCount(0, { timeout: 1500 });
    await expect(ui(page, '.toast')).toContainText('Return to /');
    await page.evaluate(() => history.back());
    await expect(field).toHaveValue('Retarget draft');
    await ui(page, '.edit-menu').getByRole('button', { name: 'Cancel' }).click();
    await expect(field).toHaveValue('New selection');
  });
});

test('an open pencil keeps its draft while SPA navigation refreshes other cards’ page actions', async ({ page }) => {
  await review(page, async () => {
    const one = await comment(page, target(page), 'One');
    const two = await comment(page, target(page), 'Two');
    await openNotes(page);
    await notes(page).getByRole('button', { name: /^All/ }).click();
    const first = notes(page).locator(`[data-id="${one.id}"]`);
    const second = notes(page).locator(`[data-id="${two.id}"]`);
    await first.getByTitle('Edit', { exact: true }).click();
    await page.getByLabel('Note text').fill('Draft One');
    await page.evaluate(() => history.pushState({}, '', '/second'));
    await expect(second.getByTitle('Edit selection and drawings')).toHaveCount(0, { timeout: 1500 });
    await expect(second.getByTitle('Open page')).toBeVisible();
    await expect(first.getByLabel('Note text')).toHaveValue('Draft One');
    await page.getByLabel('Note text').press('Escape');
    await second.getByTitle('Edit', { exact: true }).click();
    await expect(second.getByLabel('Note text')).toBeVisible();
    await expect(page.getByLabel('Instruction', { exact: true })).toBeHidden();
    await page.evaluate(() => history.back());
    await second.getByTitle('Edit selection and drawings').click();
    await expect(second.getByLabel('Note text')).toBeFocused();
  });
});

test('opening another page asks before discarding an open pencil revision', async ({ page }) => {
  await review(page, async () => {
    const here = await comment(page, target(page), 'One');
    const other = await seed(page, { page: '/#/away', url: new URL('#/away', page.url()).href });
    await openNotes(page);
    await notes(page).getByRole('button', { name: /^All/ }).click();
    const open = notes(page).locator(`[data-id="${other.id}"]`).getByTitle('Open page');
    await expect(open).toBeVisible();
    await notes(page).locator(`[data-id="${here.id}"]`).getByTitle('Edit', { exact: true }).click();
    const field = page.getByLabel('Note text');
    await field.fill('Keep my edit');
    let prompt = '';
    page.once('dialog', dialog => { prompt = dialog.message(); void dialog.dismiss(); });
    await open.click();
    await expect.poll(() => prompt, { timeout: 1500 }).toContain('Discard');
    await expect(field).toHaveValue('Keep my edit');
    await expect(field).toBeFocused();
    page.once('dialog', dialog => dialog.accept());
    await open.click();
    await expect(page).toHaveURL(/#\/away$/);
    await expect(field).toHaveCount(0);
    await notes(page).getByRole('button', { name: /^Submit/ }).click();
    await expect(ui(page, '[role=status]')).toHaveText('submitted');
  });
});

test('a focused reply sees a remote revision and an out-of-date done action is rejected', async ({ page, context }) => {
  await review(page, async () => {
    const saved = await comment(page, target(page), 'Original instruction');
    const other = await context.newPage();
    await other.goto(page.url());
    await ui(other, '.launcher').click();
    await openNotes(page);
    await openNotes(other);
    const reply = notes(page).locator('.reply-box');
    await reply.fill('Unsent reply');
    await notes(other).getByTitle('Edit', { exact: true }).click();
    await other.getByLabel('Note text').fill('New instruction');
    await notes(other).getByText('Save changes').click();
    await expect.soft(notes(page).locator('.body')).toHaveText('New instruction', { timeout: 3500 });
    await expect(reply).toHaveValue('Unsent reply');
    await expect(reply).toBeFocused();

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let intercepted!: () => void;
    const reached = new Promise<void>(resolve => { intercepted = resolve; });
    await page.route(`**/__redline/notes/${saved.id}`, async route => {
      intercepted();
      await held;
      await route.continue();
    });
    const done = notes(page).getByTitle('Mark done');
    const response = page.waitForResponse(r => r.url().endsWith(`/__redline/notes/${saved.id}`) && r.request().method() === 'PATCH');
    await done.click();
    await reached;
    try {
      await notes(other).getByTitle('Edit', { exact: true }).click();
      await other.getByLabel('Note text').fill('Newest instruction');
      await notes(other).getByText('Save changes').click();
      await expect(notes(other).locator('.body')).toHaveText('Newest instruction');
    } finally { release(); }
    expect((await response).status()).toBe(409);
    await expect(notes(page).locator('.body')).toHaveText('Newest instruction');
    await expect(done).toBeVisible();
    await expect(reply).toHaveValue('Unsent reply');
  });
});

test('a second tab cannot overwrite a revised width while saving its explanation', async ({ page, context }) => {
  await review(page, async () => {
    await seed(page, { type: 'edit', target: editTarget, targets: [editTarget],
      changes: [{ target: 0, property: 'width', before: '90px', after: '100px' }] });
    const other = await context.newPage();
    await other.goto(page.url());
    await ui(other, '.launcher').click();
    for (const tab of [page, other]) {
      await openNotes(tab);
      await notes(tab).getByTitle('Edit', { exact: true }).click();
      await expect(tab.getByLabel(/Width \(px\)/)).toHaveValue('100');
    }
    await page.getByLabel(/Width \(px\)/).fill('150');
    await notes(page).getByText('Save changes').click();
    await expect(target(other)).toHaveCSS('width', '150px');
    await other.getByLabel('Note text').fill('My explanation');
    const response = other.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes('/__redline/notes/'));
    await notes(other).getByText('Save changes').click();
    expect((await response).status()).toBe(409);
    await expect(ui(other, '.toast')).toContainText('This note changed');
    await expect(other.getByLabel('Note text')).toHaveValue('My explanation');
    await expect(target(other)).toHaveCSS('width', '150px');
  });
});

for (const structured of [false, true]) test(`${structured ? 'movement' : 'plain'} pencil revision survives agent completion`, async ({ page }) => {
  await review(page, async call => {
    const saved = structured ? await seed(page, { type: 'edit', target: editTarget, targets: [editTarget],
      changes: [{ target: 0, property: 'translate', before: 'none', after: '1px 0px' }] }) : await comment(page, target(page), 'Original');
    const submit = ui(page, '.bar').getByRole('button', { name: /^Submit/ });
    await expect(submit).toContainText('1 note');
    await submit.click();
    const batch = (await call('wait_for_batch')).structuredContent as DeliveredBatch;
    await openNotes(page);
    await notes(page).getByTitle('Edit', { exact: true }).click();
    if (structured) await page.getByLabel(/Horizontal/).fill('42');
    else await page.getByLabel('Note text').fill('Second batch');
    await call('update_note', { id: saved.id, revision: batch.notes[0].revision, done: true });
    await call('finish_batch', { batchId: batch.id, message: 'Finished' });
    await expect(ui(page, '[role=status]')).toHaveText('done: Finished');
    await expect(submit).toHaveText('Submit batch');
    await notes(page).getByText('Save changes').click();
    await expect(submit).toContainText('1 note', { timeout: 3000 });
    await submit.click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({ notes: [structured
      ? { changes: [{ after: '42px 0px' }] } : { body: 'Second batch' }] });
  });
});

test('a held nudge waits for release and save before completion reload', async ({ page }) => {
  await review(page, async call => {
    await comment(page, target(page), 'First');
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    const { id: batchId } = (await call('wait_for_batch')).structuredContent as DeliveredBatch;
    await page.keyboard.press('e');
    await mouseAt(page, page.getByTestId('agent-delete'));
    await page.keyboard.down('ArrowRight');
    await call('finish_batch', { batchId, message: 'Finished' });
    await expect(ui(page, '[role=status]')).toHaveText('done: Finished');
    await expect(page.getByTestId('agent-delete')).toHaveCSS('translate', '1px', { timeout: 1200 });
    await Promise.all([page.waitForEvent('load'), page.keyboard.up('ArrowRight')]);
    await expect(page.getByTestId('agent-delete')).toHaveCSS('translate', '1px');
  });
});

test('narrow panel Submit reveals the focused instruction', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await review(page, async () => {
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const field = page.getByLabel('Instruction', { exact: true });
    await field.fill('Still writing');
    await openNotes(page);
    await notes(page).getByRole('button', { name: /^Submit/ }).click();
    await expect(field).toBeFocused();
    await field.click({ trial: true, timeout: 1200 });
  });
});

test('initial mixed colour edit pins and submits only changed targets', async ({ page }) => {
  await review(page, async call => {
    await target(page).evaluate(el => el.style.backgroundColor = 'red');
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const changed = page.getByTestId('agent-delete');
    await page.keyboard.down('Shift'); await mouseAt(page, changed); await page.keyboard.up('Shift');
    await recorded(page, () => page.getByLabel('Background').fill('#ff0000'));
    expect.soft((await ui(page, '.pin').boundingBox())!.x).toBeGreaterThan((await changed.boundingBox())!.x);
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({ notes: [{
      target: { testid: 'agent-delete' }, targets: [{ testid: 'agent-delete' }], changes: [{ target: 0, after: '#ff0000' }],
    }] });
  });
});

test('discard warns about a pending reply and clears it only on confirmation', async ({ page }) => {
  await review(page, async () => {
    await seed(page, { type: 'edit', target: editTarget, targets: [editTarget],
      changes: [{ target: 0, property: 'width', before: '100px', after: '120px' }] });
    await openNotes(page);
    await notes(page).locator('.reply-box').fill('Still writing');
    await notes(page).getByTitle('Edit', { exact: true }).click();
    await page.getByLabel(/Width \(px\)/).fill('100');
    await notes(page).getByText('Save changes').click();
    await expect.soft(notes(page)).toContainText('unsent reply', { timeout: 800 });
    await expect(notes(page).locator('.reply-box')).toHaveValue('Still writing');
    await notes(page).getByText('Discard edit').click();
    await expect(notes(page).locator('.card')).toHaveCount(0);
    expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain('Still writing');
  });
});

test('deleting the note closes the pencil revision', async ({ page }) => {
  await review(page, async () => {
    await comment(page, target(page), 'Delete me');
    await openNotes(page);
    await notes(page).getByTitle('Edit', { exact: true }).click();
    await page.getByLabel('Note text').fill('Unsaved');
    await notes(page).getByTitle('Delete', { exact: true }).click();
    await notes(page).getByRole('button', { name: 'Delete?' }).click();
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 0' })).toBeVisible();
    await expect(notes(page).locator('.card')).toHaveCount(0, { timeout: 1200 });
  });
});

test('nudging a percentage translate moves one pixel and revises in real pixels', async ({ page }) => {
  await review(page, async () => {
    await target(page).evaluate(el => { el.style.width = '200px'; el.style.translate = '50%'; });
    const left = (await target(page).boundingBox())!.x;
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const saved = await recorded(page, () => page.keyboard.press('ArrowRight'));
    expect((await target(page).boundingBox())!.x - left).toBeCloseTo(1);
    expect(saved.changes?.[0].before).toBe('50%');
    await openNotes(page);
    await expect(notes(page).locator('.change-summary')).toHaveText(/Right 1px$/, { timeout: 1000 });
    const card = notes(page).locator(`[data-id="${saved.id}"]`);
    await card.getByTitle('Edit', { exact: true }).click();
    const horizontal = card.getByLabel('Horizontal (px)');
    await expect(horizontal).toHaveValue('101');
    await horizontal.fill('107');
    await card.getByRole('button', { name: 'Save changes' }).click();
    await expect(card.locator('.change-summary')).toHaveText(/Right 7px$/);
    expect((await target(page).boundingBox())!.x - left).toBeCloseTo(7);
  });
});

test('dragging a calc translate adds the pointer distance to the real offset', async ({ page }) => {
  await review(page, async () => {
    await target(page).evaluate(el => { el.style.width = '200px'; el.style.translate = 'calc(50% + 10px) 10%'; });
    const b = (await target(page).boundingBox())!;
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const saved = await recorded(page, () => gesture(page, [b.x + 20, b.y + 10], [b.x + 32, b.y + 18]));
    const moved = (await target(page).boundingBox())!;
    expect(moved.x - b.x).toBeCloseTo(12);
    expect(moved.y - b.y).toBeCloseTo(8);
    expect(saved.changes?.[0].before).toBe('calc(50% + 10px) 10%');
  });
});

test('a sketch label being typed survives batch completion and can still be saved', async ({ page }) => {
  await review(page, async call => {
    await comment(page, target(page), 'First batch');
    const batch = call('wait_for_batch');
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    const { id: batchId } = (await batch).structuredContent as DeliveredBatch;
    await page.keyboard.press('s');
    await page.keyboard.press('4');
    await page.mouse.click(820, 225);
    const label = ui(page, '.rl-sketch-input');
    await label.fill('Keep this label');
    await call('finish_batch', { batchId, message: 'Finished' });
    await expect(ui(page, '[role=status]')).toHaveText('done: Finished');
    await expect(label).toHaveValue('Keep this label', { timeout: 1500 });
    await label.press('Enter');
    await expect(ui(page, '.rl-sketch text')).toHaveText('Keep this label');
    await page.keyboard.press('Enter');
    const saved = await recorded(page, () => draft(page).press('Control+Enter'));
    expect(saved).toMatchObject({ type: 'sketch', sketch: expect.any(String) });
  });
});

test('the first rectangle survives completion while the drawing pointer is held', async ({ page }) => {
  await review(page, async call => {
    await comment(page, target(page), 'First batch');
    const batch = call('wait_for_batch');
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    const { id: batchId } = (await batch).structuredContent as DeliveredBatch;
    await page.keyboard.press('s');
    const outline = ui(page, '.rl-sketch path').last();
    await page.mouse.move(820, 225);
    await page.mouse.down();
    await page.mouse.move(940, 315);
    await expect(outline).toHaveAttribute('d', 'M820 225h120v90h-120Z');
    await call('finish_batch', { batchId, message: 'Finished' });
    await expect(ui(page, '[role=status]')).toHaveText('done: Finished');
    await page.mouse.up();
    await expect(outline).toHaveAttribute('d', 'M820 225h120v90h-120Z', { timeout: 1500 });
    await page.keyboard.press('Enter');
    const loaded = page.waitForEvent('load');
    const saved = await recorded(page, () => draft(page).press('Control+Enter'));
    expect(saved).toMatchObject({ type: 'sketch', sketch: expect.any(String) });
    const svg = await page.request.get(new URL(`/__redline/assets/${saved.sketch!.split('/').pop()}`, page.url()).href);
    expect(await svg.text()).toContain('M820 225h120v90h-120Z');
    await loaded;
  });
});

test('an instruction remains visible and cancellable after removing its last selected part', async ({ page }) => {
  await review(page, async () => {
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const field = page.getByLabel('Instruction', { exact: true });
    await field.fill('Keep my instruction');
    await page.getByLabel('Remove target or drawing').selectOption({ index: 1 });
    await expect(field).toBeVisible({ timeout: 1500 });
    await expect(field).toHaveValue('Keep my instruction');
    const menu = ui(page, '.edit-menu');
    await expect(menu.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    await menu.getByRole('button', { name: 'Clear' }).click();
    await expect(field).toBeHidden();
  });
});

test('reply drafts survive the filter, refresh, panel close, and a failed send', async ({ page }) => {
  await review(page, async () => {
    const n = await comment(page, target(page), 'Thread');
    await openNotes(page);
    const panel = notes(page), card = panel.locator(`[data-id="${n.id}"]`), reply = card.locator('.reply-box');
    await reply.fill('Later reply');
    await panel.getByRole('button', { name: /^All/ }).click();
    await expect(reply).toHaveValue('Later reply', { timeout: 800 });
    await panel.getByTitle(/^Close panel/).click();
    await openNotes(page);
    await page.reload();
    await expect(reply).toHaveValue('Later reply');
    const route = '**/__redline/notes/' + n.id;
    await page.route(route, r => r.fulfill({ status: 500, json: { error: 'Offline' } }), { times: 1 });
    await card.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(ui(page, '.toast')).toContainText('Offline');
    await expect(reply).toHaveValue('Later reply');
    await reply.press('Control+Enter');
    await expect(card.locator('.msg')).toHaveText(/Later reply/);
    await expect(reply).toHaveValue('');
  });
});

for (const structured of [false, true]) {
  test(`${structured ? 'structured revision' : 'note text'} cancels on Escape and saves exactly once on Ctrl+Enter`, async ({ page }) => {
    await review(page, async () => {
      await seed(page, structured ? { type: 'edit', target: editTarget, targets: [editTarget], changes: [{ target: 0, property: 'width', before: '100px', after: '120px' }] } : {});
      await openNotes(page);
      const card = notes(page).locator('.card'), edit = card.getByTitle('Edit', { exact: true });
      const patches: string[] = [];
      page.on('request', r => { if (r.method() === 'PATCH') patches.push(r.postData()!); });
      await edit.click();
      const body = card.locator('textarea:not(.reply-box)');
      await body.fill('Cancelled');
      await body.press('Escape');
      await expect(card.locator('.body')).toHaveText('Keep this', { timeout: 800 });
      expect(patches).toEqual([]);
      await edit.click();
      await body.fill('Exactly once');
      await body.press('Control+Enter');
      await expect(card.locator('.body')).toHaveText('Exactly once', { timeout: 800 });
      expect(patches.map(p => JSON.parse(p).body)).toEqual(['Exactly once']);
    });
  });
}

test('revision drops normalized no-ops and offers to discard a fully reverted edit with its discussion intact', async ({ page }) => {
  await review(page, async () => {
    const n = await seed(page, { type: 'edit', target: editTarget, targets: [editTarget], changes: [
      { target: 0, property: 'siblingIndex', before: '03', after: '4' },
      { target: 0, property: 'display', before: 'inline-block', after: 'none' },
    ], messages: [{ body: 'Keep this reply' }] });
    await openNotes(page);
    const card = notes(page).locator('.card');
    await card.getByTitle('Edit', { exact: true }).click();
    const position = card.locator('input[type=number]');
    await position.fill((await position.getAttribute('min')) === '0' ? '3' : '4');
    const update = page.waitForResponse(r => r.url().endsWith(n.id) && r.request().method() === 'PATCH');
    await card.getByRole('button', { name: 'Save changes' }).click();
    expect((await (await update).json()).changes).toEqual([{ target: 0, property: 'display', before: 'inline-block', after: 'none' }]);
    await card.getByTitle('Edit', { exact: true }).click();
    await card.getByLabel(/Remove/).uncheck();
    await card.getByRole('button', { name: 'Save changes' }).click();
    await card.getByRole('button', { name: 'Discard edit' }).click();
    await expect(target(page)).toBeVisible();
    await notes(page).getByLabel(/Show done/).check();
    await expect(card.locator('.msg')).toHaveText(/Keep this reply/);
    await expect(card.locator('.diff')).toHaveCount(0);
  });
});

test('revising an edit replaces its screenshot or labels the unavailable recapture', async ({ page }) => {
  await review(page, async () => {
    const n = await seed(page, { type: 'edit', target: editTarget, targets: [editTarget], changes: [
      { target: 0, property: 'background-color', before: '#ffffff', after: '#ff0000' },
    ] }, png);
    await openNotes(page);
    const card = notes(page).locator('.card'), asset = new URL(`/__redline/assets/${n.id}.png`, page.url()).href;
    const before = await (await page.request.get(asset)).body();
    await card.getByTitle('Edit', { exact: true }).click();
    await card.locator('.revise-edit input[type=color]').fill('#adeacf');
    await card.getByRole('button', { name: 'Save changes' }).click();
    await expect(card.locator('.revise-edit')).toHaveCount(0);
    await expect(target(page)).toHaveCSS('background-color', 'rgb(173, 234, 207)');
    const after = await (await page.request.get(asset)).body();
    expect(after.equals(before)).toBe(false);
    const bounds = (await target(page).boundingBox())!;
    const pixel = await card.locator('img').evaluate(async (element, [x, y]) => {
      const image = element as HTMLImageElement;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const scale = image.naturalWidth / innerWidth;
      return [...context.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data];
    }, [bounds.x + 8, bounds.y + 6]);
    expect(pixel).toEqual([173, 234, 207, 255]);

    await target(page).evaluate(el => el.remove());
    await card.getByTitle('Edit', { exact: true }).click();
    await card.locator('.revise-edit input[type=color]').fill('#115533');
    await card.getByRole('button', { name: 'Save changes' }).click();
    await expect(card.getByText('Original capture', { exact: true })).toBeVisible();
    expect((await (await page.request.get(asset)).body()).equals(after)).toBe(true);
  });
});

test('the Edit swatch follows a Notes colour revision and can select the old colour again', async ({ page }) => {
  await review(page, async () => {
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const picker = page.getByLabel('Background', { exact: true });
    const red = await recorded(page, () => picker.fill('#ff0000'));
    await openNotes(page);
    const card = notes(page).locator(`[data-id="${red.id}"]`);
    await card.getByTitle('Edit', { exact: true }).click();
    await card.locator('input[type=color]').fill('#0000ff');
    await card.getByRole('button', { name: 'Save changes' }).click();
    await expect(target(page)).toHaveCSS('background-color', 'rgb(0, 0, 255)');
    await expect(picker).toHaveValue('#0000ff', { timeout: 1500 });
    await notes(page).getByTitle(/^Close panel/).click();
    const again = await recorded(page, () => picker.fill('#ff0000'));
    expect(again.id).toBe(red.id);
    expect(again.changes).toEqual([{ target: 0, property: 'background-color', before: 'rgb(255, 255, 255)', after: '#ff0000' }]);
    await ui(page, '.edit-surface').press('Control+z');
    await expect(target(page)).toHaveCSS('background-color', 'rgb(0, 0, 255)');
  });
});

test('an overlapping edit after Submit cannot be mistaken for the submitted edit’s revision screenshot', async ({ page }) => {
  await review(page, async call => {
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const picker = page.getByLabel('Background');
    const red = await recorded(page, () => picker.fill('#ff0000'));
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    const green = await recorded(page, () => picker.fill('#00ff00'));
    expect(green.id).not.toBe(red.id);
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({ notes: [{ id: red.id, revision: red.revision }] });
    const bounds = (await target(page).boundingBox())!;
    await openNotes(page);
    const card = notes(page).locator(`[data-id="${red.id}"]`);
    await card.getByTitle('Edit', { exact: true }).click();
    await card.locator('input[type=color]').fill('#0000ff');
    await card.getByRole('button', { name: 'Save changes' }).click();
    await expect(card.locator('.revise-edit')).toHaveCount(0);
    const original = await card.getByText('Original capture', { exact: true }).isVisible();
    const pixel = await card.locator('img').evaluate(async (image: HTMLImageElement, [x, y]) => {
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return [...context.getImageData(x, y, 1, 1).data];
    }, [bounds.x + 8, bounds.y + 6].map(Math.round));
    expect(pixel).toEqual(original ? [255, 0, 0, 255] : [0, 0, 255, 255]);
    await expect(target(page)).toHaveCSS('background-color', 'rgb(0, 255, 0)');
  });
});

test('re-picking part of a group revises its own value and undo restores a compacted target', async ({ page }) => {
  await review(page, async call => {
    await page.keyboard.press('e');
    const a = target(page), b = page.getByTestId('agent-delete');
    await mouseAt(page, a);
    await page.keyboard.down('Shift'); await mouseAt(page, b); await page.keyboard.up('Shift');
    const group = await recorded(page, () => page.keyboard.press('ArrowRight'));
    await ui(page, '.edit-menu').getByText('Clear').click();
    await mouseAt(page, a);
    await page.keyboard.press('ArrowLeft');
    const idle = () => expect(ui(page, '.edit-workspace')).not.toHaveAttribute('aria-busy', 'true');
    await idle();
    await expect(a).toHaveCSS('translate', 'none');
    await expect(b).toHaveCSS('translate', '1px');
    await page.keyboard.press('Control+z');
    await idle();
    await expect(a).toHaveCSS('translate', '1px');
    await page.keyboard.press('ArrowRight');
    await idle();
    await ui(page, '.bar').getByRole('button', { name: /^Submit/ }).click();
    expect((await call('wait_for_batch')).structuredContent).toMatchObject({ notes: [{
      id: group.id, targets: [{ testid: 'agent-save' }, { testid: 'agent-delete' }],
      changes: [{ target: 0, before: 'none', after: '2px 0px' }, { target: 1, before: 'none', after: '1px 0px' }],
    }] });
  });
});

test('reverting the primary part moves the edit and its pin to the remaining target', async ({ page }) => {
  await review(page, async call => {
    await page.keyboard.press('e');
    await mouseAt(page, target(page));
    const remaining = page.getByTestId('agent-delete');
    await page.keyboard.down('Shift'); await mouseAt(page, remaining); await page.keyboard.up('Shift');
    const saved = await recorded(page, () => page.getByLabel('Background').fill('#123456'));
    const pin = ui(page, '.pin');
    const original = (await pin.boundingBox())!;
    await openNotes(page);
    const card = notes(page).locator(`[data-id="${saved.id}"]`);
    await card.getByTitle('Edit', { exact: true }).click();
    await card.locator('input[type=color]').first().fill('#ffffff');
    const patched = page.waitForResponse(r => r.url().endsWith(`/__redline/notes/${saved.id}`) && r.request().method() === 'PATCH');
    await card.getByRole('button', { name: 'Save changes' }).click();
    const revised = await (await patched).json();
    await expect(card.locator('.revise-edit')).toHaveCount(0);
    await expect.poll(async () => (await pin.boundingBox())!.x, { timeout: 1500 }).toBeGreaterThan(original.x + 30);
    const batch = call('wait_for_batch');
    await notes(page).getByRole('button', { name: /^Submit/ }).click();
    expect((await batch).structuredContent).toMatchObject({ notes: [{
      target: { testid: 'agent-delete' }, changes: [{ property: 'background-color', after: '#123456' }],
    }] });
    expect(saved.targets?.[1]?.anchorId).toBeTruthy();
    expect(revised.target.anchorId).toBe(saved.targets?.[1]?.anchorId);
    expect(revised.targets.map((target: { anchorId: string }) => target.anchorId)).toEqual([revised.target.anchorId]);
  });
});

test('edit summaries use ordinals, movement directions and colour swatches without changing batch values', async ({ page }) => {
  await review(page, async call => {
    const changes = [
      { target: 0, property: 'siblingIndex', before: '3', after: '4' },
      { target: 0, property: 'translate', before: 'none', after: '13px 25px' },
      { target: 0, property: 'color', before: '#000000', after: '#ff0000' },
    ] as const;
    await seed(page, { type: 'edit', target: editTarget, targets: [editTarget], changes: [...changes] });
    await openNotes(page);
    await expect(notes(page).locator('.card')).toHaveCount(1);
    await expect(notes(page)).toContainText('Move from 4th to 5th', { timeout: 800 });
    await expect(notes(page)).toContainText('Right 13px, down 25px');
    await expect(notes(page).locator('.colour-swatch')).toHaveCount(2);
    const batch = call('wait_for_batch');
    await notes(page).getByRole('button', { name: /^Submit/ }).click();
    expect((await batch).structuredContent).toMatchObject({ notes: [{ changes }] });
  });
});

test('keyboard focus reveals named note actions with a visible ring and a comfortable target', async ({ page }) => {
  await review(page, async () => {
    await seed(page, { target: editTarget });
    await openNotes(page);
    const panel = notes(page), action = panel.getByTitle('Edit', { exact: true });
    await page.mouse.move(20, 400);
    await action.locator('xpath=preceding-sibling::button[1]').focus();
    await page.keyboard.press('Tab');
    await expect(action).toBeFocused();
    await expect(panel.locator('.acts')).toHaveCSS('opacity', '1', { timeout: 800 });
    await expect(action).toHaveAccessibleName('Edit');
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(28);
    expect(await action.evaluate(e => getComputedStyle(e).outlineStyle)).not.toBe('none');
  });
});

test('whole-page notes have no jump here; a region note scrolls and highlights', async ({ page }) => {
  await review(page, async () => {
    const whole = await seed(page, { whole: true }), region = await seed(page, { regions: [[90, 1100, 50, 60]] });
    await page.locator('body').evaluate(el => el.style.minHeight = '1500px');
    await openNotes(page);
    const here = notes(page).locator(`[data-id="${whole.id}"]`), there = notes(page).locator(`[data-id="${region.id}"]`);
    await expect(here).toBeVisible();
    await expect.soft(here.getByTitle('Show on page')).toHaveCount(0, { timeout: 800 });
    await there.getByTitle('Show on page').click();
    await expect.poll(() => page.evaluate(() => scrollY), { timeout: 1200 }).toBeGreaterThan(400);
    await expect(ui(page, '.hl')).toBeVisible();
    await expect(ui(page, '.hl')).toHaveCSS('width', '50px');
  });
});

test('Escape dismisses screenshot zoom before Notes and restores keyboard focus', async ({ page }) => {
  await review(page, async () => {
    await seed(page, { whole: true }, png);
    await openNotes(page);
    const panel = notes(page);
    await panel.locator('.card img').click();
    await expect(ui(page, '.zoom')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ui(page, '.zoom')).toBeHidden({ timeout: 800 });
    await expect(panel).toBeVisible();
    const thumb = panel.getByRole('button', { name: /Enlarge screenshot/ });
    await expect(thumb).toBeFocused();
    await thumb.press('Enter');
    await expect(ui(page, '.zoom')).toBeVisible();
  });
});

async function holdPoll(page: Page) {
  let release!: () => void, arrive!: () => void;
  const held = new Promise<void>(resolve => { arrive = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let delivered = false;
  await page.route('**/__redline/notes', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    if (response.status() === 200) {
      arrive();
      await gate;
      delivered = true;
    }
    await route.fulfill({ response });
  });
  return async () => {
    await held;
    release();
    await page.waitForResponse(r => delivered && r.url().endsWith('/__redline/notes') && r.status() === 304);
  };
}

for (const blocker of ['picker', 'editor']) {
  test(`a held poll followed by 304 refreshes controls after closing the ${blocker}`, async ({ page }) => {
    await review(page, async () => {
      await page.keyboard.press('e');
      await mouseAt(page, target(page));
      const picker = page.getByLabel('Background', { exact: true });
      await expect(picker).toHaveValue('#ffffff');
      if (blocker === 'picker') {
        await picker.click();
        await expect(ui(page, 'input:open')).toBeFocused();
      } else {
        const box = (await target(page).boundingBox())!;
        await page.mouse.dblclick(box.x + 10, box.y + 10);
        await expect(ui(page, '.edit-text')).toBeFocused();
      }
      const deliver = await holdPoll(page);
      await seed(page, { type: 'edit', target: editTarget, targets: [editTarget],
        changes: [{ target: 0, property: 'background-color', before: '#ffffff', after: '#123456' }] });
      await deliver();
      await expect(target(page)).toHaveCSS('background-color', 'rgb(18, 52, 86)');
      await expect(picker).toHaveValue('#ffffff');
      await page.keyboard.press('Escape');
      await expect(picker).toHaveValue('#123456', { timeout: 1500 });
    });
  });
}

test('closing screenshot zoom renders a note completed while zoom was open', async ({ page }) => {
  await review(page, async call => {
    const saved = await seed(page, { whole: true }, png);
    await openNotes(page);
    const panel = notes(page), card = panel.locator('.card');
    await card.locator('img').click();
    await expect(ui(page, '.zoom')).toBeVisible();
    const deliver = await holdPoll(page);
    await call('update_note', { id: saved.id, revision: saved.revision, done: true });
    await deliver();
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 0' })).toBeVisible();
    await expect(card).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ui(page, '.zoom')).toBeHidden();
    await expect(card).toHaveCount(0, { timeout: 2500 });
    await expect(panel).toBeVisible();
  });
});

test('closing screenshot zoom updates card actions after SPA navigation', async ({ page }) => {
  await review(page, async () => {
    const saved = await seed(page, { target: editTarget, targets: [editTarget] }, png);
    await openNotes(page);
    await notes(page).getByRole('button', { name: /^All/ }).click();
    const card = notes(page).locator(`[data-id="${saved.id}"]`);
    await expect(card.getByTitle('Show on page')).toBeVisible();
    await expect(card.getByTitle('Edit selection and drawings')).toBeVisible();
    await card.getByRole('button', { name: /Enlarge screenshot/ }).click();
    await expect(ui(page, '.zoom')).toBeVisible();
    await page.evaluate(() => history.pushState({}, '', '#/away'));
    await page.keyboard.press('Escape');
    await expect(card.getByTitle('Open page')).toBeVisible();
    await expect(card.getByTitle('Show on page')).toHaveCount(0);
    await expect(card.getByTitle('Edit selection and drawings')).toHaveCount(0);
  });
});

test('both Submit buttons show the app-wide note and page totals even on the This page filter', async ({ page }) => {
  await review(page, async () => {
    await seed(page, { whole: true });
    await seed(page, { whole: true, page: '/second', url: new URL('/second', page.url()).href });
    await seed(page, { whole: true, page: '/second', url: new URL('/second', page.url()).href });
    await openNotes(page);
    await expect(notes(page).locator('.card')).toHaveCount(1);
    for (const container of [ui(page, '.bar'), notes(page)]) {
      await expect(container.getByRole('button', { name: /^Submit/ })).toHaveText('Submit 3 notes · 2 pages', { timeout: 800 });
    }
  });
});
