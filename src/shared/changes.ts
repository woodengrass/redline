import type { Change, EditProperty } from './types.ts';

/** Recognize the hex values from the picker and equivalent computed sRGB values. */
function rgba(value: string): number[] | undefined {
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(value)?.[1];
  if (hex) {
    const pairs = (hex.length <= 4 ? [...hex].map(c => c + c) : hex.match(/../g)!).map(c => parseInt(c, 16));
    return [pairs[0], pairs[1], pairs[2], (pairs[3] ?? 255) / 255];
  }
  if (value === 'transparent') return [0, 0, 0, 0];
  const rgb = /^rgba?\(\s*([\d.]+%?)[,\s]+([\d.]+%?)[,\s]+([\d.]+%?)(?:[,\s/]+([\d.]+%?))?\s*\)$/i.exec(value);
  if (!rgb) return;
  return rgb.slice(1).map((c, i) => c === undefined ? 1
    : c.endsWith('%') ? parseFloat(c) * (i === 3 ? 0.01 : 2.55) : Number(c));
}

export function pickerColour(value: string) {
  const channels = rgba(value);
  return channels && '#' + channels.slice(0, 3).map(c => Math.round(c).toString(16).padStart(2, '0')).join('');
}

export function translation(value: string) {
  const parts: string[] = [];
  let depth = 0, part = '';
  for (const char of value.trim()) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (!depth && /\s/.test(char)) {
      if (part) parts.push(part);
      part = '';
    } else part += char;
  }
  if (part && part !== 'none') parts.push(part);
  const [x = '0px', y = '0px', z = '0px'] = parts;
  return [x, y, z] as const;
}

function length(value: string) {
  const part = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))([a-z%]*)$/i.exec(value);
  if (!part) return value;
  const n = Number(part[1]);
  return n === 0 ? '0' : `${n}${part[2]}`;
}

function normalise(property: EditProperty, value: string) {
  if (property === 'text') return value.replace(/\r\n?/g, '\n');
  const v = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (property === 'siblingIndex' && /^\d+$/.test(v)) return String(Number(v));
  if (property === 'translate') return translation(v).map(length).join(' ');
  if (property === 'width' || property === 'height') return length(v);
  if (property === 'color' || property === 'background-color') {
    return rgba(v)?.map(c => c.toFixed(3)).join(' ') ?? v;
  }
  return v;
}

export function equivalent(property: EditProperty, before: string, after: string) {
  return normalise(property, before) === normalise(property, after);
}

export function reviseValues(changes: Change[], afterValues: string[]) {
  const revised = changes.map((c, i) => ({ ...c, after: afterValues[i] }))
    .filter(c => !equivalent(c.property, c.before, c.after));
  const changed = revised.length !== changes.length ||
    revised.some((c, i) => !equivalent(c.property, c.after, changes[i].after));
  return { changes: revised, changed };
}

export function captureResult(previous?: string, data?: string) {
  if (data?.startsWith('data:image/png;base64,')) return { kind: 'fresh', data } as const;
  return previous ? { kind: 'retained' } as const : { kind: 'unavailable' } as const;
}
