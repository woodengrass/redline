// File store for notes: <root>/<dir>/pages/<slug>.md, <dir>/assets/<id>.{png,svg},
// <dir>/INDEX.md. Every mutation re-reads the page file, applies the change and
// writes it back, so edits an agent made in between are kept. Mutations share
// a process lock and replace files atomically.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { EditUpdate, Note, NewNoteRequest, NoteCommand, NoteMessage, RevisionChanges, StoredNote } from '../shared/types.ts';
import { pageFile, parsePage, serializeIndex, serializePage } from './format.ts';
import { createStoreLock } from './store-lock.ts';
import { captureResult, reviseValues } from '../shared/changes.ts';

export interface StoreOptions {
  root: string;     // project root
  dir?: string;     // folder for notes, relative to root (default .redline)
}

type NotePatch = RevisionChanges & { revision?: string };
type PageNote = Note & { creationHash?: string };

export class RevisionConflict extends Error {
  constructor() { super('This note changed while it was open. Close the editor and reopen it to work from the latest version.'); }
}

export class NoteIdConflict extends Error {
  constructor() { super('This note ID is already used by a different note.'); }
}

/** Keep only the fields a patch may carry, with the right types (the API takes them from the page). */
export function cleanPatch(p: unknown): NotePatch {
  const src = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
  const out: NotePatch = {};
  for (const k of ['body', 'reply', 'to', 'revision'] as const) if (typeof src[k] === 'string') out[k] = src[k] as string;
  // A thread message: the body and a short kind word; the store sets the time.
  const msg = src.message as Record<string, unknown> | undefined;
  const body = typeof msg?.body === 'string' ? msg.body.trim().slice(0, 4000) : '';
  if (body) out.message = { body, kind: typeof msg!.kind === 'string' && /^[\w-]{1,20}$/.test(msg!.kind) ? msg!.kind : 'reviewer' };
  if (typeof src.done === 'boolean') out.done = src.done;
  if (Array.isArray(src.targets)) out.targets = src.targets;
  if (Array.isArray(src.regions)) out.regions = src.regions;
  if (Array.isArray(src.drawings)) out.drawings = src.drawings;
  if (Array.isArray(src.afterValues) && src.afterValues.every(v => typeof v === 'string')) out.afterValues = src.afterValues;
  if (typeof src.screenshotData === 'string') out.screenshotData = src.screenshotData;
  if (typeof src.sketchData === 'string' && src.sketchData.startsWith('<svg')) out.sketchData = src.sketchData;
  if (src.discardEdit === true) out.discardEdit = true;
  if (Array.isArray(src.scroll) && src.scroll.length === 2 && src.scroll.every(Number.isFinite)) out.scroll = [src.scroll[0], src.scroll[1]];
  if (Array.isArray(src.viewport) && src.viewport.length === 3 && src.viewport.every(Number.isFinite)) out.viewport = [src.viewport[0], src.viewport[1], src.viewport[2]];
  return out;
}

export function parseCommand(id: string, method: 'DELETE' | 'PATCH', input: unknown): NoteCommand {
  const { revision, message, reply, done, ...changes } = cleanPatch(input);
  if (method === 'PATCH' && done === undefined && !Object.keys(changes).length) {
    if (message) return { kind: 'message', id, message };
    if (reply !== undefined) return { kind: 'reply', id, reply };
  }
  if (!revision) throw new RevisionConflict();
  const opened = { id, revision };
  if (method === 'DELETE') return { kind: 'remove', opened };
  if (done !== undefined && !message && reply === undefined && !Object.keys(changes).length) return { kind: 'setDone', opened, done };
  return { kind: 'revise', opened, changes: { ...changes, done, message, reply } };
}

/** Note ids are lowercase base36, 4–24 chars; the API routes on it. */
export const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9]{4,24}$/.test(id);

/** A thread message as stored: its own `at` unless it brought one. */
export const withTime = (m: NoteMessage): NoteMessage => ({ ...m, at: m.at ?? stamp() });

const stamp = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export const newId = () => Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
export { stamp };

function selection(n: Note) {
  return [n.whole, n.targets ?? (n.target ? [n.target] : []), n.regions ?? [], n.drawings ?? []];
}

function canonicalJson(content: unknown, omitAnchorId = false) {
  return JSON.stringify(content, (key, value) => {
    if (omitAnchorId && key === 'anchorId') return undefined;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]));
  });
}

// Compare reviewer intent, not the reply or completion metadata written by the agent.
function instruction(n: Note) {
  return canonicalJson([n.type, n.body.replace(/\r\n/g, '\n'), n.from, n.to, selection(n), n.changes, n.sketch], true);
}

function creationHash(n: PageNote & { file?: string; revision?: string }, png?: string, svg?: string) {
  const { id, at, reply, done, messages, previewFinished, screenshot, screenshotOriginal, sketch,
    file, revision, creationHash, ...content } = n;
  content.body = content.body.replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(canonicalJson([content, png, svg])).digest('hex');
}

const revisionOf = (n: Note) => crypto.createHash('sha256').update(instruction(n)).digest('hex');
const notFound = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

function normalizeEdit(n: Note) {
  const { targets, changes } = n;
  if (!targets || !changes?.length) return;
  const used = [...new Set(changes.map(c => c.target))].sort((a, b) => a - b);
  n.targets = used.map(index => targets[index]);
  n.target = n.targets[0];
  n.changes = changes.map(c => ({ ...c, target: used.indexOf(c.target) }));
}

/** The default store: markdown under <root>/.redline/ (D2). */
export function createStore(opts: StoreOptions) {
  const dirRel = opts.dir ?? '.redline';
  const base = path.resolve(opts.root, dirRel);
  const pagesDir = path.join(base, 'pages');
  const assetsDir = path.join(base, 'assets');
  const lock = createStoreLock(base);
  let queue: Promise<unknown> = Promise.resolve();

  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };
  const write = <T>(fn: () => Promise<T>): Promise<T> => serial(() => lock.run(fn));

  async function pageFiles(): Promise<string[]> {
    try {
      return (await fs.readdir(pagesDir)).filter(f => f.endsWith('.md')).sort();
    } catch (error) { if (!notFound(error)) throw error; return []; }
  }

  async function readMarkdown(file: string): Promise<string | null> {
    try { return await fs.readFile(path.join(pagesDir, file), 'utf8'); }
    catch (error) { if (!notFound(error)) throw error; return null; }
  }

  const readFile = async (file: string) => parsePage(await readMarkdown(file) ?? '');
  const stored = ({ creationHash, ...n }: PageNote, file: string): StoredNote => ({
    ...n, revision: revisionOf(n), file: `${dirRel}/pages/${file}`,
  });

  async function versionedPage(file: string) {
    let handle;
    try { handle = await fs.open(path.join(pagesDir, file), 'r'); }
    catch (error) { if (!notFound(error)) throw error; return null; }
    try {
      // Pair the ETag with the inode we read, even if another process replaces it.
      const { ino, mtimeMs } = await handle.stat();
      return [file, await handle.readFile('utf8'), ino, mtimeMs] as const;
    } finally { await handle.close(); }
  }

  async function writeFile(file: string, notes: Note[]) {
    const full = path.join(pagesDir, file);
    if (!notes.length) { await fs.rm(full, { force: true }); return; }
    const first = notes[0];
    await fs.mkdir(pagesDir, { recursive: true });
    await lock.write(full, serializePage(first.page, first.url, notes));
  }

  async function writeIndex() {
    const rows = [];
    for (const file of await pageFiles()) {
      const notes = await readFile(file);
      if (!notes.length) continue;
      rows.push({ page: notes[0].page, app: notes[0].app, file: `pages/${file}`, open: notes.filter(n => !n.done).length, done: notes.filter(n => n.done).length });
    }
    await lock.write(path.join(base, 'INDEX.md'), serializeIndex(rows));
  }

  async function findNote(id: string, first?: { file: string; notes: PageNote[] }): Promise<{ file: string; notes: PageNote[]; i: number } | null> {
    const i = first?.notes.findIndex(n => n.id === id) ?? -1;
    if (first && i >= 0) return { ...first, i };
    for (const file of await pageFiles()) {
      if (file === first?.file) continue;
      const notes = await readFile(file);
      const i = notes.findIndex(n => n.id === id);
      if (i >= 0) return { file, notes, i };
    }
    return null;
  }

  async function legacyCreationHash(n: PageNote) {
    const png = n.screenshot && await store.asset(`${n.id}.png`);
    const svg = n.sketch && await store.asset(`${n.id}.svg`);
    if ((n.screenshot && !png) || (n.sketch && !svg)) return undefined;
    return creationHash(n, png ? png.data.toString('base64') : undefined, svg ? svg.data.toString() : undefined);
  }

  /** Resolve a request path under assets/ to a file, or null. */
  function assetPath(name: string): string | null {
    if (!/^[a-z0-9]+\.(png|svg)$/.test(name)) return null;
    return path.join(assetsDir, name);
  }

  async function removeAssets(n: Note) {
    for (const rel of [n.screenshot, n.sketch]) {
      if (!rel) continue;
      const full = path.resolve(pagesDir, rel);
      if (full.startsWith(assetsDir + path.sep)) await fs.rm(full, { force: true });
    }
  }

  async function saveScreenshot(n: Note, data?: string, changed = false) {
    const result = captureResult(n.screenshot, data);
    if (result.kind !== 'fresh') {
      if (changed && result.kind === 'retained') n.screenshotOriginal = true;
      return;
    }
    await fs.mkdir(assetsDir, { recursive: true });
    await lock.write(path.join(assetsDir, `${n.id}.png`), Buffer.from(result.data.slice(22), 'base64'));
    n.screenshot = `../assets/${n.id}.png`;
    delete n.screenshotOriginal;
  }

  const store = {
    dir: dirRel,
    base,

    snapshot(ifNoneMatch?: string) {
      return serial(async () => {
        const pages = [];
        for (const file of await pageFiles()) {
          // Asset URLs use this version too, even if a replacement capture leaves the markdown identical.
          const page = await versionedPage(file);
          if (page) pages.push(page);
        }
        const version = crypto.createHash('sha256').update(JSON.stringify(pages)).digest('hex');
        if (ifNoneMatch === `"${version}"`) return null;
        const notes = pages.flatMap(([file, markdown]) => parsePage(markdown ?? '').map(n => stored(n, file)));
        return { version, root: dirRel, notes };
      });
    },

    list(): Promise<StoredNote[]> {
      return serial(async () => {
        const out: StoredNote[] = [];
        for (const file of await pageFiles())
          for (const n of await readFile(file)) out.push(stored(n, file));
        return out;
      });
    },

    removeDone(app: string) {
      return write(async () => {
        let changed = false;
        for (const file of await pageFiles()) {
          const notes = await readFile(file);
          const done = notes.filter(n => n.done && (n.app ?? '') === app);
          if (!done.length) continue;
          for (const n of done) await removeAssets(n);
          await writeFile(file, notes.filter(n => !done.includes(n)));
          changed = true;
        }
        if (changed) await writeIndex();
      });
    },

    finishPreviews(submitted: StoredNote[]) {
      const edits = new Map(submitted.filter(n => n.type === 'edit').map(n => [n.id, n]));
      return write(async () => {
        for (const file of new Set([...edits.values()].map(n => pageFile(n.page, n.app)))) {
          const notes = await readFile(file);
          let changed = false;
          for (const n of notes) {
            const snapshot = edits.get(n.id);
            if (!snapshot || n.previewFinished || snapshot.revision !== revisionOf(n)) continue;
            n.previewFinished = true; changed = true;
          }
          if (changed) await writeFile(file, notes);
        }
      });
    },

    create(req: NewNoteRequest): Promise<StoredNote> {
      return write(async () => {
        const suppliedId = validId(req.note.id) ? req.note.id : undefined;
        const note: PageNote = { ...req.note, id: suppliedId ?? newId(), at: stamp(),
          body: req.note.body ?? '', reply: '', done: false };
        if (note.type === 'edit') normalizeEdit(note);
        const png = req.screenshot?.startsWith('data:image/png;base64,') ? req.screenshot.slice(22) : undefined;
        const svg = req.sketch?.trimStart().startsWith('<svg') ? req.sketch : undefined;
        note.creationHash = creationHash(note, png, svg);
        const file = pageFile(note.page, note.app);
        const notes = await readFile(file);
        let hit = await findNote(note.id, { file, notes });
        if (suppliedId && hit) {
          const existing = hit.notes[hit.i];
          if (note.creationHash !== (existing.creationHash ?? await legacyCreationHash(existing))) throw new NoteIdConflict();
          // The previous writer may have committed the page without reaching the index.
          await writeIndex();
          return stored(existing, hit.file);
        }
        while (hit) {
          note.id = newId();
          hit = await findNote(note.id, { file, notes });
        }
        await saveScreenshot(note, req.screenshot);
        if (svg !== undefined) {
          await fs.mkdir(assetsDir, { recursive: true });
          await lock.write(path.join(assetsDir, `${note.id}.svg`), svg);
          note.sketch = `../assets/${note.id}.svg`;
        }
        notes.push(note);
        await writeFile(file, notes);
        await writeIndex();
        return stored(note, file);
      });
    },

    // A multi-selection can touch several earlier instructions. Check them all before
    // writing any assets, then publish the gesture in one page replacement.
    updateEdits(app: string, update: EditUpdate, submitted: () => string[]) {
      return write(async () => {
        const { page, before, after, screenshot } = update;
        const file = pageFile(page, app);
        const notes = await readFile(file);
        const touched = new Map<string, Note>();
        for (const { id, revision } of before) {
          const n = notes.find(n => n.id === id);
          if (!n || n.previewFinished || revision !== revisionOf(n) ||
              submitted().includes(id) || touched.has(id)) throw new RevisionConflict();
          if (n.type !== 'edit' || n.done) {
            // Undo can revive the exact discussion left by discardEdit, not
            // reopen a completed edit or retarget a completed conversation.
            const restore = after.find(edit => edit.id === id);
            if (n.type !== 'comment' || !n.done || !(n.reply || n.messages?.length) || !restore ||
                revisionOf({ ...restore, type: 'comment', changes: undefined }) !== revision) throw new RevisionConflict();
          }
          touched.set(id, n);
        }
        const next = new Map<string, Note>();
        for (const edit of after) {
          const { id, body, url, title, viewport, scroll, changes, targets } = edit;
          if (!validId(id) || next.has(id)) throw new RevisionConflict();
          let n = touched.get(id);
          if (!n) {
            if (await findNote(id, { file, notes })) throw new RevisionConflict();
            n = { id, type: 'edit', body, url, title, page, app: app || undefined, at: stamp(), done: false, reply: '' };
            notes.push(n);
          }
          Object.assign(n, { type: 'edit', done: false, changes, targets, viewport, scroll });
          normalizeEdit(n);
          next.set(id, n);
        }
        for (const n of next.values()) await saveScreenshot(n, screenshot, true);
        for (const [id, n] of touched) if (!next.has(id)) {
          await discardEdit(n, notes);
          if (n.type === 'comment') next.set(id, n);
        }
        await writeFile(file, notes);
        await writeIndex();
        return [...next.values()].map(n => stored(n, file));
      });
    },

    complete(id: string, revision: string, reply?: string, delivered?: () => StoredNote[] | undefined) {
      return write(async () => {
        const hit = await findNote(id);
        if (!hit) return null;
        const n = hit.notes[hit.i], batch = delivered?.();
        const matched = revisionOf(n) === revision && (!batch || batch.some(note => note.id === id && note.revision === revision));
        if (reply !== undefined) n.reply = reply;
        if (matched) n.done = true;
        if (matched || reply !== undefined) {
          await writeFile(hit.file, hit.notes);
          await writeIndex();
        }
        return { note: stored(n, hit.file), matched };
      });
    },

    execute(command: NoteCommand) {
      return mutate(command);
    },

    agentReply(id: string, reply?: string, reopen = false) {
      return mutate({ kind: 'agent', id, reply, reopen });
    },

    assetPath,

    async asset(name: string) {
      const file = assetPath(name);
      if (!file) return null;
      try { return { type: name.endsWith('.svg') ? 'image/svg+xml' : 'image/png', data: await fs.readFile(file) }; }
      catch { return null; }
    },
  };

  function mutate(command: NoteCommand | { kind: 'agent'; id: string; reply?: string; reopen: boolean }) {
    return write(async () => {
      const hit = await findNote('opened' in command ? command.opened.id : command.id);
      if (!hit) return null;
      const n = hit.notes[hit.i];
      if ('opened' in command && command.opened.revision !== revisionOf(n)) throw new RevisionConflict();
      switch (command.kind) {
        case 'remove': hit.notes.splice(hit.i, 1); await removeAssets(n); break;
        case 'setDone': n.done = command.done; break;
        case 'message': appendMessage(n, command.message); break;
        case 'reply': n.reply = command.reply; break;
        case 'agent':
          if (command.reply !== undefined) n.reply = command.reply;
          if (command.reopen) n.done = false;
          break;
        case 'revise': await revise(n, hit.notes, command.changes); break;
      }
      await writeFile(hit.file, hit.notes);
      await writeIndex();
      return stored(n, hit.file);
    });
  }

  function appendMessage(n: Note, message: NoteMessage) {
    n.messages = [...(Array.isArray(n.messages) ? n.messages : []), withTime(message)];
  }

  async function discardEdit(n: Note, notes: Note[]) {
    if (n.reply || n.messages?.length) {
      n.type = 'comment'; n.done = true; delete n.changes;
      await saveScreenshot(n, undefined, true);
    } else {
      notes.splice(notes.indexOf(n), 1);
      await removeAssets(n);
    }
  }

  async function revise(n: Note, notes: Note[], patch: RevisionChanges) {
    const before = instruction(n);
    if (patch.afterValues) {
      if (n.type !== 'edit' || n.changes?.length !== patch.afterValues.length)
        throw new Error('This edit changed while it was open. Close it and try again.');
      const { changes, changed } = reviseValues(n.changes, patch.afterValues);
      if (!changes.length) {
        if (!patch.discardEdit) throw new Error('Confirm discarding the reverted edit.');
        await discardEdit(n, notes);
      } else {
        if (patch.discardEdit) throw new Error('This edit has changes to keep.');
        n.changes = changes;
        normalizeEdit(n);
        if (changed) await saveScreenshot(n, patch.screenshotData, true);
      }
    }
    if (typeof patch.body === 'string') n.body = patch.body;
    if (typeof patch.to === 'string' && n.type === 'text') n.to = patch.to;
    if (n.type === 'comment' || n.type === 'sketch') {
      const original = JSON.stringify(selection(n));
      if (n.type === 'sketch' && patch.sketchData) {
        await lock.write(path.join(assetsDir, `${n.id}.svg`), patch.sketchData);
      }
      if (patch.targets) { n.targets = patch.targets; n.target = patch.targets[0]; delete n.whole; }
      if (patch.regions) n.regions = patch.regions;
      if (patch.drawings) n.drawings = patch.drawings;
      if (patch.scroll) n.scroll = patch.scroll;
      if (patch.viewport) n.viewport = patch.viewport;
      await saveScreenshot(n, patch.screenshotData, original !== JSON.stringify(selection(n)));
    }
    if (!patch.discardEdit && before !== instruction(n)) {
      n.done = false;
      delete n.previewFinished;
    }
    if (typeof patch.done === 'boolean') n.done = patch.done;
    if (patch.reply !== undefined) n.reply = patch.reply;
    if (patch.message) appendMessage(n, patch.message);
  }
  return store;
}

export type Store = ReturnType<typeof createStore>;
