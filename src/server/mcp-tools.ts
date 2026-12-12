import http from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { Note } from '../shared/types.ts';
import type { Content, ExtraTools } from '../mcp.ts';
import { ToolError } from '../mcp.ts';
import type { LiveHub, LivePage } from './live.ts';


const text = (t: string): Content[] => [{ type: 'text', text: t }];
const NO_TAB = 'No browser tab has this app open with Redline loaded right now. Open the page in a browser (the dev server\'s URL) and try again, or use a browser MCP (Playwright) for a headless check.';

export const LIVE_TOOLS = [
  {
    name: 'check_page',
    description: 'Request a page of this app from the dev server (status, content type, size) and collect the console errors of browser tabs that have it open now. Light: no headless browser; for a full run use a browser MCP.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'The page\'s path, e.g. /settings' } }, required: ['path'] },
  },
  {
    name: 'page_console',
    description: 'Recent console errors (console.error, uncaught errors, unhandled rejections) from browser tabs that have this app open with Redline loaded. Says so when none is open.',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Only tabs on this path, e.g. /settings' } } },
  },
  {
    name: 'note_dom',
    description: 'The DOM around a note\'s target as it is now, from a tab that has the note\'s page open: the element, its ancestors, text, HTML (cut at 4000 characters), size, position and key styles. Use it to find the element or to check that a fix landed.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The note id' } }, required: ['id'] },
  },
];

const pathOf = (p: string) => p.split('?')[0].split('#')[0];

export function liveTools(o: { url: string; live: LiveHub; notes: () => Promise<Note[]> }): ExtraTools {
  return {
    tools: LIVE_TOOLS,
    async call(name, args) {
      switch (name) {
        case 'check_page': {
          const p = typeof args.path === 'string' ? args.path : '';
          if (!p.startsWith('/') || p.startsWith('//')) throw new ToolError('path must start with / (a page of this app)');
          const r = await selfGet(o.url, p);
          const tabs = await o.live.ask({ kind: 'console' }, (x: LivePage) => pathOf(x.path) === pathOf(p));
          const lines = [`GET ${p} → ${r.status}${r.type ? ` (${r.type}, ${r.size} bytes)` : ''}${r.error ? `: ${r.error}` : ''}`];
          if (!tabs.length) lines.push(`No open tab shows ${p}: console errors unknown. Open it in a browser to see them.`);
          for (const t of tabs) lines.push(...consoleLines(t));
          return text(lines.join('\n'));
        }
        case 'page_console': {
          const p = typeof args.path === 'string' && args.path ? args.path : undefined;
          const tabs = await o.live.ask({ kind: 'console' }, p ? (x: LivePage) => pathOf(x.path) === pathOf(p) : undefined);
          if (!tabs.length) return text(p && o.live.pages().length ? `No open tab shows ${p}. Open tabs: ${o.live.pages().map(x => x.path).join(', ')}` : NO_TAB);
          return text(tabs.flatMap(consoleLines).join('\n'));
        }
        case 'note_dom': {
          const id = String(args.id ?? '');
          const n = (await o.notes()).find(x => x.id === id);
          if (!n) throw new ToolError(`no note with id ${id}`);
          const readOnlyComment = n.type === 'comment' && !n.changes?.length;
          const target = readOnlyComment ? n.target : n.targets?.[0] ?? n.target;
          if (!target) return text(`Note ${id} has no element (a page note).`);
          const tabs = await o.live.ask({ kind: 'dom', target, noteId: id, index: 0, readOnlyComment }, (x: LivePage) => x.page === n.page);
          if (!tabs.length) return text(`No open tab shows the note's page (${n.page}). ${o.live.pages().length ? `Open tabs: ${o.live.pages().map(x => x.path).join(', ')}.` : NO_TAB}`);
          const t = tabs.find(x => !(x.data as { missing?: boolean })?.missing) ?? tabs[0];
          const d = t.data as Record<string, unknown>;
          if (d?.missing) return text(`The note's element isn't on ${t.page.path} now (selector ${target.selector ?? '?'}). It may have moved, been renamed, or the page needs another state.`);
          return text(`${t.page.path} (${t.page.title || 'untitled'}), note ${id}:\n${JSON.stringify(d, null, 1)}`);
        }
      }
      return undefined;
    },
  };
}

function consoleLines(t: { page: LivePage; data: unknown }): string[] {
  const errs = ((t.data as { errors?: string[] })?.errors ?? []);
  return [`${t.page.path}: ${errs.length ? `${errs.length} console error${errs.length === 1 ? '' : 's'}` : 'no console errors'}`, ...errs.map(e => `  - ${e}`)];
}

/** GET a path from this same server (never another host): status, type and size, or the error. */
function selfGet(url: string, p: string): Promise<{ status: number; type?: string; size?: number; error?: string }> {
  return new Promise(resolve => {
    const r = http.get(new URL(url).origin + p, { timeout: 15_000 }, res => {
      let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? '').split(';')[0], size }));
    });
    r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'no answer in 15 s' }); });
    r.on('error', e => resolve({ status: 0, error: e.message }));
  });
}
