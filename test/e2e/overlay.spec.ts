// Overlay behaviour on a plain Vite page (test/fixtures/vanilla).
import { test } from './proxied.ts';
import { expect } from '@playwright/test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { FIXTURES } from './fixtures.ts';
import { assetExists, comment, gesture, mouseAt, openOverlay, readPage, recorded, resetNotes, ui, waitForSave } from './helpers.ts';

const f = FIXTURES.vanilla;
test.beforeEach(() => resetNotes(f));

test('one instruction combines distinct picks, a marquee, a region and directed drawings; retarget before submitting', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('e');
  const leaked: string[] = [];
  await page.exposeFunction('appInput', (type: string) => leaked.push(type));
  await page.evaluate(() => {
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'click', 'keydown', 'keyup', 'input']) {
      document.addEventListener(type, () => (window as unknown as { appInput(type: string): void }).appInput(type), true);
    }
  });
  const tool = page.getByLabel('Selection tool'), field = page.getByLabel('Instruction', { exact: true });
  const title = page.locator('#title'), save = page.getByTestId('agent-save'), remove = page.getByTestId('agent-delete');
  const titleBox = (await title.boundingBox())!;
  await page.mouse.click(titleBox.x + 400, titleBox.y + 8);
  const fieldBox = (await field.boundingBox())!;
  expect(fieldBox.y - titleBox.y).toBeLessThan(100);
  await page.keyboard.down('Control'); await mouseAt(page, remove); await page.keyboard.up('Control');
  await tool.selectOption('Marquee');
  const b = (await save.boundingBox())!;
  await page.keyboard.down('Shift');
  await gesture(page, [b.x - 1, b.y - 2], [b.x + b.width + 1, b.y + b.height + 2]);
  await page.keyboard.up('Shift');
  await tool.selectOption('Region'); await gesture(page, [820, 110], [900, 175]);
  await tool.selectOption('Arrow'); await gesture(page, [850, 310], [800, 270]);
  await tool.selectOption('Line'); await gesture(page, [780, 445], [920, 455]);
  await tool.selectOption('Pen'); await gesture(page, [800, 620], [920, 635]);
  await tool.selectOption('Label'); await page.mouse.click(750, 300);
  await page.getByLabel('Drawing label').fill('Here'); await page.keyboard.press('Enter');
  await field.fill('Align these actions');
  const item = await recorded(page, () => field.press('Enter'));
  expect(leaked).toEqual([]);
  expect(item.targets?.map(t => t.testid || t.id)).toEqual(['title', 'agent-delete', 'agent-save']);
  expect(item.regions).toEqual([[820, 110, 80, 65]]);
  expect(item.drawings).toEqual([{ t: 'arrow', x1: 850, y1: 310, x2: 800, y2: 270 },
    { t: 'line', x1: 780, y1: 445, x2: 920, y2: 455 }, { t: 'pen', pts: expect.any(Array) }, { t: 'text', x: 750, y: 300, s: 'Here' }]);
  await ui(page, '.bar').getByRole('button', { name: /^Notes/ }).click();
  await page.getByTitle('Edit selection and drawings').click();
  await page.getByLabel('Remove target or drawing').selectOption({ index: 2 });
  await field.fill('Align title and save'); await field.press('Enter');
  await expect.poll(() => readPage(f)).toContain('Align title and save');
  const [edited] = (await (await page.request.get(f.url + '/__redline/notes')).json()).notes;
  expect(edited.id).toBe(item.id); expect(edited.targets.map((t: { id?: string; testid?: string }) => t.testid || t.id)).toEqual(['title', 'agent-save']);
  expect(edited.drawings).toEqual(item.drawings);
});

test('the contextual menu stays within the viewport and leaves the resize handle reachable', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('e');
  const target = page.getByTestId('agent-save');
  await mouseAt(page, target);
  const menu = ui(page, '.edit-menu'), handle = page.getByTitle('Drag to resize');
  const start = (await handle.boundingBox())!;
  expect(start.width).toBeGreaterThanOrEqual(28);
  const selected = (await target.boundingBox())!;
  await recorded(page, () => gesture(page, [selected.x + 8, selected.y + 8], [selected.x + 65, selected.y + 200]));
  await recorded(page, () => page.keyboard.press('Shift+ArrowDown'));
  await expect.poll(() => handle.evaluate(el => {
    const r = el.getBoundingClientRect();
    return (el.getRootNode() as ShadowRoot).elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
  })).toBe(true);
  const field = page.getByLabel('Instruction', { exact: true });
  await field.fill('Keep focus');
  const before = (await menu.boundingBox())!;
  const grip = (await page.getByTitle('Drag editing menu').boundingBox())!;
  await gesture(page, [grip.x + 10, grip.y + 5], [grip.x + 80, grip.y + 25]);
  await expect(field).toBeFocused();
  expect((await menu.boundingBox())!.x - before.x).toBeCloseTo(70, 0);
  await page.setViewportSize({ width: 390, height: 250 });
  await page.reload();
  await expect(field).toHaveValue('Keep focus');
  await expect.poll(async () => {
    const r = (await menu.boundingBox())!;
    return r.x >= 0 && r.y >= 0 && r.x + r.width <= 390 && r.y + r.height <= 250;
  }).toBe(true);
});

test('a shared instruction grows for wrapped words, scrolls for long text and saves on Enter', async ({ page }) => {
  await openOverlay(page, f);
  await ui(page, '.bar').getByRole('button', { name: /^Edit/ }).click();
  await mouseAt(page, page.getByTestId('agent-save'));
  await page.keyboard.down('Shift'); await mouseAt(page, page.getByText('Publish', { exact: true })); await page.keyboard.up('Shift');
  const field = page.getByLabel('Instruction', { exact: true });
  const sentence = 'Give both buttons the same padding and align their labels.';
  await field.click();
  await field.pressSequentially(sentence);
  await expect(field).toHaveValue(sentence);
  const overflow = () => field.evaluate(el => el.scrollHeight - el.clientHeight);
  expect(await overflow()).toBeLessThanOrEqual(1);
  await field.fill(sentence.repeat(8));
  expect(await overflow()).toBeGreaterThan(0);
  await field.fill(sentence);
  const saved = await recorded(page, () => field.press('Enter'));
  expect(saved.body).toBe(sentence);
  expect(saved.targets).toHaveLength(2);
});

for (const width of [1150, 390]) test(`colour picker leaves the selection clear at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await openOverlay(page, f);
  await ui(page, '.bar').getByRole('button', { name: /^Edit/ }).click();
  const target = width === 390 ? page.locator('h2') : page.getByTestId('agent-save');
  await mouseAt(page, target);
  const box = (await target.boundingBox())!;
  const menu = ui(page, '.edit-menu');
  const rect = (await menu.boundingBox())!;
  expect(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= 844).toBe(true);
  expect(rect.x >= box.x + box.width || rect.x + rect.width <= box.x ||
    rect.y >= box.y + box.height || rect.y + rect.height <= box.y).toBe(true);
  for (const input of [page.getByLabel('Text colour'), page.getByLabel('Background')]) {
    const r = (await input.boundingBox())!;
    // Chrome opens a roughly 235 × 255 panel down from this anchor when there is space.
    expect(r.x >= 0 && r.x + r.width <= width && r.y + r.height <= 844).toBe(true);
    expect(r.x >= box.x + box.width || r.x + 235 <= box.x ||
      r.y >= box.y + box.height || r.y + r.height + 255 <= box.y).toBe(true);
  }
});

test('a page colour shortcut saves one edit and a picker choice is available on the next target', async ({ page }) => {
  await openOverlay(page, f);
  await ui(page, '.bar').getByRole('button', { name: /^Edit/ }).click();
  const target = page.getByTestId('agent-save');
  await mouseAt(page, target);
  const before = await target.evaluate(el => getComputedStyle(el).color);
  const shortcut = page.getByRole('button', { name: 'Apply #222222 to text' });
  await expect(shortcut).toBeVisible({ timeout: 1500 });
  const saved = await recorded(page, () => shortcut.click());
  await expect(target).toHaveCSS('color', 'rgb(34, 34, 34)');
  expect(saved.changes).toEqual([{ target: 0, property: 'color', before, after: '#222222' }]);
  expect((await (await page.request.get(f.url + '/__redline/notes')).json()).notes).toHaveLength(1);
  await recorded(page, () => page.getByLabel('Background').fill('#123456'));
  await page.getByRole('button', { name: 'Undo background' }).click();
  await expect(target).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(ui(page, '.edit-workspace')).not.toHaveAttribute('aria-busy', 'true');
  await mouseAt(page, page.getByTestId('agent-delete'));
  await expect(ui(page, '.edit-menu')).toContainText('Remove: Delete');
  await expect(page.getByRole('button', { name: 'Apply #123456 to text' })).toBeVisible();
});

test('held arrows preview each repeat and a second gesture survives an in-flight save', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('e');
  const target = page.getByTestId('agent-save');
  await mouseAt(page, target);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/__redline/notes', async route => {
    if (route.request().method() === 'POST') await blocked;
    await route.continue();
  });
  try {
    await page.keyboard.down('ArrowRight');
    await page.keyboard.down('ArrowRight');
    await page.keyboard.down('ArrowRight');
    expect(await target.evaluate(el => getComputedStyle(el).translate)).toBe('3px');
    await expect(ui(page, '.edit-workspace')).not.toHaveAttribute('aria-busy', 'true');
    const request = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/__redline/notes'));
    await page.keyboard.up('ArrowRight');
    await request;
    await page.keyboard.press('Shift+ArrowDown');
    await expect(target).toHaveCSS('translate', '3px 10px');
  } finally { release(); }
  const notes = async () => (await (await page.request.get(f.url + '/__redline/notes')).json()).notes;
  await expect.poll(notes).toMatchObject([
    { changes: [{ before: 'none', after: '3px 10px' }], screenshot: expect.any(String) },
  ]);
});

test('each queued nudge captures its own position while the first note POST is held', async ({ page }) => {
  await openOverlay(page, f);
  const marker = page.locator('#nudge-marker');
  await page.locator('body').evaluate(body => {
    const marker = document.createElement('div');
    marker.id = 'nudge-marker';
    marker.style.cssText = 'position:fixed;left:900px;top:350px;width:8px;height:8px;background:rgb(255,0,211)';
    body.append(marker);
  });
  await page.keyboard.press('e');
  await mouseAt(page, marker);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const saves: { note: { changes: { after: string }[] }; screenshot: string }[] = [];
  await page.route('**/__redline/{notes,edits}', async route => {
    if (route.request().method() === 'POST') {
      const { note, after, screenshot } = route.request().postDataJSON();
      saves.push({ note: note ?? after[0], screenshot });
      if (saves.length === 1) await held;
    }
    await route.continue();
  });
  try {
    await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(() => saves.length).toBe(1);
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(marker).toHaveCSS('translate', '30px');
  } finally { release(); }
  await expect.poll(() => saves.map(s => s.note.changes[0].after)).toEqual(['10px 0px', '20px 0px', '30px 0px']);
  const positions = await page.evaluate(async screenshots => {
    return Promise.all(screenshots.map(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(900, 353, 40, 1).data;
      return [10, 20, 30].filter(x => pixels[(x + 3) * 4] === 255 && pixels[(x + 3) * 4 + 2] === 211);
    }));
  }, saves.map(s => s.screenshot));
  expect(positions).toEqual([[10], [20], [30]]);
});

test('colour controls distinguish transparent, translucent and mixed selections', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('e');
  const title = page.locator('#title');
  await mouseAt(page, title);
  await expect(ui(page, '.edit-menu')).toContainText('Transparent');
  const background = page.getByLabel('Background', { exact: true });
  await background.click(); await page.keyboard.press('Escape');
  await expect(title).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(ui(page, '.pin')).toHaveCount(0);
  await title.evaluate(el => el.style.backgroundColor = 'rgba(255, 0, 0, 0.5)');
  await page.keyboard.down('Shift'); await mouseAt(page, page.getByTestId('agent-save')); await page.keyboard.up('Shift');
  await expect(ui(page, '.edit-menu')).toContainText('Mixed');
  await page.keyboard.down('Shift'); await mouseAt(page, page.getByTestId('agent-save')); await page.keyboard.up('Shift');
  await expect(ui(page, '.edit-menu')).toContainText('50% opacity');
});

test('retargeting a saved note labels the update and restores an unfinished instruction on cancel', async ({ page }) => {
  await openOverlay(page, f);
  const saved = await comment(page, page.getByTestId('agent-save'), 'Saved instruction');
  await page.keyboard.press('e');
  await mouseAt(page, page.getByTestId('agent-delete'));
  const field = page.getByLabel('Instruction', { exact: true });
  await field.fill('Unfinished instruction');
  await page.keyboard.press('Escape');
  await ui(page, '.bar button').filter({ hasText: 'Notes' }).click();
  await page.getByTitle('Edit selection and drawings').click();
  await expect(field).toHaveValue('Saved instruction');
  await expect(page.getByRole('button', { name: 'Update note' })).toBeEnabled();
  await page.reload();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(field).toHaveValue('Unfinished instruction');
  await expect(page.getByLabel('Remove target or drawing').locator('option')).toHaveText(['1 selected', /agent-delete|Delete/]);
  expect(await readPage(f)).toContain(saved.body);
});

test('the removal menu identifies each point, region and drawing', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('e');
  const tool = page.getByLabel('Selection tool');
  await tool.selectOption('Point'); await page.mouse.click(930, 120); await page.mouse.click(800, 200);
  await tool.selectOption('Region'); await gesture(page, [650, 300], [710, 350]);
  await tool.selectOption('Arrow'); await gesture(page, [500, 400], [550, 450]);
  await gesture(page, [350, 500], [410, 550]);
  const parts = page.getByLabel('Remove target or drawing');
  await expect(parts.locator('option')).toHaveText(['5 selected', 'Remove: Point 1', 'Remove: Point 2',
    'Remove: Region', 'Remove: Arrow 1', 'Remove: Arrow 2']);
  await parts.selectOption({ label: 'Remove: Point 2' });
  const field = page.getByLabel('Instruction', { exact: true });
  await field.fill('Mark these spots');
  const saved = await recorded(page, () => field.press('Enter'));
  expect(saved.regions).toEqual([[930, 120, 0, 0], [650, 300, 60, 50]]);
});

test('a blank instruction cannot save and Enter explains how to proceed', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('e');
  await mouseAt(page, page.getByTestId('agent-save'));
  const field = page.getByLabel('Instruction', { exact: true });
  await field.fill('   ');
  const save = ui(page, '.edit-menu').getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await field.press('Enter');
  await expect(ui(page, '.toast')).toContainText('Write');
  await expect(page.getByLabel('Remove target or drawing')).toBeVisible();
  await field.fill('Keep this selection');
  await expect(save).toBeEnabled();
});

test('Escape from Instruction returns to the canvas and a second Escape exits Edit', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('e');
  await mouseAt(page, page.getByTestId('agent-save'));
  const field = page.getByLabel('Instruction', { exact: true });
  await field.fill('Still here');
  await page.keyboard.press('Escape');
  await expect(ui(page, '.edit-surface')).toBeFocused();
  await expect(field).toHaveValue('Still here');
  await expect(page.getByLabel('Remove target or drawing')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(field).toBeHidden();
  await page.keyboard.press('e');
  await expect(field).toHaveValue('Still here');
});

test('injects the client and stays out of the way until opened', async ({ page }) => {
  await page.goto(f.url);
  await expect(page.locator('script[data-redline-client]')).toBeAttached();
  await expect(ui(page, '.launcher')).toBeVisible();
  await expect(ui(page, '.launcher')).toHaveCSS('width', '32px');   // launcherSize default: medium
  await expect(ui(page, '.bar')).toBeHidden();
});

test('reorder a selection together, revise its colour, then remove only the colour edit', async ({ page }) => {
  await openOverlay(page, f); await page.keyboard.press('e');
  const save = page.getByTestId('agent-save'), publish = page.getByText('Publish', { exact: true }), last = page.getByTestId('agent-delete');
  await mouseAt(page, save); await page.keyboard.down('Shift'); await mouseAt(page, publish); await page.keyboard.up('Shift');
  const bg = await recorded(page, () => page.getByLabel('Background').fill('#123456'));
  await page.getByLabel('Selection tool').selectOption('Reorder');
  const a = (await save.boundingBox())!, b = (await last.boundingBox())!;
  const order = await recorded(page, () => gesture(page, [a.x + 8, a.y + 5], [b.x + 8, b.y + 5]));
  expect(order.changes?.map(c => [c.target, c.before, c.after])).toEqual([[0, '3', '4'], [1, '4', '5']]);
  const buttons = page.locator('.card').first().locator('button');
  await expect(buttons).toHaveText(['Delete', 'Save draft', 'Publish']);
  await ui(page, '.bar').getByRole('button', { name: /^Notes/ }).click();
  const card = ui(page, `[data-id="${bg.id}"]`);
  await card.getByTitle('Edit', { exact: true }).click();
  await card.locator('.revise-edit input[type=color]').first().fill('#ffffff');
  await card.getByRole('button', { name: 'Save changes' }).click();
  await expect(card.locator('.revise-edit')).toHaveCount(0);
  await expect(save).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(publish).toHaveCSS('background-color', 'rgb(18, 52, 86)');
  await card.getByTitle('Delete', { exact: true }).click(); await card.getByTitle('Delete', { exact: true }).click();
  await expect(publish).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(card).toHaveCount(0);
  await expect(buttons).toHaveText(['Delete', 'Save draft', 'Publish']);
});

test('never ends up in a printout: launcher, toolbar, pins and panel hide for print media', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('c');
  await comment(page, page.getByTestId('agent-save'), 'Printed?');
  await page.keyboard.press('n');
  await expect(ui(page, '.pin')).toBeVisible();
  await expect(ui(page, '.bar')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  expect(await page.locator('redline-root').evaluate(el => getComputedStyle(el).display)).toBe('none');
  for (const sel of ['.bar', '.pin', '.panel', '.launcher']) await expect(ui(page, sel)).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
  await expect(ui(page, '.bar')).toBeVisible();
});

test('same-target pins stay off the control and open every note when clustered', async ({ page }) => {
  await openOverlay(page, f);
  const target = page.getByTestId('agent-save');
  const notes = [];
  for (const body of ['First change', 'Second change']) notes.push(await comment(page, target, body));
  const pins = ui(page, '.pin');
  await expect(pins).toHaveCount(2);
  const boxes = (await Promise.all([target, pins.nth(0), pins.nth(1)].map(node => node.boundingBox())))
    .map(box => box!);
  const overlaps = ([a, b]: typeof boxes) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  expect.soft(overlaps(boxes.slice(1)), 'Two notes have distinct pin hit areas').toBe(false);
  expect.soft(boxes.slice(1).some(pin => overlaps([boxes[0], pin])), 'Pins leave the app button clear').toBe(false);
  for (const body of ['Third change', 'Fourth change']) notes.push(await comment(page, target, body));

  const cluster = page.getByRole('button', { name: '4 notes', exact: true });
  await expect(cluster).toBeVisible({ timeout: 2000 });
  let loadThumbnails!: () => void;
  const thumbnails = new Promise<void>(resolve => { loadThumbnails = resolve; });
  await page.route('**/__redline/assets/**', async route => {
    await thumbnails;
    await route.continue();
  });
  for (const [index, note] of notes.entries()) {
    await cluster.click();
    await page.getByRole('button', { name: `${index + 1} ${note.body}` }).click();
    const selected = ui(page, '.card.focus');
    await expect(selected).toHaveAttribute('data-id', note.id);
    if (index === notes.length - 1) {
      loadThumbnails();
      await expect.poll(() => ui(page, '.card img').evaluateAll(images =>
        images.filter(img => (img as HTMLImageElement).naturalWidth > 0).length)).toBe(4);
    }
    await expect(selected).toBeInViewport({ ratio: 0.5 });
    await ui(page, '.panel > header button').click();
  }
  await target.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { clicked?: number }).clicked)).toBe(1);
});

test('comment: app never sees the click; note has anchors, screenshot, index', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('c');
  const save = page.getByTestId('agent-save');
  await mouseAt(page, save, false);
  await expect(ui(page, '.hl-label')).toContainText('button[agent-save]');

  const note = await comment(page, save, 'Make this secondary; Publish is primary.');
  expect(await page.evaluate(() => (window as unknown as { clicked?: number }).clicked)).toBeUndefined();
  expect(note.target).toMatchObject({ testid: 'agent-save', tag: 'button', text: 'Save draft', selector: '[data-testid="agent-save"]' });
  expect(note.viewport?.slice(0, 2)).toEqual([1280, 800]);
  expect(await assetExists(f, note.screenshot)).toBe(true);
  await expect(ui(page, '.pin')).toHaveCount(1);
  await expect(ui(page, '.bar button.on')).toHaveCount(0);   // saving returns to idle (D15)

  const md = await readPage(f);
  expect(md).toMatch(/^### \[ \] Comment · `button` “Save draft” · \[data-testid="agent-save"\]$/m);
  expect(md).toContain('Make this secondary; Publish is primary.');
  expect(await fs.readFile(path.join(f.dir, '.redline/INDEX.md'), 'utf8')).toContain('**1 open note**');
});

test('opening the overlay blurs an autofocused input so mode keys work', async ({ page }) => {
  await page.goto(f.url);
  await expect(page.getByTestId('agent-name')).toBeFocused();
  await expect(ui(page, '.launcher')).toBeAttached();
  await page.keyboard.press('Alt+Shift+KeyR');
  await page.keyboard.press('c');
  await expect(ui(page, '.bar button.on')).toContainText('Comment');
  await expect(page.getByTestId('agent-name')).toHaveValue('');
});

test('disabled buttons can be picked', async ({ page }) => {
  await openOverlay(page, f);
  const note = await comment(page, page.getByTestId('agent-delete'), 'Explain why this is disabled.');
  expect(note.target?.testid).toBe('agent-delete');
});

test('alt+click and ↑ Parent widen the target; shift+click is a whole-page note', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('c');
  await mouseAt(page, page.getByTestId('agent-save'));
  await ui(page, '.pop button', ).filter({ hasText: 'Parent' }).click();
  await expect(ui(page, '.pop .what')).toContainText('section');
  await page.keyboard.press('Escape');

  const b = (await page.locator('h1').boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.click(b.x + 5, b.y + 5);
  await page.keyboard.up('Shift');
  await expect(ui(page, '.pop textarea')).toBeFocused();   // L14
  await page.keyboard.type('Page feels cramped.');
  const saved = waitForSave(page);
  await page.keyboard.press('Control+Enter');
  const note = await saved;
  expect(note.whole).toBe(true);
  expect(note.target).toBeUndefined();
  expect(await readPage(f)).toContain('### [ ] Comment · whole page');
});

test('text mode: rewrite in place → diff note', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('t');
  await mouseAt(page, page.locator('p.lead'));
  await expect(ui(page, '.ed')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Choose how your agent answers webhooks.');
  await page.keyboard.press('Enter');
  await expect(ui(page, '.pop .diff')).toBeVisible();
  await expect(ui(page, '.pop textarea')).toBeFocused();   // focused a tick later; Enter before that is lost (flaky on CI)
  const saved = waitForSave(page);
  await page.keyboard.press('Enter');            // empty note + Enter saves text changes
  const note = await saved;
  await expect(ui(page, '.bar button.on')).toHaveCount(0);
  expect(note).toMatchObject({ type: 'text', from: 'Configure how your agent responds to incoming webhooks.', to: 'Choose how your agent answers webhooks.' });
  expect(await readPage(f)).toContain('```diff\n- Configure how your agent responds to incoming webhooks.\n+ Choose how your agent answers webhooks.\n```');
});

test('sketch: records scroll, saves svg + composited png, anchors to the containing element', async ({ page }) => {
  await openOverlay(page, f);
  await page.evaluate(() => { scrollTo(0, 60); document.querySelector('.scroller')!.scrollTop = 120; });
  await page.keyboard.press('s');
  const sc = (await page.locator('.scroller').boundingBox())!;
  await page.mouse.move(sc.x + 20, sc.y + 10);
  await page.mouse.down();
  await page.mouse.move(sc.x + 300, sc.y + 90, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press('Enter');
  await expect(ui(page, '.pop textarea')).toBeFocused();
  await page.keyboard.type('Logs need timestamps');
  const saved = waitForSave(page);
  await page.keyboard.press('Control+Enter');
  const note = await saved;
  expect(note.type).toBe('sketch');
  expect(note.scroll).toEqual([0, 60]);
  expect(note.target?.tag).toBe('div');                  // the .scroller box contains the whole drawing
  expect(await assetExists(f, note.sketch)).toBe(true);
  expect(await assetExists(f, note.screenshot)).toBe(true);
  await expect(ui(page, '.bar')).toBeVisible();          // back to the toolbar after saving
});

test('sketch text label: Enter adds it once, Escape drops it', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('s');
  await page.keyboard.press('4');
  const label = async (x: number, text: string, key: string) => {
    await page.mouse.click(x, 300);
    await expect(ui(page, '.rl-sketch-input')).toBeFocused();
    await page.keyboard.type(text);
    await page.keyboard.press(key);
    await expect(ui(page, '.rl-sketch-input')).toHaveCount(0);
  };
  await label(200, 'keep me', 'Enter');
  await label(500, 'drop me', 'Escape');
  await expect(ui(page, '.rl-sketch text')).toHaveText(['keep me']);   // removing the input fires blur, which used to commit again
});

test('agent edits to the markdown show up live; done/delete from the panel', async ({ page }) => {
  await openOverlay(page, f);
  const note = await comment(page, page.getByTestId('agent-save'), 'Rename to "Save as draft".');
  const file = path.join(f.dir, '.redline/pages/index.md');
  const md = await fs.readFile(file, 'utf8');
  await fs.writeFile(file, md.replace(/^### \[ \]/m, '### [x]').replace('"Save as draft".\n', '"Save as draft".\n\n> Renamed in index.html.\n'));

  await page.keyboard.press('n');
  await ui(page, '.filters label').filter({ hasText: 'Show done' }).click();
  await expect(ui(page, '.card .reply')).toContainText('Renamed in index.html.');

  await ui(page, '.card').hover();
  await ui(page, '.card .acts button[title="Reopen"]').click();
  await expect.poll(() => fs.readFile(file, 'utf8')).toMatch(/^### \[ \] Comment/m);

  const del = ui(page, '.card .acts button[title="Delete"]');
  await del.click();
  await del.click();                                      // second click confirms
  await expect.poll(() => fs.stat(file).then(() => true, () => false)).toBe(false);
  expect(await assetExists(f, note.screenshot)).toBe(false);
});

test('an open dropdown stays open while using the toolbar, picking an item and typing (D14)', async ({ page }) => {
  await openOverlay(page, f);
  await page.getByTestId('menu-btn').click();                  // idle: the app gets the click
  const menu = page.getByTestId('menu');
  await expect(menu).toBeVisible();
  await expect(page.getByTestId('menu-rename')).toBeFocused();
  const closedBy = () => page.evaluate(() => (window as unknown as { menuClosedBy?: string }).menuClosedBy ?? null);

  await ui(page, '.bar .brand').click();                        // a non-focusable bit of the overlay
  await ui(page, '.bar button').filter({ hasText: 'Comment' }).click();
  expect(await closedBy()).toBeNull();
  await mouseAt(page, page.getByTestId('menu-archive'));
  await expect(ui(page, '.pop textarea')).toBeFocused();
  await page.keyboard.type('Archive needs a confirm step.');
  await ui(page, '.pop label').click();                         // checkbox: toggled once, not twice
  await expect(ui(page, '.pop input[type=checkbox]')).not.toBeChecked();
  await ui(page, '.pop label').click();
  const saved = waitForSave(page);
  await ui(page, '.pop .btn.primary').click();
  expect((await saved).target?.testid).toBe('menu-archive');
  await expect(menu).toBeVisible();
  expect(await closedBy()).toBeNull();

  await ui(page, '.bar button').filter({ hasText: 'Comment' }).click();   // saving went back to idle (D15)
  await mouseAt(page, page.getByTestId('menu-rename'));         // Escape cancels our draft, not the app's menu
  await expect(ui(page, '.pop textarea')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(ui(page, '.pop')).toHaveCount(0);
  expect(await closedBy()).toBeNull();
});

test('opening the overlay with the hotkey keeps a focused menu open', async ({ page }) => {
  await page.goto(f.url, { waitUntil: 'load' });
  await expect(ui(page, '.launcher')).toBeAttached();
  await page.getByTestId('menu-btn').click();
  await expect(page.getByTestId('menu-rename')).toBeFocused();
  await page.keyboard.press('Alt+Shift+KeyR');
  await page.keyboard.press('c');
  await expect(ui(page, '.bar button.on')).toContainText('Comment');
  await expect(page.getByTestId('menu')).toBeVisible();
  await expect(page.getByTestId('menu-rename')).toBeFocused();
});

test('monorepo: an app pins and numbers only its own notes; All lists the other apps too (D17)', async ({ page }) => {
  const note = (id: string, app: string, testid: string) => ({
    id, app, type: 'comment', page: '/', url: f.url + '/', at: '2026-10-15 10:00', body: `${app} note`, reply: '', done: false,
    target: { testid, selector: `[data-testid="${testid}"]` }, file: `.redline/pages/${app.replace('/', '-')}--index.md`,
  });
  await page.route('**/__redline/config', r => r.fulfill({ json: { hotkey: 'alt+shift+r', launcher: true, dir: '.redline', app: 'apps/web', guide: null } }));
  await page.route('**/__redline/notes', r => r.fulfill({ json: { version: 'v1', root: '.redline',
    notes: [note('aaaa1', 'apps/admin', 'agent-save'), note('bbbb2', 'apps/web', 'agent-delete')] } }));
  await openOverlay(page, f);
  await expect(ui(page, '.pin')).toHaveCount(1);
  await expect(ui(page, '.pin')).toHaveText('1');
  await page.keyboard.press('n');
  await expect(ui(page, '.card')).toHaveCount(1);
  await expect(ui(page, '.card .body')).toHaveText('apps/web note');
  await ui(page, '.seg button').filter({ hasText: 'All' }).click();
  await expect(ui(page, '.group')).toHaveText(['/  (this page)', 'apps/admin · /']);
});

test('sketch colours: the swatch folds out a palette; per shape, C cycles, saved in the svg, remembered', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('s');
  const drag = async (x: number, y: number) => {
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(x + 120, y + 60, { steps: 4 }); await page.mouse.up();
  };
  const current = ui(page, '.tools .sw.current'), palette = ui(page, '.tools .palette');
  await expect(palette).toHaveCount(0);                            // folded away until asked for
  await current.click();
  await expect(palette.locator('.sw')).toHaveCount(6);
  await palette.locator('.sw[aria-label="Blue"]').click();
  await expect(palette).toHaveCount(0);                            // picking folds it back
  await expect(current).toHaveAttribute('aria-label', 'Colour: Blue');
  await current.click();
  await page.keyboard.press('Escape');                             // Escape folds the palette, not the sketch
  await expect(palette).toHaveCount(0);
  await expect(ui(page, '.tools')).toBeVisible();
  await current.click();
  await drag(200, 300);                                            // drawing folds it too
  await expect(palette).toHaveCount(0);
  await page.keyboard.press('c');                                  // Blue → Green
  await expect(current).toHaveAttribute('aria-label', 'Colour: Green');
  await drag(450, 300);
  await expect(ui(page, '.rl-sketch path[stroke-width="3"]')).toHaveCount(2);
  await page.keyboard.press('Enter');
  await expect(ui(page, '.pop textarea')).toBeFocused();
  const saved = waitForSave(page);
  await page.keyboard.press('Control+Enter');
  const svg = await fs.readFile(path.join(f.dir, '.redline/pages', (await saved).sketch!), 'utf8');
  expect(svg).toContain('stroke="#2f80ff"');
  expect(svg).toContain('stroke="#22c55e"');
  await page.keyboard.press('s');
  await expect(current).toHaveAttribute('aria-label', 'Colour: Green');
  await page.keyboard.press('Escape');
});

test('the highlight goes away after saving, even if the page scrolls while saving', async ({ page }) => {
  await openOverlay(page, f);
  // A slow save (screenshot, network): the reviewer scrolls before it lands.
  await page.route('**/__redline/notes', async r => {
    if (r.request().method() === 'POST') await new Promise(res => setTimeout(res, 800));
    await r.fallback();
  });
  await page.keyboard.press('c');
  await mouseAt(page, page.getByTestId('agent-save'));
  // The popover focuses its textarea a tick after the click; typed earlier, the letters are mode keys ('s' = sketch).
  await expect(ui(page, '.pop textarea')).toBeFocused();
  await page.keyboard.type('Make this secondary.');
  const saved = waitForSave(page);
  await page.keyboard.press('Control+Enter');
  await expect(ui(page, '.pop')).toBeHidden();
  await page.mouse.wheel(0, 200);
  await saved;
  await expect(ui(page, '.bar button.on')).toHaveCount(0);
  await expect(ui(page, '.hl')).toBeHidden();
  await page.mouse.wheel(0, 200);
  await expect(ui(page, '.hl')).toBeHidden();
});

test('a reply from the panel joins the note thread in the markdown (D52)', async ({ page }) => {
  await openOverlay(page, f);
  const saved = await comment(page, page.getByTestId('agent-save'), 'Make it bigger');
  await page.keyboard.press('n');
  const card = ui(page, `.card[data-id="${saved.id}"]`);
  await card.locator('textarea.reply-box').fill('And bold, please');
  await card.getByRole('button', { name: 'Send' }).click();
  await expect(card.locator('.msg.reviewer')).toContainText('And bold, please');
  // In the note's anchor JSON, stamped by the store; heading and body are untouched.
  await expect.poll(() => readPage(f)).toMatch(/"messages":\[\{"body":"And bold, please","kind":"reviewer","at":"\d{4}-\d\d-\d\d \d\d:\d\d"\}\]/);
  expect(await readPage(f)).toMatch(/^### \[ \] Comment/m);
});

test('the note popover drags by its header, keeps focus in the text, and stays where it was left (D69)', async ({ page }) => {
  await openOverlay(page, f);
  await page.keyboard.press('c');
  await mouseAt(page, page.getByTestId('agent-save'));
  const pop = ui(page, '.pop'), ta = ui(page, '.pop textarea');
  await expect(ta).toBeFocused();
  await page.keyboard.type('Move me');
  const before = (await pop.boundingBox())!;
  const head = (await ui(page, '.pop header .what').boundingBox())!;
  await page.mouse.move(head.x + 10, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x + 10 - 150, head.y + head.height / 2 + 120, { steps: 5 });
  await page.mouse.up();
  const after = (await pop.boundingBox())!;
  expect(Math.round(after.x - before.x)).toBe(-150);
  expect(Math.round(after.y - before.y)).toBe(120);
  await expect(ta).toBeFocused();
  await expect(ta).toHaveValue('Move me');
  // The header's buttons still click: Parent re-renders the popover in its dragged place.
  await ui(page, '.pop header button').first().click();
  const moved = (await pop.boundingBox())!;
  expect(Math.round(moved.x)).toBe(Math.round(after.x));
  expect(Math.round(moved.y)).toBe(Math.round(after.y));
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
});
