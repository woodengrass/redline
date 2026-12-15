// Marks use document coordinates. Only the SVG viewBox moves when the page scrolls.

import type { Drawing } from '../shared/types.ts';
import type { Mark } from './marks.ts';

export function shape(mark: Mark): Drawing {
  if (!Array.isArray(mark)) return mark;
  const [x1, y1, w, h] = mark;
  return { t: 'rect', x1, y1, x2: x1 + Math.max(4, w), y2: y1 + Math.max(4, h) };
}

const NS = 'http://www.w3.org/2000/svg';
const INK = '#ff2d55';
/** Sketch colours. Each has a halo that keeps it readable on light and dark pages. */
export const COLORS = [
  { name: 'Red', c: INK, halo: 'rgba(0,0,0,.4)' },
  { name: 'Amber', c: '#ffb020', halo: 'rgba(0,0,0,.45)' },
  { name: 'Blue', c: '#2f80ff', halo: 'rgba(255,255,255,.6)' },
  { name: 'Green', c: '#22c55e', halo: 'rgba(0,0,0,.4)' },
  { name: 'Black', c: '#111111', halo: 'rgba(255,255,255,.75)' },
  { name: 'White', c: '#ffffff', halo: 'rgba(0,0,0,.55)' },
];
const haloOf = (c: string) => COLORS.find(x => x.c === c)?.halo ?? 'rgba(0,0,0,.4)';
const r1 = (n: number) => Math.round(n * 10) / 10;

function arrowPath(x1: number, y1: number, x2: number, y2: number) {
  const a = Math.atan2(y2 - y1, x2 - x1), L = 16, w = 0.45;
  return `M${r1(x1)} ${r1(y1)}L${r1(x2)} ${r1(y2)}M${r1(x2 - L * Math.cos(a - w))} ${r1(y2 - L * Math.sin(a - w))}L${r1(x2)} ${r1(y2)}L${r1(x2 - L * Math.cos(a + w))} ${r1(y2 - L * Math.sin(a + w))}`;
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function shapeSvg(s: Drawing): string {
  const c = COLORS.find(({ c }) => c === s.c)?.c ?? INK, halo = haloOf(c);
  if (s.t === 'text')
    return `<text x="${r1(s.x)}" y="${r1(s.y)}" font-family="system-ui,sans-serif" font-size="20" font-weight="600" fill="${c}" stroke="${halo}" stroke-width="4" paint-order="stroke">${esc(s.s)}</text>`;
  let d: string;
  if (s.t === 'rect') {
    const x = Math.min(s.x1, s.x2), y = Math.min(s.y1, s.y2);
    d = `M${r1(x)} ${r1(y)}h${r1(Math.abs(s.x2 - s.x1))}v${r1(Math.abs(s.y2 - s.y1))}h${r1(-Math.abs(s.x2 - s.x1))}Z`;
  } else if (s.t === 'pen') d = 'M' + s.pts.map(p => `${r1(p[0])} ${r1(p[1])}`).join('L');
  else if (s.t === 'line') d = `M${r1(s.x1)} ${r1(s.y1)}L${r1(s.x2)} ${r1(s.y2)}`;
  else d = arrowPath(s.x1, s.y1, s.x2, s.y2);
  return `<path d="${d}" stroke="${halo}" stroke-width="8"/><path d="${d}" stroke="${c}" stroke-width="3"/>`;
}

export function bboxOf(shapes: Drawing[]): [number, number, number, number] | null {
  const xs: number[] = [], ys: number[] = [];
  for (const s of shapes) {
    if (s.t === 'pen') s.pts.forEach(p => { xs.push(p[0]); ys.push(p[1]); });
    else if (s.t === 'text') { xs.push(s.x, s.x + s.s.length * 11); ys.push(s.y - 20, s.y + 4); }
    else { xs.push(s.x1, s.x2); ys.push(s.y1, s.y2); }
  }
  if (!xs.length) return null;
  const x = Math.min(...xs), y = Math.min(...ys);
  return [x, y, Math.max(...xs) - x, Math.max(...ys) - y];
}

// Old Redline SVGs paired a halo and ink path. Read only the ink we emitted;
// never mount the file or offer a partial drawing for destructive revision.
export function legacyDrawings(svg: string, [dx, dy]: [number, number] = [0, 0]) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const result: Drawing[] = [];
  for (const el of doc.querySelectorAll('svg > g > *')) {
    if (el.localName === 'text') {
      result.push({ t: 'text', x: Number(el.getAttribute('x')) + dx, y: Number(el.getAttribute('y')) + dy,
        s: el.textContent ?? '', c: el.getAttribute('fill') ?? INK });
      continue;
    }
    if (el.localName !== 'path') return;
    if (el.getAttribute('stroke-width') === '8') continue;
    const c = el.getAttribute('stroke') ?? INK;
    const d = el.getAttribute('d') ?? '';
    const values = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number);
    if (!values || values.length < 4) return;
    const [x, y, a, b] = values, x1 = x + dx, y1 = y + dy;
    const commands = d.replace(/[-.\d ]/g, '');
    if (commands === 'MhvhZ') result.push({ t: 'rect', x1, y1, x2: x1 + a, y2: y1 + b, c });
    else if (commands === 'MLMLL') result.push({ t: 'arrow', x1, y1, x2: a + dx, y2: b + dy, c });
    else if (/^ML+$/.test(commands)) {
      const pts: [number, number][] = [];
      for (let i = 0; i < values.length; i += 2) pts.push([values[i] + dx, values[i + 1] + dy]);
      result.push({ t: 'pen', pts, c });
    } else return;
  }
  return result.length ? result : undefined;
}

export function sketchFile(shapes: Drawing[], title: string): string {
  const [x, y, w, h] = bboxOf(shapes)!;
  const left = Math.min(scrollX, x - 20), top = Math.min(scrollY, y - 20);
  const width = Math.max(scrollX + innerWidth, x + w + 20) - left;
  const height = Math.max(scrollY + innerHeight, y + h + 20) - top;
  return `<svg xmlns="${NS}" viewBox="${left} ${top} ${width} ${height}" width="${width}" height="${height}">\n<title>Redline sketch — ${esc(title)}</title>\n` +
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${shapes.map(shapeSvg).join('')}</g>\n</svg>\n`;
}
