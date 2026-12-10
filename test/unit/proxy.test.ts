import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { openProxy } from '../../src/server/proxy.ts';

test('redirects, cookies, gzipped HTML and a still-open event stream traverse the local proxy', async () => {
  const app = createServer((req, res) => {
    if (req.url === '/login') res.writeHead(302, { location: `http://${req.headers.host}/home`, 'set-cookie': ['user=one; Domain=localhost; Path=/; HttpOnly', 'theme=dark; Path=/'] }).end();
    else if (req.url === '/feed') res.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: ready\n\n');
    else res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(gzipSync(`<head></head><p>${req.headers.cookie}</p>`));
  });
  app.listen(0, '127.0.0.1'); await once(app, 'listening');
  const proxy = await openProxy(`http://127.0.0.1:${(app.address() as { port: number }).port}/login`, async () => {});
  try {
    const login = await fetch(proxy.url, { redirect: 'manual' });
    const home = new URL('/home', proxy.url).href;
    assert.equal(login.headers.get('location'), home);
    assert.deepEqual(login.headers.getSetCookie(), ['user=one; Path=/; HttpOnly', 'theme=dark; Path=/']);
    const page = await fetch(home, { headers: { cookie: 'user=one' } });
    assert.match(await page.text(), /\/__redline\/client.js.*<p>user=one<\/p>/);
    const feed = await fetch(new URL('/feed', proxy.url), { signal: AbortSignal.timeout(2000) });
    const reader = feed.body!.getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: ready\n\n');
    await reader.cancel();
  } finally { proxy.close(); app.closeAllConnections(); app.close(); }
});
