// Where notes live and which app wrote them. In a monorepo the notes stay in one
// .redline/ at the repo root, and each dev server tags its notes with its folder (D17).

import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

/** Nearest folder with .git (a folder, or a file for worktrees/submodules); else `start`. */
export function findRoot(start: string): string {
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return path.resolve(start);
    dir = up;
  }
}

export function real(p: string): string {
  try { return realpathSync.native(p); } catch { return p; }
}

/** The dev server's folder relative to the notes root ("apps/web"), or "" when it is the root or outside it. */
export function appOf(root: string, serverRoot: string): string {
  const rel = path.relative(real(root), real(serverRoot)).replace(/\\/g, '/');
  return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? '' : rel;
}

/** Turn whatever path a framework reported into a repo-relative, forward-slash path. */
export function normaliseSource(file: string, root: string, serverRoot: string): string {
  let f = file.replace(/^file:\/\//, '').replace(/[?#].*$/, '');
  if (/^\/[A-Za-z]:\//.test(f)) f = f.slice(1);               // /C:/x → C:/x
  if (/^\/@fs\//.test(f)) f = f.slice(4);                      // vite /@fs/abs/path
  let abs: string;
  if (path.isAbsolute(f) && existsSync(f)) abs = f;
  else if (existsSync(path.join(serverRoot, f))) abs = path.join(serverRoot, f);
  else if (existsSync(path.join(root, f))) abs = path.join(root, f);
  else return f.replace(/\\/g, '/');
  // Compare canonical paths: the framework and the dev server can spell the same folder differently
  // (symlinks such as macOS /var → /private/var, Windows junctions and 8.3 short names).
  return path.relative(real(root), real(abs)).replace(/\\/g, '/');
}


