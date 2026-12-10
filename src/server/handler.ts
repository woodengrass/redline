import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { cleanPatch, createStore } from './store.ts';
import { json, readBody } from './http.ts';
import { appOf, normaliseSource } from './root.ts';
import { liveHub } from './live.ts';
import { reviewSession } from './review.ts';
import { openBrowser, openProxy } from './proxy.ts';
import type { NewNoteRequest, Target } from '../shared/types.ts';

export async function openReview(address: string, root: string, cwd: string, connected = false) {
  const store = createStore({ root });
  const review = reviewSession(connected), live = liveHub(), app = appOf(root, cwd);
  function normaliseTargets(targets: (Target | undefined)[]) {
    for (const target of targets) {
      const source = target?.source;
      if (source?.file) source.file = normaliseSource(source.file, root, cwd);
    }
  }
  const proxy = await openProxy(address, async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const route = url.pathname.slice('/__redline'.length);
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (route === '/client.js') { res.setHeader('content-type', 'text/javascript'); res.end(await readFile(new URL('./client.js', import.meta.url))); return; }
      if (route === '/config') return json(res, 200, { app, live: true });
      if (route === '/review') return json(res, 200, { ...review.status(), connected });
      if (route === '/live') return live.open(req, res, url.searchParams);
      if (route === '/notes') {
        const version = await store.version();
        if (req.headers['if-none-match'] === `"${version}"`) { res.writeHead(304).end(); return; }
        res.setHeader('etag', `"${version}"`);
        return json(res, 200, { version, root: store.dir, notes: await store.list() });
      }
      if (route.startsWith('/assets/')) {
        const asset = await store.asset(route.slice(8));
        if (asset) { res.setHeader('content-type', asset.type); res.setHeader('content-security-policy',"sandbox; default-src 'none'"); res.end(asset.data); return; }
      }
    } else {
      if (req.headers['x-redline'] !== '1') return json(res, 403, { error: 'missing x-redline header' });
      const body = JSON.parse(await readBody(req) || '{}');
      const id = /^\/notes\/([a-z0-9]+)$/.exec(route)?.[1];
      if (id && req.method === 'PATCH') {
        const patch = cleanPatch(body);
        normaliseTargets(patch.targets ?? []);
        const n = await store.update(id, patch); return json(res, n ? 200 : 404, n);
      }
      if (id && req.method === 'DELETE') return json(res, await store.remove(id) ? 200 : 404, {});
      if (req.method === 'POST') {
        switch (route) {
          case '/notes': {
            const data = body as NewNoteRequest;
            if (!data.note || !['comment', 'text', 'sketch', 'edit'].includes(data.note.type) || typeof data.note.page !== 'string') return json(res, 400, { error: 'Invalid note' });
            const page = new URL(data.note.url);
            data.note.url = new URL(address).origin + page.pathname + page.search + page.hash;
            data.note.app = app || undefined;
            normaliseTargets([data.note.target, ...(data.note.targets ?? [])]);
            await mkdir(store.base, { recursive: true });
            await writeFile(path.join(store.base, '.gitignore'), '*\n', { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
            return json(res, 201, await store.create(data));
          }
          case '/submit':
            if (!connected) return json(res, 409, { error: 'Use open_review in the agent session to submit a batch.' });
            review.submit((await store.list()).filter(n => !n.done && (n.app || '') === app));
            break;
          case '/answer': review.answer(body.answer); break;
          case '/live/reply': live.reply(body.req, body.data); break;
          case '/live/moved': live.moved(body.conn, body.page, body.path, body.title); break;
          default: return json(res, 404, { error: 'not found' });
        }
        return json(res, 200, {});
      }
    }
    return json(res, 404, { error: 'not found' });
  });
  openBrowser(proxy.url);
  return { url: proxy.url, review, live, store, close() { review.close(); live.close(); proxy.close(); } };
}
