import { test as base } from '@playwright/test';
import { FIXTURES, upstreamFixtures } from './fixtures.ts';
import { withClient } from './helpers.ts';

export const test = base.extend<{}, { reviewProxy: void }>({
  reviewProxy: [async ({}, use) => {
    await withClient(async (client, dir) => {
      const opened = await client.callTool({ name: 'open_review', arguments: { url: upstreamFixtures.vanilla.url } });
      const url = (opened.structuredContent as { url: string }).url;
      Object.assign(FIXTURES.vanilla, { dir, url: url.replace(/\/$/, '') });
      await use();
    });
  }, { scope: 'worker', auto: true }],
});
