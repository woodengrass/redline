import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NoteIdConflict, parseCommand, RevisionConflict, type Store } from './store.ts';
import { json, readBody } from './http.ts';
import { appOf, normaliseSource } from './root.ts';
import { liveHub } from './live.ts';
import { reviewSession } from './review.ts';
import { openBrowser, openProxy } from './proxy.ts';
import type { EditUpdate, NewNoteRequest, Target } from '../shared/types.ts';
import { openNotesForApp } from '../shared/batch.ts';

export async function openReview(address: string, root: string, cwd: string, store: Store) {
  const review = reviewSession(store.finishPreviews), live = liveHub(), app = appOf(root, cwd);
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
      if (route === '/client.js' || /^\/dom-capture-[A-Z0-9]{8}\.js$/.test(route)) {
        const script = await readFile(new URL(`.${route}`, import.meta.url));
        res.setHeader('content-type', 'text/javascript');
        res.end(script);
        return;
      }
      if (route === '/config') return json(res, 200, { app, live: true });
      if (route === '/review') return json(res, 200, review.status());
      if (route === '/live') return live.open(req, res, url.searchParams);
      if (route === '/notes') {
        const snapshot = await store.snapshot(req.headers['if-none-match']);
        if (!snapshot) { res.writeHead(304).end(); return; }
        res.setHeader('etag', `"${snapshot.version}"`);
        return json(res, 200, snapshot);
      }
      if (route.startsWith('/assets/')) {
        const asset = await store.asset(route.slice(8));
        if (asset) { res.setHeader('content-type', asset.type); res.setHeader('content-security-policy',"sandbox; default-src 'none'"); res.end(asset.data); return; }
      }
    } else {
      if (req.headers['x-redline'] !== '1') return json(res, 403, { error: 'missing x-redline header' });
      const body = JSON.parse(await readBody(req) || '{}');
      const id = /^\/notes\/([a-z0-9]+)$/.exec(route)?.[1];
      try {
        if (route === '/edits' && req.method === 'POST') {
          const data = body as EditUpdate;
          if (typeof data.page !== 'string' || !Array.isArray(data.before) || !Array.isArray(data.after) ||
            data.after.some(n => n?.type !== 'edit' || n.page !== data.page || !Array.isArray(n.targets) ||
              !Array.isArray(n.changes) || !n.changes.length || n.changes.some(c => !n.targets?.[c.target])))
            return json(res, 400, { error: 'Invalid edit update' });
          for (const note of data.after) {
            const page = new URL(note.url);
            note.url = new URL(address).origin + page.pathname + page.search + page.hash;
            normaliseTargets(note.targets!);
          }
          return json(res, 200, await store.updateEdits(app, data, review.submittedEdits));
        }
        if (id && (req.method === 'PATCH' || req.method === 'DELETE')) {
          const command = parseCommand(id, req.method, body);
          if (command.kind === 'revise') normaliseTargets(command.changes.targets ?? []);
          const n = await store.execute(command);
          return json(res, n ? 200 : 404, command.kind === 'remove' ? {} : n);
        }
      } catch (error) {
        if (error instanceof RevisionConflict) return json(res, 409, { error: error.message });
        throw error;
      }
      if (req.method === 'POST') {
        switch (route) {
          case '/close': {
            const ended = await review.closeByReviewer(() => store.removeDone(app));
            if (!ended) return json(res, 409, { error: 'Wait for the current review action to finish.' });
            // proxy.close destroys all sockets, including the one returning the upstream origin.
            if (res.destroyed) return close();
            res.once('close', close);
            return json(res, 200, { origin: new URL(address).origin });
          }
          case '/notes': {
            const data = body as NewNoteRequest;
            if (!data.note || !['comment', 'text', 'sketch', 'edit'].includes(data.note.type) || typeof data.note.page !== 'string') return json(res, 400, { error: 'Invalid note' });
            const page = new URL(data.note.url);
            data.note.url = new URL(address).origin + page.pathname + page.search + page.hash;
            data.note.app = app || undefined;
            normaliseTargets([data.note.target, ...(data.note.targets ?? [])]);
            await mkdir(store.base, { recursive: true });
            await writeFile(path.join(store.base, '.gitignore'), '*\n', { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
            try { return json(res, 201, await store.create(data)); }
            catch (error) {
              if (error instanceof NoteIdConflict) return json(res, 409, { error: error.message });
              throw error;
            }
          }
          case '/submit':
            review.assertCanSubmit();
            review.submit(openNotesForApp(await store.list(), app));
            break;
          case '/answer':
            if (typeof body.answer !== 'string' || !body.answer.trim()) return json(res, 400, { error: 'Write an answer first.' });
            if (!review.answer(body.questionId, body.answer)) return json(res, 409, { error: 'That question is closed. Check the current question.' });
            break;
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
  function close() { review.close(); live.close(); proxy.close(); }
  return { url: proxy.url, review, live, store, close };
}
