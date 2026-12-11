import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const bin = (p: string) => `node "${path.join(repo, 'node_modules', p)}"`;

export interface Fixture { name: string; dir: string; url: string; command: string; timeout?: number; env?: Record<string, string> }

// PW_PORT_OFFSET=1000 moves every fixture (6199…) when other apps hold the usual ports.
const OFFSET = Number(process.env.PW_PORT_OFFSET) || 0;
const fixture = (name: string, at: number, command: (port: number) => string, timeout?: number): Fixture =>
  ({ name, dir: path.join(repo, 'test/fixtures', name), url: `http://127.0.0.1:${at + OFFSET}`, command: command(at + OFFSET), timeout });
const vite = (name: string, at: number) => fixture(name, at, port => `${bin('vite/bin/vite.js')} --config vite.config.mjs --port ${port} --host 127.0.0.1 --strictPort`);

// cwd is the fixture folder (SvelteKit and Astro read their config from cwd).
export const upstreamFixtures = {
  vanilla: fixture('vanilla', 5199, port => `node serve.mjs ${port}`),
  react: vite('react', 5200),
  sveltekit: fixture('sveltekit', 5201, port => `${bin('vite/bin/vite.js')} dev --config vite.config.mjs --port ${port} --host 127.0.0.1 --strictPort`),
  // Next trusts its bind hostname as a dev origin. Bind as localhost, but exercise an IP URL.
  next: {
    ...fixture('next', 5202, port => `${bin('next/dist/bin/next')} dev --hostname localhost --port ${port}`),
    env: { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --dns-result-order=ipv4first`.trim(), NEXT_TELEMETRY_DISABLED: '1' },
  },
} satisfies Record<string, Fixture>;

export const cli = path.join(repo, 'dist/cli.js');
export const FIXTURES = { vanilla: { ...upstreamFixtures.vanilla } };
