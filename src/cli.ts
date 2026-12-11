#!/usr/bin/env node
import path from 'node:path';
import { findRoot } from './server/root.ts';
import { runMcp } from './mcp.ts';

const [command, arg] = process.argv.slice(2);
try {
  if (command === 'mcp') {
    const cwd = path.resolve(arg || '.');
    await runMcp({ root: findRoot(cwd), cwd });
  } else console.log('Usage: redline mcp [project-directory]');
} catch (err) { console.error((err as Error).message); process.exitCode = 1; }
