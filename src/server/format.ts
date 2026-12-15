// Markdown <-> notes. The markdown is the single source of truth: the overlay
// writes it through the store, an agent edits it by hand (ticks [x], adds "> "
// replies), and every write re-reads the file first so neither side loses edits.
//
// One note:
//   ### [ ] Bug · Comment · `button` “Save draft” · [data-testid="save"] · src/Form.svelte:42
//   <!-- redline {"id":"…", …anchor json…} -->
//
//   The instruction, as typed.
//
//   ![screenshot](../assets/<id>.png)
//
//   > Agent's one-line reply.

import { type Note } from '../shared/types.ts';
import { clip } from '../shared/text.ts';

// The store adds file and revision to its returned copies, after reading the
// anchor. Here those names still belong to any legacy anchor that contains them.
const MARKDOWN_OWNED = new Set(['body', 'reply', 'done']);
const ANCHOR_RE = /^<!--\s*redline\s+(\{.*\})\s*-->\s*$/;
const HEAD_RE = /^###\s+\[([ xX])\]/;
const ASSET_RE = /^!\[(screenshot|sketch)\]\(.*\)\s*$/;
const ORIGINAL_CAPTURE_RE = /^!\[original capture\]\(.*\)\s*$/;
const originalCapture = (path: string) => `![original capture](${path})`;

export const PAGE_PREAMBLE = `<!--
  Local UI feedback. Each unchecked note contains the instruction, DOM locators,
  runtime source information when available, and optional screenshot and sketch paths.
  Apply changes to source in order: each changes[].target indexes targets; before/after
  describe text, deletion (display:none), movement, dimensions, colours or sibling index.
  Interpret regions and drawings in document coordinates together with the instruction.
  Drawing colour (c) belongs to the annotation, not the page style.
  Complete submitted notes with update_note and their delivered revision token. Leave later revisions open.
  If wait_for_batch returns closed: true, the reviewer ended the review. Stop; do not wait again.
  Ask via ask_user if intent is ambiguous in a live review.
  When working by hand, check only matching headings and add a one-line "> " reply.
  Never edit or delete the <!-- redline … --> comment; never reorder notes.
-->`;

export { clip };

const TYPE_LABEL: Record<Note['type'], string> = { comment: 'Comment', sketch: 'Sketch', text: 'Text change', edit: 'Live edit' };

export function headingFor(n: Note): string {
  const parts: string[] = [TYPE_LABEL[n.type] ?? n.type];
  const t = n.target;
  if (n.targets || n.regions || n.drawings) {
    const count = (items: unknown[] = [], name: string) => `${items.length} ${name}${items.length === 1 ? '' : 's'}`;
    parts.push([count(n.targets ?? (t ? [t] : []), 'element'), count(n.regions, 'region'), count(n.drawings, 'drawing')].join(', '));
  }
  else if (n.whole || !t) parts.push('whole page');
  else {
    parts.push(`\`${t.tag ?? 'element'}\`` + (t.text ? ` “${clip(t.text, 50)}”` : ''));
    if (t.testid) parts.push(`[data-testid="${t.testid}"]`);
    else if (t.id) parts.push(`#${t.id}`);
    // Preserve the generated heading for saved notes from the removed CMS integration.
    const { cms } = t as typeof t & { cms?: { property?: string; type?: string; content?: string; name?: string } };
    if (cms?.property) parts.push(`CMS ${[cms.type, cms.content].filter(Boolean).join(' ') || 'content'}${cms.name ? ` “${clip(cms.name, 40)}”` : ''} › ${cms.property}`);
    else if (t.source) parts.push(t.source.file + (t.source.line ? `:${t.source.line}` : ''));
    else if (t.components?.length) parts.push(`<${t.components[0]}>`);
  }
  return `### [${n.done ? 'x' : ' '}] ${parts.join(' · ')}`;
}

function anchorJson(n: Note): string {
  const meta: Record<string, unknown> = { id: n.id };
  for (const [k, v] of Object.entries(n)) {
    if (MARKDOWN_OWNED.has(k) || v === undefined || v === null) continue;
    meta[k] = v;
  }
  // "--" would end the HTML comment early. U+2028/2029 end a line for ANCHOR_RE's `.`, which
  // dropped the whole note on the next read (L30).
  return JSON.stringify(meta).replace(/--/g, '\\u002d\\u002d').replace(/[\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16));
}

function diffBlock(n: Note): string {
  const lines = (s: string, p: string) => s.split('\n').map(l => p + l).join('\n');
  return '```diff\n' + lines(n.from ?? '', '- ') + '\n' + lines(n.to ?? '', '+ ') + '\n```\n';
}

// A quoted instruction or checklist heading is still instruction text. Escape only
// lines the reader could mistake for note structure, and significant boundary blanks.
function reserved(line: string) {
  return !line || line.startsWith('\\') || line.startsWith('>') || line.startsWith('```diff') ||
    HEAD_RE.test(line) || ANCHOR_RE.test(line) || ASSET_RE.test(line) || ORIGINAL_CAPTURE_RE.test(line);
}

export function serializeNote(n: Note): string {
  let md = `${headingFor(n)}\n<!-- redline ${anchorJson(n)} -->\n\n`;
  if (n.type === 'text') md += diffBlock(n) + '\n';
  if (n.body) md += n.body.split('\n').map((line, i, all) =>
    reserved(line) && (line || i === 0 || i === all.length - 1) ? '\\' + line : line).join('\n') + '\n\n';
  if (n.screenshot) md += (n.screenshotOriginal ? originalCapture(n.screenshot) : `![screenshot](${n.screenshot})`) + '\n\n';
  if (n.sketch) md += `![sketch](${n.sketch})\n\n`;
  if (n.reply) md += n.reply.split('\n').map(l => '> ' + l).join('\n') + '\n\n';
  return md;
}

export function serializePage(page: string, url: string | undefined, notes: Note[]): string {
  const app = notes[0]?.app;
  let md = `# Redline — ${app ? app + ' · ' : ''}${page}\n\n${PAGE_PREAMBLE}\n\n`;
  if (url) md += `Page: ${url}\n\n`;
  for (const n of notes) md += serializeNote(n);
  return md.replace(/\n+$/, '\n');
}

export function parsePage(md: string): Note[] {
  const notes: Note[] = [];
  let cur: Note | null = null;
  let body: string[] = [];
  let reply: string[] = [];
  let inDiff = false;

  const flush = () => {
    if (!cur) return;
    cur.body = body.join('\n').replace(/^\n+|\n+$/g, '').split('\n').map(line =>
      line.startsWith('\\') && reserved(line.slice(1)) ? line.slice(1) : line).join('\n');
    cur.reply = reply.join('\n');
    if (cur.id) notes.push(cur);
    cur = null; body = []; reply = [];
  };

  for (const line of md.replace(/\r\n/g, '\n').split('\n')) {
    const head = HEAD_RE.exec(line);
    if (head) {
      flush();
      cur = { done: head[1] !== ' ', body: '', reply: '' } as Note;
      continue;
    }
    if (!cur) continue;                      // preamble
    const anchor = ANCHOR_RE.exec(line);
    if (anchor) {
      try { Object.assign(cur, JSON.parse(anchor[1]), { done: cur.done }); } catch { /* keep going */ }
      continue;
    }
    if (inDiff) { if (line.startsWith('```')) inDiff = false; continue; }
    if (cur.type === 'text' && line.startsWith('```diff')) { inDiff = true; continue; }
    if (ASSET_RE.test(line)) continue;       // regenerated from the anchor
    if (cur.screenshotOriginal && cur.screenshot && line.trimEnd() === originalCapture(cur.screenshot)) continue;
    if (/^>\s?/.test(line)) { reply.push(line.replace(/^>\s?/, '')); continue; }
    body.push(line);
  }
  flush();
  return notes;
}

export function pageSlug(page: string): string {
  const s = page.replace(/^\/+|\/+$/g, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!s) return 'index';
  if (s.length <= 80) return s;
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
  return s.slice(0, 70) + '-' + (h >>> 0).toString(36);
}

/** The page file name: one per URL path, prefixed with the app in a monorepo ("apps-web--settings.md"). */
export function pageFile(page: string, app?: string): string {
  return (app ? pageSlug(app) + '--' : '') + pageSlug(page) + '.md';
}

export function serializeIndex(pages: { page: string; app?: string; file: string; open: number; done: number }[]): string {
  const open = pages.reduce((a, p) => a + p.open, 0);
  let md = `# Redline — UI feedback\n\n<!-- Generated by Redline on every change; do not edit. Notes live in pages/*.md. -->\n\n`;
  md += `**${open} open note${open === 1 ? '' : 's'}** across ${pages.filter(p => p.open).length} page(s).\n\n`;
  if (!pages.length) return md;
  const apps = pages.some(p => p.app);   // monorepo: say which app each page belongs to
  md += apps ? `| App | Page | Open | Done | File |\n|---|---|---:|---:|---|\n` : `| Page | Open | Done | File |\n|---|---:|---:|---|\n`;
  for (const p of [...pages].sort((a, b) => b.open - a.open || (a.app ?? '').localeCompare(b.app ?? '') || a.page.localeCompare(b.page))) {
    const app = apps ? (p.app ? `\`${p.app}\`` : '(root)') + ' | ' : '';
    md += `| ${app}\`${p.page}\` | ${p.open} | ${p.done} | [${p.file}](${p.file}) |\n`;
  }
  return md;
}
