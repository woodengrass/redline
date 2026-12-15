import type { Drawing, Rect } from '../shared/types.ts';

export type Mark = Rect | Drawing;
type Step = { index: number; mark: Mark; remove: boolean; replace?: Mark };
export type Marks = { items: readonly Mark[]; undo: readonly Step[]; redo: readonly Step[] };

// Only split the chronological list into the two wire formats at the boundary.
export function marksFrom(note?: { regions?: Rect[]; drawings?: Drawing[] }): Marks {
  return { items: [...note?.regions ?? [], ...note?.drawings ?? []], undo: [], redo: [] };
}

export function splitMarks({ items }: Marks) {
  return { regions: items.filter((m): m is Rect => Array.isArray(m)),
    drawings: items.filter((m): m is Drawing => !Array.isArray(m)) };
}

export function markName(mark: Mark) {
  if (Array.isArray(mark)) return mark[2] || mark[3] ? 'Region' : 'Point';
  return { rect: 'Box', arrow: 'Arrow', line: 'Line', pen: 'Pen', text: 'Label' }[mark.t];
}

function apply(state: Marks, step: Step, direction?: 'undo' | 'redo'): Marks {
  const items = [...state.items];
  if (step.replace) items.splice(step.index, 1, step.mark);
  else if (step.remove) items.splice(step.index, 1);
  else items.splice(step.index, 0, step.mark);
  const inverse = step.replace ? { ...step, mark: step.replace, replace: step.mark } : { ...step, remove: !step.remove };
  const { undo, redo } = state;
  return direction === 'undo'
    ? { items, undo: undo.slice(0, -1), redo: [...redo, inverse] }
    : { items, undo: [...undo, inverse], redo: direction ? redo.slice(0, -1) : [] };
}

export function addMark(state: Marks, mark: Mark, index = state.items.length) {
  return apply(state, { index, mark, remove: false, replace: state.items[index] });
}

export function removeMark(state: Marks, index = state.items.length - 1) {
  const mark = state.items[index];
  return mark ? apply(state, { index, mark, remove: true }) : state;
}

export function stepMarks(state: Marks, direction: 'undo' | 'redo') {
  const step = state[direction].at(-1);
  return step ? apply(state, step, direction) : state;
}
