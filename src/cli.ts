#!/usr/bin/env node
import path from 'node:path';
import { findRoot } from './server/root.ts';
import { openReview } from './server/handler.ts';
import { runMcp } from './mcp.ts';

const [command, arg] = process.argv.slice(2);
try {
  if (command === 'open' && arg) {
    const session = await openReview(arg, findRoot(process.cwd()), process.cwd());
    console.log(session.url);
    process.once('SIGINT', session.close);
    process.once('SIGTERM', session.close);
  } else if (command === 'mcp') {
    const cwd = path.resolve(arg || '.');
    await runMcp({ root: findRoot(cwd), cwd });
  } else console.log('Usage: redline open <dev-server-url> | redline mcp [project-directory]');
} catch (err) { console.error((err as Error).message); process.exitCode = 1; }
