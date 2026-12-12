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
