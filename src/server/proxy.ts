import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import { once } from 'node:events';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Socket } from 'node:net';
import { spawn } from 'node:child_process';

/** Only the listening socket and the selected upstream are reachable through this proxy. */
export async function openProxy(address: string, api: (req: IncomingMessage, res: ServerResponse) => Promise<void>) {
  const target = new URL(address);
  if (!['http:', 'https:'].includes(target.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname))
    throw new Error('Choose a local http:// or https:// dev server.');
  const transport = target.protocol === 'https:' ? https : http;
  // Keep dialing the supplied address; some dev servers only trust the localhost HTTP origin.
  const upstreamOrigin = new URL(target.origin);
  upstreamOrigin.hostname = 'localhost';
  const servername = target.hostname === 'localhost' ? 'localhost' : ''; // Keep TLS identity tied to the dialed address.
  const sockets = new Set<Socket>();
  let origin = '';
  function forward(req: IncomingMessage) {
    const headers = { ...req.headers, host: upstreamOrigin.host };
    if (headers.origin === origin) headers.origin = upstreamOrigin.origin;
    if (headers.referer?.startsWith(origin + '/')) headers.referer = upstreamOrigin.origin + headers.referer.slice(origin.length);
    // Negotiate only encodings we can decode when the response turns out to be HTML.
    if (headers['accept-encoding']) headers['accept-encoding'] = 'gzip, deflate, br';
    return transport.request(target, { path: req.url, method: req.method, headers, servername });
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (`http://${req.headers.host}` !== origin) { res.writeHead(403).end(); return; }
      if (req.url?.startsWith('/__redline/')) { await api(req, res); return; }
      const upstream = forward(req);
      res.on('close', () => upstream.destroy());
      upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('Dev server disconnected'); });
      upstream.on('response', async incoming => {
        try {
          const headers = { ...incoming.headers };
          if (headers.location) {
            const location = new URL(headers.location, target.origin + req.url);
            if (location.origin === target.origin || location.origin === upstreamOrigin.origin)
              headers.location = origin + location.pathname + location.search + location.hash;
          }
          if (headers['set-cookie']) headers['set-cookie'] = headers['set-cookie'].map(c => c.replace(/;\s*domain=[^;]*/ig, ''));
          const status = incoming.statusCode ?? 502;
          if (!headers['content-type']?.match(/^text\/html\b/i) || req.method === 'HEAD' || status === 304) {
            res.writeHead(status, headers);
            incoming.on('error', () => res.destroy()).pipe(res);
            return;
          }
          const decoder = { gzip: createGunzip, br: createBrotliDecompress, deflate: createInflate }[String(headers['content-encoding'])];
          const stream = decoder ? incoming.pipe(decoder()) : incoming;
          if (decoder) incoming.on('error', err => stream.destroy(err));
          const chunks: Buffer[] = [];
          for await (const chunk of stream) chunks.push(Buffer.from(chunk));
          const html = Buffer.concat(chunks).toString('utf8');
          const tag = '<script data-redline-client type="module" src="/__redline/client.js"></script>';
          for (const key of ['content-length', 'content-encoding', 'etag', 'transfer-encoding']) delete headers[key];
          res.writeHead(status, headers).end(/<\/head>/i.test(html) ? html.replace(/<\/head>/i, tag + '</head>') : html + tag);
        } catch { res.destroy(); }
      });
      req.pipe(upstream);
    } catch (err) {
      if (!res.headersSent) res.writeHead(400);
      res.end((err as Error).message);
    }
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.on('upgrade', (req, socket, head) => {
    if (`http://${req.headers.host}` !== origin || (req.headers.origin && req.headers.origin !== origin)) { socket.destroy(); return; }
    const upstream = forward(req);
    upstream.on('error', () => socket.destroy());
    upstream.on('response', response => { response.resume(); socket.destroy(); });
    upstream.on('upgrade', (response, peer, rest) => {
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n`);
      for (let i = 0; i < response.rawHeaders.length; i += 2) socket.write(`${response.rawHeaders[i]}: ${response.rawHeaders[i + 1]}\r\n`);
      socket.write('\r\n'); socket.write(rest); peer.write(head);
      socket.on('error', () => peer.destroy()); peer.on('error', () => socket.destroy());
      socket.on('close', () => peer.destroy()); peer.on('close', () => socket.destroy());
      socket.pipe(peer).pipe(socket);
    });
    upstream.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url: origin + target.pathname + target.search + target.hash, close() { server.close(); for (const s of sockets) s.destroy(); } };
}

export function openBrowser(url: string) {
  const [cmd, ...args] = process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler'] :
    [process.platform === 'darwin' ? 'open' : 'xdg-open'];
  const child = spawn(process.env.BROWSER || cmd, [...(process.env.BROWSER ? [] : args), url], { stdio: 'ignore', detached: true });
  child.on('error', err => console.error(`Open ${url} in your browser (${err.message})`));
  child.unref();
}
