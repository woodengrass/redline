import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { upstreamFixtures } from './fixtures.ts';
import { comment, gesture, mouseAt, recorded, ui, withClient } from './helpers.ts';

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

async function expectStableReplay(page: Page) {
  expect(await page.evaluate(async () => {
    const writes: string[] = [];
    const observer = new MutationObserver(records => writes.push(...records.map(r => r.type)));
    observer.observe(document.body, { subtree: true, attributes: true, characterData: true, childList: true });
    for (const value of ['first', 'second']) {
      document.documentElement.dataset.reconcile = value;
      await new Promise(requestAnimationFrame);
    }
    observer.disconnect();
    return writes;
  })).toEqual([]);
}

async function textFixture(page: Page, markup: string) {
  await page.addInitScript(html => {
    document.addEventListener('DOMContentLoaded', () => {
      const fixture = document.createElement('section');
      fixture.id = 'text-fixture';
      fixture.innerHTML = html;
      document.body.prepend(fixture);
    });
    const data = Object.getOwnPropertyDescriptor(CharacterData.prototype, 'data')!;
    let writes = 0;
    Object.defineProperty(CharacterData.prototype, 'data', {
      ...data,
      set(this: CharacterData, value: string) {
        if (this.parentElement?.closest('#text-fixture')) {
          if (++writes <= 33) document.documentElement.dataset.textWrites = String(writes);
          if (writes > 32) return;
        }
        data.set!.call(this, value);
      },
    });
  }, markup);
}

async function expectBoundedTextWrites(page: Page) {
  const writes = await page.locator('html').getAttribute('data-text-writes');
  expect(Number(writes), 'text reconciliation must stop writing').toBeLessThanOrEqual(32);
}

test('nested text replacements compose and undo without fighting over a text node', async ({ page }) => {
  await textFixture(page, '<button id="outer-label" class="outer" style="width:240px;text-align:left">Before <span id="inner-label" style="display:inline-block;width:80px;height:18px">Inner</span></button>');
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const outer = page.locator('.outer'), inner = outer.locator('span');
    await replaceText(page, outer, 'Outer');
    await ui(page, '.edit-workspace').getByRole('button', { name: 'Clear', exact: true }).click();
    const span = (await inner.elementHandle())!;
    const box = (await inner.boundingBox())!;
    await page.mouse.dblclick(box.x + 10, box.y + box.height / 2);
    await page.getByLabel('Replacement text').fill('Nested');
    await expectBoundedTextWrites(page);
    await expect(inner).toHaveText('Nested');
    await recorded(page, () => page.keyboard.press('Enter'));
    await expect(outer).toHaveText('OuterNested');
    expect(await span.textContent()).toBe('Nested');
    await expectStableReplay(page);
    await page.reload();
    await expect(outer).toHaveText('OuterNested');
    await expectBoundedTextWrites(page);
    await expectStableReplay(page);
    await ui(page, '.edit-surface').focus();
    await page.keyboard.press('Control+z');
    await expect(outer).toHaveText('Outer');
    await page.keyboard.press('Control+z');
    await expect(outer).toHaveText('Before Inner');
  });
});

test('previewed text can label its own button without invalidating the binding', async ({ page }) => {
  await textFixture(page, '<button class="labelled" aria-labelledby="caption" style="width:160px"><span id="caption">Original</span></button>');
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const button = page.locator('.labelled');
    const box = (await button.boundingBox())!;
    await page.mouse.dblclick(box.x + 10, box.y + box.height / 2);
    await page.getByLabel('Replacement text').fill('New name');
    await expectBoundedTextWrites(page);
    await expect(button).toHaveAccessibleName('New name');
    const note = await recorded(page, () => page.keyboard.press('Enter'));
    await page.reload();
    await expect(button).toHaveAccessibleName('New name');
    await expectBoundedTextWrites(page);
    await expectStableReplay(page);
    const dom = await client.callTool({ name: 'note_dom', arguments: { id: note.id } });
    expect(dom.content).toMatchObject([{ text: expect.stringContaining('"text": "New name"') }]);
  });
});

test('text replacement preserves icon and hidden descendants and changes the visible label', async ({ page }) => {
  await textFixture(page, `<button class="icon-button" style="width:210px;text-align:left;padding-left:20px"><svg width="16" height="16"><title>Icon</title><rect width="16" height="16"/></svg> Save file<span hidden>Hidden label</span><span style="display:none">CSS hidden</span></button>`);
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const button = page.locator('.icon-button'), icon = (await button.locator('svg').elementHandle())!;
    const box = (await button.boundingBox())!;
    await page.mouse.dblclick(box.x + 10, box.y + box.height / 2);
    await page.getByLabel('Replacement text').fill('Download');
    await expect(button).toHaveText('Download', { useInnerText: true, timeout: 1500 });
    await recorded(page, () => page.keyboard.press('Enter'));
    expect(await icon.evaluate(el => [el.isConnected, el.querySelector('title')!.textContent])).toEqual([true, 'Icon']);
    await expect(button.locator('span')).toHaveText(['Hidden label', 'CSS hidden']);
    await expectStableReplay(page);
  });
});

test('compacting legacy targets moves the preview, pin and note_dom immediately', async ({ page }) => {
  await textFixture(page, '<div class="pair"><button>First</button> <button>Second</button></div>');
  await withClient(async (client, dir) => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    const { url } = opened.structuredContent as { url: string };
    const targets = ['First', 'Second'].map((text, i) => ({
      selector: `.pair > button:nth-of-type(${i + 1})`, tag: 'button', text,
    }));
    const legacy = { id: 'legacy3', type: 'edit', page: '/', url, at: '2026-12-10 12:00', target: targets[0], targets,
      changes: targets.map((_, target) => ({ target, property: 'translate', before: 'none', after: '10px' })) };
    const pages = path.join(dir, '.redline/pages');
    await mkdir(pages, { recursive: true });
    await writeFile(path.join(pages, 'index.md'), `# Redline — /

### [ ] Live edit · 2 elements, 0 regions, 0 drawings
<!-- redline ${JSON.stringify(legacy)} -->

Move both
`);
    await openEdit(page, url);
    const first = page.getByRole('button', { name: 'First', exact: true });
    const second = page.getByRole('button', { name: 'Second', exact: true });
    await expect(first).toHaveCSS('translate', '10px');
    await expect(second).toHaveCSS('translate', '10px');
    await ui(page, '.bar').getByRole('button', { name: 'Notes 1' }).click();
    const card = ui(page, '.card');
    await card.getByTitle('Edit', { exact: true }).click();
    await card.getByLabel('First · Horizontal (px)').fill('0');
    await card.getByRole('button', { name: 'Save changes' }).click();
    await expect(card.locator('.change-summary')).toHaveText(['Second · Right 10px']);
    await expect.soft(first).toHaveCSS('translate', 'none', { timeout: 1500 });
    await expect.soft(second).toHaveCSS('translate', '10px', { timeout: 1500 });
    const dom = await client.callTool({ name: 'note_dom', arguments: { id: legacy.id } });
    expect.soft(dom.content).toMatchObject([{ text: expect.stringContaining('"text": "Second"') }]);
    await ui(page, '.panel > header button').click();
    await page.keyboard.press('Escape');
    await ui(page, '.pin').hover({ timeout: 1500 });
    expect((await ui(page, '.hl').boundingBox())!.x + 2).toBeCloseTo((await second.boundingBox())!.x, 0);
  });
});

test('an SVG comment shows a pin and hover outline and resolves in note_dom', async ({ page }) => {
  await textFixture(page, '<svg width="100" height="50"><rect id="bell" x="10" y="5" width="30" height="30"/></svg>');
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    const rect = page.locator('#bell');
    const note = await comment(page, rect, 'Change this icon');
    const pin = ui(page, '.pin');
    const dom = await client.callTool({ name: 'note_dom', arguments: { id: note.id } });
    expect.soft(dom.content).toMatchObject([{ text: expect.stringContaining('"element": "rect#bell"') }]);
    await expect(pin).toBeVisible({ timeout: 1500 });
    await pin.hover();
    await expect(ui(page, '.hl')).toBeVisible();
    expect((await ui(page, '.hl').boundingBox())!.x + 2).toBeCloseTo((await rect.boundingBox())!.x, 0);
  });
});

test('a comment follows a heading through preview, source adoption and reload', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    const { url } = opened.structuredContent as { url: string };
    await openEdit(page, url);
    const heading = page.locator('section.card h2').first();
    await expect(heading).toHaveText('Logs');
    await replaceText(page, heading, 'Recent events');
    await page.keyboard.press('Escape');
    const previewed = page.getByRole('heading', { name: 'Recent events' });
    const note = await comment(page, previewed, 'Explain what counts as recent');
    async function expectComment(phase: string) {
      await expect.soft(ui(page, '.pin'), phase).toHaveText(['1', '2'], { timeout: 1500 });
      const dom = await client.callTool({ name: 'note_dom', arguments: { id: note.id } });
      expect.soft(dom.content, phase).toMatchObject([{ text: expect.stringContaining('"text": "Recent events"') }]);
      await expectPinOn(page, previewed, 2);
    }
    await expectComment('after save');
    await page.reload();
    await expectComment('after reload with the original source');

    await heading.evaluate(el => { el.outerHTML = '<h2>Recent events</h2>'; });
    await expectComment('after the app replaces the heading');
    await page.route(url, async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace('<h2>Logs</h2>', '<h2>Recent events</h2>');
      await route.fulfill({ response, body });
    });
    await page.reload();
    await expectComment('after reload with the updated source');
  });
});

test('a comment on the second identical Publish button keeps its position across reload', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.sveltekit.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    const buttons = page.locator('.publish-actions button');
    await expect(buttons).toHaveText(['Publish', 'Publish']);
    await expect.poll(() => buttons.nth(1).evaluate(el => '__svelte_meta' in el)).toBe(true);
    const picked = (await buttons.nth(1).elementHandle())!;
    const note = await comment(page, buttons.nth(1), 'Explain the second Publish action');
    async function expectIndex(phase: string, index: number) {
      await expect.soft(ui(page, '.pin'), phase).toHaveCount(1, { timeout: 1500 });
      const dom = await client.callTool({ name: 'note_dom', arguments: { id: note.id } });
      expect.soft(dom.content, phase).toMatchObject([{ text: expect.stringContaining(`"index": ${index}`) }]);
      await expectPinOn(page, buttons.nth(index));
    }
    await expectIndex('after save', 1);
    await picked.evaluate(el => { el.parentElement!.prepend(el); });
    await expectIndex('the locator still selects the second slot after the nodes swap', 1);
    await page.reload();
    await expectIndex('after reload with the original order', 1);
  });
});

test('a comment follows the remaining Publish button when HMR removes its twin', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.sveltekit.url } });
    const source = path.join(upstreamFixtures.sveltekit.dir, 'src/lib/EditZone.svelte');
    const original = await readFile(source, 'utf8');
    try {
      await page.goto((opened.structuredContent as { url: string }).url);
      await ui(page, '.launcher').click();
      const buttons = page.locator('.publish-actions button');
      await expect(buttons).toHaveText(['Publish', 'Publish']);
      await expect.poll(() => buttons.nth(1).evaluate(el => '__svelte_meta' in el)).toBe(true);
      const note = await comment(page, buttons.nth(1), 'Explain the second Publish action');
      await expect(ui(page, '.pin')).toHaveCount(1);

      await writeFile(source, original.replace('<button>Publish</button>', ''));
      await expect(buttons).toHaveText(['Publish']);
      for (const phase of ['after HMR', 'after reload']) {
        await expect.soft(ui(page, '.pin'), phase).toHaveText('1', { timeout: 1500 });
        const dom = await client.callTool({ name: 'note_dom', arguments: { id: note.id } });
        expect.soft(dom.content, phase).toMatchObject([{ text: expect.stringContaining('"index": 0') }]);
        await expectPinOn(page, buttons.first());
        if (phase === 'after HMR') await page.reload();
      }
    } finally {
      await writeFile(source, original);
    }
  });
});

async function expectPinOn(page: Page, target: Locator, number = 1) {
  const pin = ui(page, '.pin').filter({ hasText: new RegExp(`^${number}$`) });
  await expect(pin).toBeVisible();
  const outline = ui(page, '.hl');
  await expect.poll(async () => {
    await page.mouse.move(0, 0);
    await pin.hover();
    const box = (await target.boundingBox())!;
    const highlight = await outline.boundingBox();
    return highlight && [Math.round(highlight.x + 2 - box.x), Math.round(highlight.y + 2 - box.y)];
  }, { message: `pin outline should point at ${target}` }).toEqual([0, 0]);
}

for (const keys of ['index', 'stable', 'index-with-parent-ids']) {
  test(`a comment follows Alice when a React list with ${keys} keys reverses${keys === 'stable' ? ' and reloads' : ''}`, async ({ page }) => {
    await withClient(async client => {
      const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.react.url } });
      const { url } = opened.structuredContent as { url: string };
      await page.goto(new URL(`?keys=${keys}`, url).href);
      await ui(page, '.launcher').click();
      const contacts = page.getByRole('region', { name: 'Contacts' });
      const list = contacts.getByRole('list');
      const identical = keys === 'index-with-parent-ids';
      const alice = identical ? list.locator('#alice button') : list.getByRole('button', { name: 'Message Alice' });
      await alice.scrollIntoViewIfNeeded();
      const first = (await alice.elementHandle())!;
      const note = await comment(page, alice, 'Clarify how to contact Alice');
      await expect(ui(page, '.pin')).toHaveCount(1);
      await page.keyboard.press('Alt+Shift+KeyR');
      await contacts.getByRole('button', { name: 'Reverse contacts' }).click();
      if (identical) {
        await expect(list.locator('li').first()).toHaveAttribute('id', 'clara');
        expect(await first.evaluate(el => el.parentElement!.id)).toBe('clara');
        await expect(list.getByRole('button')).toHaveText(['Message', 'Message', 'Message']);
      } else {
        await expect(list.getByRole('button')).toHaveText(['Message Clara', 'Message Bob', 'Message Alice']);
        expect(await first.textContent()).toBe(keys === 'index' ? 'Message Clara' : 'Message Alice');
      }
      async function expectAlice() {
        const dom = await client.callTool({ name: 'note_dom', arguments: { id: note.id } });
        expect.soft(dom.content).toMatchObject([{ text: expect.stringContaining(identical ? '"li#alice"' : '"text": "Message Alice"') }]);
        await expectPinOn(page, alice);
      }
      await expectAlice();
      if (keys === 'stable') {
        await Promise.all([
          page.waitForResponse(response => new URL(response.url()).pathname === '/__redline/live' && response.ok()),
          page.reload(),
        ]);
        await expectAlice();
      }
    });
  });
}

test('a comment follows its heading when sections are reordered and replaced', async ({ page }) => {
  await textFixture(page, '<section><h2>Billing details</h2></section><section><h2>Shipping details</h2></section>');
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    const heading = page.getByRole('heading', { name: 'Billing details' });
    const note = await comment(page, heading, 'Clarify the billing details');
    await expect(ui(page, '.pin')).toHaveCount(1);
    const sections = page.locator('#text-fixture > section');
    await sections.first().evaluate(el => { el.replaceWith(el.cloneNode(true)); });
    await sections.last().evaluate(el => { el.parentElement!.prepend(el); });
    await expect(sections.locator('h2')).toHaveText(['Shipping details', 'Billing details']);
    const dom = await client.callTool({ name: 'note_dom', arguments: { id: note.id } });
    expect(dom.content).toMatchObject([{ text: expect.stringContaining('"text": "Billing details"') }]);
    await expectPinOn(page, heading);
  });
});

test('a comment follows a recreated Publish button past the twin left in its old container', async ({ page }) => {
  await textFixture(page, '<div id="publish-earlier"></div><div id="publish-later"><button class="publish-a">Publish</button> <button class="publish-b">Publish</button></div>');
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    const button = page.locator('.publish-b');
    const note = await comment(page, button, 'Clarify the second Publish action');
    await expect(ui(page, '.pin')).toHaveCount(1);
    await button.evaluate(el => {
      document.querySelector('#publish-earlier')!.append(el.cloneNode(true));
      el.remove();
    });
    await expect(page.locator('#publish-later button')).toHaveClass('publish-a');
    const dom = await client.callTool({ name: 'note_dom', arguments: { id: note.id } });
    expect(dom.content).toMatchObject([{ text: expect.stringContaining('"element": "button.publish-b"') }]);
    await expectPinOn(page, button);
  });
});

test('a renamed button does not override the saved label now shown by its sibling', async ({ page }) => {
  await textFixture(page, '<div><button>Archive</button> <button>Delete</button></div>');
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    const buttons = page.locator('#text-fixture button');
    const note = await comment(page, buttons.first(), 'Clarify what Archive does');
    await expect(ui(page, '.pin')).toHaveCount(1);
    await buttons.first().evaluate(el => {
      el.textContent = 'File away';
      el.nextElementSibling!.textContent = 'Archive';
    });
    const dom = await client.callTool({ name: 'note_dom', arguments: { id: note.id } });
    expect(dom.content).toMatchObject([{ text: expect.stringMatching(/"index": 1[\s\S]*"text": "Archive"/) }]);
    await expectPinOn(page, buttons.last());
  });
});

test('comment pins and note_dom follow the note page on SPA navigation away and back', async ({ page }) => {
  await textFixture(page, '<button id="contact">Message Alice</button>');
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await page.goto((opened.structuredContent as { url: string }).url);
    await ui(page, '.launcher').click();
    const button = page.locator('#contact');
    const note = await comment(page, button, 'Clarify how to contact Alice');
    await expectPinOn(page, button);
    await page.evaluate(() => {
      history.pushState({}, '', '/other');
      document.querySelector('#contact')!.textContent = 'Message Clara';
    });
    await expect(ui(page, '.pin')).toHaveCount(0);
    const noteDom = () => client.callTool({ name: 'note_dom', arguments: { id: note.id } }).then(dom => dom.content);
    await expect.poll(noteDom).toMatchObject([{ text: expect.stringContaining("No open tab shows the note's page (/)") }]);
    await page.evaluate(() => {
      document.querySelector('#contact')!.outerHTML = '<button id="contact">Message Alice</button>';
      history.back();
    });
    await expectPinOn(page, button);
    await expect.poll(noteDom).toMatchObject([{ text: expect.stringContaining('"text": "Message Alice"') }]);
  });
});

for (const reuse of ['detached row', 'connected button']) {
  test(`the comment stays on Alice when a ${reuse} is reused for Clara`, async ({ page }) => {
    await textFixture(page, '<div id="alice"><button>Message</button></div><div id="clara"></div>');
    await withClient(async client => {
      const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
      await page.goto((opened.structuredContent as { url: string }).url);
      await ui(page, '.launcher').click();
      const alice = page.locator('#alice button');
      const original = (await alice.elementHandle())!;
      const note = await comment(page, alice, 'Clarify how to contact Alice');
      await expectPinOn(page, alice);
      const noteDom = () => client.callTool({ name: 'note_dom', arguments: { id: note.id } }).then(dom => dom.content);
      const aliceDom = [{ text: expect.stringContaining('"div#alice"') }];
      await original.evaluate((button, reuse) => {
        const row = button.parentElement!;
        row.replaceWith(row.cloneNode(true));
        if (reuse === 'connected button') {
          document.querySelector('#clara')!.append(button);
          button.textContent = 'Invite';
        }
      }, reuse);
      expect(await original.evaluate(button => button.isConnected)).toBe(reuse === 'connected button');
      await expectPinOn(page, alice);
      expect(await noteDom()).toMatchObject(aliceDom);
      await original.evaluate((button, reuse) => {
        const clara = document.querySelector('#clara')!;
        if (reuse === 'detached row') {
          const row = button.parentElement!;
          row.id = 'clara';
          clara.replaceWith(row);
        } else {
          button.textContent = 'Message';
        }
      }, reuse);
      await expect(page.locator('#clara button')).toHaveText('Message');
      expect.soft(await noteDom()).toMatchObject(aliceDom);
      await expectPinOn(page, alice);
    });
  });
}

test('each undo restores the sibling order before that edit', async ({ page }) => {
  await textFixture(page, '<div id="order"><button id="first">First</button><button id="second">Second</button><button id="third">Third</button></div>');
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const siblings = page.locator('#order button');
    const first = page.locator('#first'), second = page.locator('#second'), third = page.locator('#third');
    await expect(siblings).toHaveText(['First', 'Second', 'Third']);
    await mouseAt(page, second);
    await page.getByLabel('Selection tool').selectOption('Reorder');
    const center = async (button: Locator) => {
      const { x, y, width, height } = (await button.boundingBox())!;
      return [x + width / 2, y + height / 2];
    };
    await recorded(page, async () => gesture(page, await center(second), await center(third)));
    await expect(siblings).toHaveText(['First', 'Third', 'Second']);
    await ui(page, '.edit-workspace').getByRole('button', { name: 'Clear', exact: true }).click();
    await mouseAt(page, first);
    await page.getByLabel('Selection tool').selectOption('Reorder');
    await recorded(page, async () => gesture(page, await center(first), await center(second)));
    await expect(siblings).toHaveText(['Third', 'Second', 'First']);
    await ui(page, '.edit-workspace').getByRole('button', { name: 'Clear', exact: true }).click();
    await mouseAt(page, second);
    await page.getByLabel('Selection tool').selectOption('Reorder');
    await recorded(page, async () => gesture(page, await center(second), await center(first)));
    await expect(siblings).toHaveText(['Third', 'First', 'Second'], { timeout: 1500 });
    await page.keyboard.press('Control+z');
    await expect(ui(page, '.edit-workspace')).not.toHaveAttribute('aria-busy', 'true');
    await expect(siblings).toHaveText(['Third', 'Second', 'First']);
    await ui(page, '.edit-surface').focus();
    await page.keyboard.press('Control+z');
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 1' })).toBeVisible();
    await expect.soft(siblings).toHaveText(['First', 'Third', 'Second'], { timeout: 1500 });
    await page.keyboard.press('Control+z');
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 0' })).toBeVisible();
    await expect(siblings).toHaveText(['First', 'Second', 'Third'], { timeout: 1500 });
  });
});

test('undo restores the moved sibling without moving the app’s newly added sibling', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const list = page.locator('.card').first();
    await list.evaluate(el => {
      el.innerHTML = '<button id="first">First</button><button id="second">Second</button><button id="third">Third</button>';
    });
    const first = page.locator('#first'), third = page.locator('#third');
    const siblings = list.locator('button');
    await mouseAt(page, first);
    await page.getByLabel('Selection tool').selectOption('Reorder');
    const center = async (button: Locator) => {
      const { x, y, width, height } = (await button.boundingBox())!;
      return [x + width / 2, y + height / 2];
    };
    const from = await center(first), to = await center(third);
    const saved = await recorded(page, () => gesture(page, from, to));
    expect(saved.changes).toEqual([{ target: 0, property: 'siblingIndex', before: '0', after: '2' }]);
    await expect(siblings).toHaveText(['Second', 'Third', 'First']);
    await list.evaluate(el => {
      const button = document.createElement('button');
      button.textContent = 'Fourth';
      el.append(button);
    });
    await expect(siblings).toHaveText(['Second', 'Third', 'First', 'Fourth']);
    await expectStableReplay(page);
    await ui(page, '.edit-surface').focus();
    await page.keyboard.press('Control+z');
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 0' })).toBeVisible();
    await expect(siblings).toHaveText(['First', 'Second', 'Third', 'Fourth'], { timeout: 1500 });
  });
});

test('a legacy positional reorder replays once on reload and leaves the page usable', async ({ page }) => {
  await withClient(async (client, dir) => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    const { url } = opened.structuredContent as { url: string };
    const target = {
      selector: 'main > section:nth-of-type(1) > button:nth-of-type(2)',
      xpath: '/html/body/main/section[1]/button[2]', tag: 'button', text: 'Publish',
    };
    const pages = path.join(dir, '.redline/pages');
    await mkdir(pages, { recursive: true });
    const file = path.join(pages, 'index.md');
    const twin = { selector: '.scroller > p:first-child', tag: 'p', text: 'Line 1' };
    const legacy = { type: 'edit', page: '/', url, at: '2026-12-10 12:00' };
    const order = { ...legacy, id: 'legacy1', target, targets: [target],
      changes: [{ target: 0, property: 'siblingIndex', before: '4', after: '3' }] };
    const ambiguous = { ...legacy, id: 'legacy2', target: twin, targets: [twin],
      changes: [{ target: 0, property: 'text', before: 'Line 1', after: 'Wrong twin' }] };
    // b7c6270 escaped screenshot lines but had no special meaning for original capture.
    await writeFile(file, `# Redline — /

### [ ] Live edit · 1 element, 0 regions, 0 drawings
<!-- redline ${JSON.stringify(ambiguous)} -->

Keep both
lines
\\![screenshot](literal.png)
![original capture](literal.png)

### [ ] Live edit · 1 element, 0 regions, 0 drawings
<!-- redline ${JSON.stringify(order)} -->

Reorder
`);
    // Bound the baseline's synchronous mutation loop without changing any successful replay.
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        document.querySelector('.scroller > p:nth-child(2)')!.textContent = 'Line 1';
      });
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
    await expect(page.locator('.scroller > p:nth-child(-n+2)')).toHaveText(['Line 1', 'Line 1']);
    const dom = await client.callTool({ name: 'note_dom', arguments: { id: order.id } });
    expect(dom.content).toMatchObject([{ text: expect.stringMatching(/"index": 3[\s\S]*"text": "Publish"/) }]);
    await expectStableReplay(page);
    await ui(page, '.launcher').click();
    await page.keyboard.press('e');
    await page.keyboard.press('Control+z');
    await expect(page.locator('main > .card:first-child > button')).toHaveText(['Save draft', 'Publish', 'Delete']);
    const rewritten = await readFile(file, 'utf8');
    expect(rewritten).not.toContain('legacy1');
    expect(rewritten).toContain('Keep both\nlines\n\\![screenshot](literal.png)\n\\![original capture](literal.png)');
    await page.reload();
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 1' })).toBeVisible();
    await expect(page.locator('.scroller > p:nth-child(-n+2)')).toHaveText(['Line 1', 'Line 1']);
  });
});

test('replacement keeps pin, outline and note_dom together until the picked ID disappears', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const button = page.getByTestId('agent-save');
    await button.evaluate(el => { el.nextElementSibling!.textContent = el.textContent; });
    await mouseAt(page, button);
    const saved = await recorded(page, () => page.keyboard.press('ArrowRight'));
    const dom = async () => (await client.callTool({ name: 'note_dom', arguments: { id: saved.id } })).content;
    await button.evaluate(el => {
      const next = el.cloneNode(true) as HTMLElement;
      next.style.cssText = 'margin-left:80px';
      el.replaceWith(next);
    });
    await expect(button).toHaveCSS('translate', '1px');
    const { x, width } = (await button.boundingBox())!;
    const pin = ui(page, '.pin');
    await expect.poll(async () => {
      const box = await pin.boundingBox();
      return box && Math.round(box.x + box.width / 2);
    }).toBe(Math.round(x + width / 2));
    await expect.poll(() => ui(page, '.edit-outlines path').first().evaluate((path: SVGPathElement) =>
      path.getBBox().x - scrollX)).toBeCloseTo(x, 0);
    expect(await dom()).toMatchObject([{ text: expect.stringMatching(/"index": 3[\s\S]*"text": "Save draft"/) }]);
    await expectStableReplay(page);
    await button.evaluate(el => el.removeAttribute('data-testid'));
    await expect(pin).toHaveCount(0);
    await expect(ui(page, '.edit-outlines path')).toHaveCount(0);
    const twins = page.getByRole('button', { name: 'Save draft', exact: true });
    await expect(twins).toHaveCount(2);
    for (const twin of await twins.all()) await expect(twin).toHaveCSS('translate', 'none');
    expect(await dom()).toMatchObject([{ text: expect.stringContaining("isn't on") }]);
    await expectStableReplay(page);
  });
});

test('nudge and drag combine into one edit on a transitioning button', async ({ page }) => {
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
    expect(move.changes).toEqual([{ target: 0, property: 'translate', before: 'none', after: '41px 0px' }]);
    expect((await button.boundingBox())!.x - x).toBeCloseTo(41);
    await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 1' })).toBeVisible();
  });
});

for (const scale of [1, 2]) for (const transition of ['none', 'all 2s']) {
  test(`stable movement at scale ${scale} with transition ${transition}`, async ({ page }) => {
    await withClient(async client => {
      const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
      await openEdit(page, (opened.structuredContent as { url: string }).url);
      const button = page.getByTestId('agent-save');
      await button.evaluate((el, { scale, transition }) => {
        el.parentElement!.style.cssText = `transform:scale(${scale});transform-origin:top left`;
        el.style.cssText = `width:100px;translate:10% !important;transition:${transition} !important;background:#204060`;
      }, { scale, transition });
      const inline = () => button.evaluate(el => ['translate', 'transition-property', 'transition-duration'].map(p =>
        [el.style.getPropertyValue(p), el.style.getPropertyPriority(p)]));
      const original = await inline();
      await mouseAt(page, button);
      const before = (await button.boundingBox())!;
      const saved = await recorded(page, () => page.keyboard.press('Shift+ArrowRight'));
      expect(saved.changes).toEqual([{ target: 0, property: 'translate', before: '10%', after: scale === 1 ? '20px 0px' : '15px 0px' }]);
      const after = (await button.boundingBox())!;
      expect(after.x - before.x).toBeCloseTo(10);
      await ui(page, '.bar').getByRole('button', { name: 'Notes 1' }).click();
      await expect(ui(page, '.change-summary')).toHaveText(/Right 10px$/);
      const pixels = await ui(page, '.card img').evaluate(async (img: HTMLImageElement, [x, y]) => {
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        return [x - 5, x + 5].map(left => [...ctx.getImageData(left, y, 1, 1).data]);
      }, [after.x, after.y + after.height / 2].map(Math.round));
      expect(pixels).toEqual([[255, 255, 255, 255], [32, 64, 96, 255]]);
      await ui(page, '.bar').getByRole('button', { name: 'Notes 1' }).click();
      await ui(page, '.edit-surface').focus();
      await page.keyboard.press('Control+z');
      await expect(ui(page, '.bar').getByRole('button', { name: 'Notes 0' })).toBeVisible();
      expect(await inline()).toEqual(original);
      expect((await button.boundingBox())!.x).toBeCloseTo(before.x);
    });
  });
}

test('resize under a scaled ancestor follows the pointer and stores CSS dimensions', async ({ page }) => {
  await withClient(async client => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    await openEdit(page, (opened.structuredContent as { url: string }).url);
    const button = page.getByTestId('agent-save');
    await button.evaluate(el => {
      el.parentElement!.style.cssText = 'transform:scale(1.5);transform-origin:top left';
      el.style.cssText = 'width:280px;height:40px';
    });
    await mouseAt(page, button);
    const old = (await button.boundingBox())!;
    const { x, y, width, height } = (await page.getByTitle('Drag to resize').boundingBox())!;
    const left = x + width / 2, top = y + height / 2;
    const saved = await recorded(page, () => gesture(page, [left, top], [left + 30, top + 15]));
    const resized = (await button.boundingBox())!;
    expect([resized.width - old.width, resized.height - old.height]).toEqual([30, 15]);
    expect(saved.changes).toEqual([
      { target: 0, property: 'width', before: '280px', after: '300px' },
      { target: 0, property: 'height', before: '40px', after: '50px' },
    ]);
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
    const saved = await recorded(page, () => page.keyboard.press('ArrowRight'));
    await expect(a).toHaveCSS('translate', '1px');
    await page.keyboard.press('Alt+Shift+KeyR');
    await page.getByRole('button', { name: 'Reverse choices' }).click();
    expect(await first.textContent()).toBe('Choose B');
    await expect(b).toHaveCSS('translate', 'none', { timeout: 1500 });
    await expect(a).toHaveCSS('translate', 'none');
    await expect(ui(page, '.pin')).toHaveCount(0);
    const dom = await client.callTool({ name: 'note_dom', arguments: { id: saved.id } });
    expect(dom.content).toMatchObject([{ text: expect.stringContaining("isn't on") }]);
    await expectStableReplay(page);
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
      const saved = await recorded(page, () => page.keyboard.press('ArrowRight'));
      await expect(a).toHaveCSS('translate', '1px');
      await writeFile(source, original.replace('<button data-testid="publish">Publish A</button>', ''));
      await expect(a).toHaveCount(0);
      await expect(b).toHaveCSS('translate', 'none', { timeout: 1500 });
      await expect(ui(page, '.pin')).toHaveCount(0);
      await expect(ui(page, '.edit-outlines path')).toHaveCount(0);
      const dom = await client.callTool({ name: 'note_dom', arguments: { id: saved.id } });
      expect(dom.content).toMatchObject([{ text: expect.stringContaining("isn't on") }]);
      await expectStableReplay(page);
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
