import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { upstreamFixtures } from './fixtures.ts';
import { ui, withClient } from './helpers.ts';

for (const { pins, buttons, offscreen } of [
  { pins: 6, buttons: 5000, offscreen: false },
  { pins: 1, buttons: 5000, offscreen: false },
  { pins: 1, buttons: 1200, offscreen: true },
]) {
  const scenario = `${pins} pin(s), ${buttons} ${offscreen ? 'offscreen' : 'flat sibling'} buttons`;
  test(`scrolling reuses pin placement and bindings with ${scenario}`, async ({ page }) => {
    await withClient(async (client, dir) => {
      const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
      const { url } = opened.structuredContent as { url: string };
      const pages = path.join(dir, '.redline/pages');
      await mkdir(pages, { recursive: true });
      const markdown = Array.from({ length: pins }, (_, i) => {
        const testid = `pin-target-${i}`;
        const note = {
          id: `scroll${i}`, type: 'comment', page: '/', url, at: '2026-12-12 12:00',
          target: { selector: `[data-testid="${testid}"]`, testid, tag: 'button', text: `Target ${i}` },
        };
        return `### [ ] Comment\n<!-- redline ${JSON.stringify(note)} -->\n\nTarget ${i}\n`;
      }).join('\n');
      await writeFile(path.join(pages, 'index.md'), `# Redline — /\n\n${markdown}`);

      await page.addInitScript(({ pins, buttons, offscreen }) => {
        document.addEventListener('DOMContentLoaded', () => {
          const group = document.createElement('section');
          group.style.cssText = 'position:absolute;top:280px;left:40px;width:1100px;background:white';
          for (let i = 0; i < pins; i++) {
            const button = document.createElement('button');
            button.dataset.testid = `pin-target-${i}`;
            button.textContent = `Target ${i}`;
            button.style.marginRight = '75px';
            group.append(button);
          }
          const crowd = offscreen ? document.createElement('section') : group;
          if (offscreen) {
            crowd.style.cssText = 'position:absolute;top:2000px';
            document.body.append(crowd);
          }
          for (let i = 0; i < buttons; i++) {
            const button = document.createElement('button');
            button.textContent = `Button ${i}`;
            crowd.append(button);
          }
          document.body.append(group);
        });
      }, { pins, buttons, offscreen });
      await page.goto(url);
      await ui(page, '.launcher').click();
      const markers = ui(page, '.pin');
      await expect(markers).toHaveCount(pins);
      const beforeY = (await markers.first().boundingBox())!.y;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Performance.enable');
      const scriptDuration = async () =>
        (await cdp.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'ScriptDuration')!.value;
      const before = await scriptDuration();
      const frames = await page.evaluate(async () => {
        const hits = document.elementsFromPoint;
        const queries = document.querySelectorAll;
        let hitTests = 0, locatorQueries = 0;
        document.elementsFromPoint = (x, y) => { hitTests++; return hits.call(document, x, y); };
        document.querySelectorAll = (selector: string) => {
          if (selector.includes('[data-testid="pin-target-')) locatorQueries++;
          return queries.call(document, selector);
        };
        try {
          const counts: { hitTests: number; locatorQueries: number }[] = [];
          for (let i = 1; i <= 30; i++) {
            hitTests = locatorQueries = 0;
            scrollTo(0, i * 2);
            await new Promise(requestAnimationFrame);
            counts.push({ hitTests, locatorQueries });
          }
          return counts;
        } finally {
          document.elementsFromPoint = hits;
          document.querySelectorAll = queries;
        }
      });
      const milliseconds = (await scriptDuration() - before) * 1000;
      const hitTests = frames.reduce((sum, frame) => sum + frame.hitTests, 0);
      const locatorQueries = frames.reduce((sum, frame) => sum + frame.locatorQueries, 0);
      console.log(`${scenario}: ${milliseconds.toFixed(2)} ms, ${hitTests} hit tests, ${locatorQueries} locator queries`);
      expect((await markers.first().boundingBox())!.y).toBeCloseTo(beforeY - 60, 0);
      for (const frame of frames) {
        expect(frame.hitTests, 'neighbor hit tests on a scrolling frame').toBe(0);
        expect(frame.locatorQueries, 'locator queries on a scrolling frame').toBe(0);
      }
    });
  });
}

for (const fixed of [false, true]) test(fixed
  ? 'a pin entering the viewport resamples fixed neighbors'
  : 'root scrolling reuses neighbor samples when a pin enters the viewport', async ({ page }) => {
  await withClient(async (client, dir) => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    const { url } = opened.structuredContent as { url: string };
    const pages = path.join(dir, '.redline/pages');
    await mkdir(pages, { recursive: true });
    const markdown = [200, 340, 830, 860].map((top, i) => {
      const note = {
        id: `row${i}`, type: 'comment', page: '/', url, at: '2026-12-22 12:00',
        target: { selector: `#row${i}`, tag: 'button', text: `Row ${top}`, fx: .5 },
      };
      return `### [ ] Comment\n<!-- redline ${JSON.stringify(note)} -->\n\nRow ${top}\n`;
    }).join('\n');
    await writeFile(path.join(pages, 'index.md'), `# Redline — /\n\n${markdown}`);
    await page.addInitScript(fixed => {
      document.addEventListener('DOMContentLoaded', () => {
        // These rows are the whole fixture, with or without a fixed neighbor.
        document.querySelector('style')?.remove();
        document.body.replaceChildren();
        document.body.style.minHeight = '1800px';
        [200, 340, 830, 860].forEach((top, i) => {
          const button = document.createElement('button');
          button.id = `row${i}`;
          button.textContent = `Row ${top}`;
          button.style.cssText = `position:absolute;top:${top}px;left:${220 + i * 160}px;width:80px;height:24px`;
          document.body.append(button);
        });
        if (fixed) {
          const style = document.createElement('style');
          style.textContent = '#fixed-neighbor{position:fixed;top:160px;left:244px;width:32px;height:26px}';
          document.head.append(style);
          const control = document.createElement('button');
          control.id = 'fixed-neighbor';
          control.textContent = 'Fixed';
          document.body.append(control);
        }
      });
    }, fixed);
    await page.goto(url);
    await expect(ui(page, '.pin')).toHaveCount(2);
    const result = await page.evaluate(async () => {
      const original = document.elementsFromPoint;
      let steadySamples = 0;
      try {
        const move = (top: number) => new Promise<void>(resolve => {
          document.addEventListener('scroll', () => requestAnimationFrame(() => resolve()), { once: true });
          scrollTo(0, top);
        });
        document.elementsFromPoint = function (x, y) {
          if (y + scrollY >= 232 && y + scrollY < 256) steadySamples++;
          return original.call(this, x, y);
        };
        await move(42);
        const first = steadySamples;
        steadySamples = 0;
        await move(72);
        const second = steadySamples;
        const root = document.querySelector('redline-root')!.shadowRoot!;
        const pins = [...root.querySelectorAll('.pin')].map(pin => pin.getAttribute('aria-label'));
        return { first, second, pins, firstX: root.querySelector('.pin')!.getBoundingClientRect().x };
      } finally {
        document.elementsFromPoint = original;
      }
    });
    expect(result.pins).toEqual(['Note 1', 'Note 2', 'Note 3', 'Note 4']);
    expect(result.first).toBeGreaterThan(0);
    if (fixed) {
      expect(result.second).toBeGreaterThan(0);
      expect(result.firstX, 'the pin clears the fixed control at the new scroll offset').not.toBe(248);
    } else {
      expect(result.second, 'a visible neighbor should not be resampled just because another pin entered').toBe(0);
      expect(result.firstX).toBe(248);
    }
  });
});

test('a stationary control changed through CSSOM gets a clear pin slot within the layout refresh', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await withClient(async (client, dir) => {
    const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
    const { url } = opened.structuredContent as { url: string };
    const pages = path.join(dir, '.redline/pages');
    await mkdir(pages, { recursive: true });
    const note = {
      id: 'stationary', type: 'comment', page: '/', url, at: '2026-12-22 12:00',
      target: { selector: '#stationary', tag: 'button', text: 'Stationary', fx: .5 },
    };
    await writeFile(path.join(pages, 'index.md'), `# Redline — /\n\n### [ ] Comment\n<!-- redline ${JSON.stringify(note)} -->\n\nStationary\n`);
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style');
        style.id = 'neighbor-style';
        style.textContent = '#stationary{position:fixed;top:380px;left:110px;width:84px;height:24px}' +
          '#neighbor{position:fixed;top:405px;left:136px;width:32px;height:40px;display:none}';
        document.head.append(style);
        for (const id of ['stationary', 'neighbor']) {
          const button = document.createElement('button');
          button.id = id;
          button.textContent = id === 'stationary' ? 'Stationary' : 'Next';
          document.body.append(button);
        }
      });
    });
    await page.goto(url);
    const pin = ui(page, '.pin');
    await expect(pin).toBeVisible();
    const before = (await pin.boundingBox())!;
    const target = await page.locator('#stationary').boundingBox();
    await page.evaluate(() => {
      const sheet = (document.querySelector('#neighbor-style') as HTMLStyleElement).sheet!;
      sheet.insertRule('#neighbor{display:block}', sheet.cssRules.length);
    });
    const neighbor = (await page.locator('#neighbor').boundingBox())!;
    const overlaps = (a: typeof before, b: typeof before) =>
      a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
    expect(overlaps(before, neighbor)).toBe(true);
    await expect.poll(async () => overlaps((await pin.boundingBox())!, neighbor), { timeout: 900 }).toBe(false);
    expect(await page.locator('#stationary').boundingBox()).toEqual(target);
    await page.evaluate(() => {
      const sheet = (document.querySelector('#neighbor-style') as HTMLStyleElement).sheet!;
      sheet.deleteRule(sheet.cssRules.length - 1);
    });
    await expect.poll(() => pin.boundingBox(), { timeout: 900 }).toEqual(before);
  });
});
