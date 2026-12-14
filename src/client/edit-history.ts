import { equivalent } from '../shared/changes.ts';
import type { Change, EditProperty, NewNoteRequest, Note, StoredNote, Target } from '../shared/types.ts';
import type { Ctx } from './context.ts';
import type { livePreview } from './preview.ts';

export type EditStep = { property: EditProperty; before: StoredNote[]; after: StoredNote[] };

export function editHistory(ctx: Ctx, preview: ReturnType<typeof livePreview>) {
  const { bindings } = preview;
  const pending = (n: StoredNote) => n.type === 'edit' && !n.done && !n.previewFinished && !ctx.review.submitted(n.id);
  const past = (page: string) => ctx.draftStore.editSteps(page);
  const future: EditStep[] = [];
  const retries = new WeakMap<Note, NewNoteRequest>();

  function record(step: EditStep) {
    const page = (step.before[0] ?? step.after[0]).page;
    past(page).push(step);
    ctx.draftStore.saveSteps(page);
    clearRedo();
  }
  function clearRedo() {
    future.length = 0;
  }

  // Updating an earlier index in place can let a later sibling move override it.
  // Once an item moves again, save the resulting permutation as one group.
  function repeatedOrder(gesture: Note, edits: StoredNote[]) {
    const parent = bindings.resolve(bindings.ref(gesture, gesture.changes![0].target))?.parentElement;
    if (!parent) return;
    const items = new Map<Element, Target>();
    function include(n: Note) {
      const group = new Map<Element, Target>();
      for (const c of n.changes ?? []) {
        if (c.property !== 'siblingIndex') return false;
        const el = bindings.resolve(bindings.ref(n, c.target));
        if (!el || el.parentElement !== parent) return false;
        group.set(el, n.targets![c.target]);
      }
      for (const [el, target] of group) if (!items.has(el)) items.set(el, target);
      return group.size > 0;
    }
    const before = edits.slice().reverse().filter(include);
    if (!before.length || !include(gesture)) return;
    // A permutation has only one caption. Keep the ordered steps instead
    // when collapsing them could lose a reviewer's instruction or its target.
    if (before.some(n => n.body !== gesture.body)) return { before: [], after: [gesture] };
    const moved = preview.orderChanges(parent, [...items.keys()]);
    if (!moved) return;
    const targets = moved.map(({ el }) => items.get(el)!);
    const changes = moved.map(({ before, after }, target): Change => ({ target, property: 'siblingIndex', before, after }));
    return { before, after: changes.length ? [{ ...before[0], targets, changes }] : [] };
  }

  // A fresh pick can have a different anchorId. Only page bindings can prove that
  // two different picks still refer to the same live element.
  function plan(gesture: Note) {
    const edits = ctx.pageNotes(gesture.page).filter(pending).reverse();
    const updates = new Map<StoredNote, Change[]>();
    const fresh: Change[] = [];
    for (const change of gesture.changes!) {
      const ref = bindings.ref(gesture, change.target);
      const el = gesture.page === ctx.page && bindings.resolve(ref);
      let matched = false;
      for (const edit of edits) {
        const previous = edit.changes?.find(c => {
          if (c.property !== change.property) return false;
          const other = bindings.ref(edit, c.target);
          return other && (ref.key === other.key || el && el === bindings.resolve(other));
        });
        if (!previous) continue;
        const changes = updates.get(edit) ?? edit.changes!;
        updates.set(edit, changes.map(c => c === previous ? { ...c, after: change.after } : c));
        matched = true;
        break;
      }
      if (!matched) fresh.push(change);
    }
    if (updates.size && gesture.changes![0].property === 'siblingIndex') {
      const order = repeatedOrder(gesture, edits);
      if (order) return order;
    }
    const after: Note[] = [];
    for (const [edit, updated] of updates) {
      const changes = updated.filter(c => !equivalent(c.property, c.before, c.after));
      if (changes.length) after.push({ ...edit, changes, viewport: gesture.viewport, scroll: gesture.scroll });
    }
    if (fresh.length) after.push({ ...gesture, changes: fresh });
    return { before: [...updates.keys()], after };
  }

  async function write(before: StoredNote[], after: Note[], screenshot?: string, replay = false) {
    if (!before.length && after.length === 1) {
      const { file, revision, screenshot: old, screenshotOriginal, ...note } = after[0] as StoredNote;
      const request = retries.get(after[0]) ?? { note, screenshot };
      // If the POST committed but its response was lost, retry the identical capture.
      if (replay) retries.set(after[0], request);
      const saved = await ctx.transport.createEdit(request);
      retries.delete(after[0]);
      return [saved];
    }
    const page = (before[0] ?? after[0]).page;
    return ctx.transport.updateEdits({ page, before: before.map(({ id, revision }) => ({ id, revision })), after, screenshot });
  }

  async function commit(gesture: Note, screenshot: Promise<string | undefined>) {
    const { before, after } = plan(gesture);
    const saved = await write(before, after, await screenshot);
    record({ property: gesture.changes![0].property, before, after: saved });
  }

  // A caption changes the revision but isn't a canvas gesture. Link only
  // matching snapshots to the revision the store actually wrote.
  function relink(original: StoredNote, saved: StoredNote) {
    if (original.revision === saved.revision) return;
    for (const step of [...past(original.page), ...future]) {
      for (const side of [step.before, step.after]) {
        const index = side.findIndex(n => n.id === original.id && n.revision === original.revision);
        if (index >= 0) side[index] = saved;
      }
    }
  }

  function editRevised(original: StoredNote, saved: StoredNote) {
    if (!pending(original) || !original.changes) return;
    if (JSON.stringify(original.changes) === JSON.stringify(saved.changes)) {
      relink(original, saved);
      ctx.draftStore.saveSteps(original.page);
      return;
    }
    record({ property: original.changes[0].property, before: [original], after: [saved] });
  }

  function next(forward: boolean) {
    const notes = ctx.pageNotes();
    const current = new Map(notes.filter(pending).map(n => [n.id, n]));
    const stack = forward ? future : past(ctx.page);
    for (let i = stack.length - 1; i >= 0; i--) {
      const step = stack[i];
      const from = forward ? step.before : step.after, to = forward ? step.after : step.before;
      if (from.every(n => n.type === 'comment' ? notes.some(other =>
        other.id === n.id && other.done && other.revision === n.revision) : current.get(n.id)?.revision === n.revision) &&
          to.every(n => from.some(other => other.id === n.id) || !notes.some(other => other.id === n.id)))
        return { step, index: i };
    }
    // A new tab or a legacy page has only the saved instructions to undo.
    const last = !forward && [...current.values()].at(-1);
    if (last && last.changes?.length)
      return { step: { property: last.changes[0].property, before: [], after: [last] }, index: 0 };
  }

  async function travel(forward: boolean) {
    const action = next(forward);
    if (!action) return;
    const { step, index } = action, page = ctx.page;
    const from = forward ? step.before : step.after, to = forward ? step.after : step.before;
    const screenshot = to.length && !retries.has(to[0]) ? (await preview.captureAt({ kind: 'history', from, to })).data : undefined;
    const saved = await write(from, to.filter(n => n.type === 'edit'), screenshot, true);
    // Undo/redo keeps the current caption, including on earlier positions.
    for (const note of saved) {
      const previous = to.find(n => n.id === note.id);
      if (previous) relink(previous, note);
    }
    if (forward) {
      future.splice(index);
      past(page).push({ ...step, after: saved });
    } else {
      past(page).splice(index);
      future.push({ ...step, before: saved });
    }
    ctx.draftStore.saveSteps(page);
  }

  return { commit, editRevised, clearRedo, travel, undoProperty: () => next(false)?.step.property };
}
