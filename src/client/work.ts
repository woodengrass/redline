import type { StoredNote } from '../shared/types.ts';
import { hasInstruction, type DraftStore } from './draft-store.ts';
import type { Ctx } from './context.ts';

export function currentPageUrl(): URL {
  return new URL(location.href);
}

type Editor = Pick<StoredNote, 'app' | 'id'>;
type Work = { reveal(): void } & (
  | { kind: 'comment'; stash(): boolean }
  | { kind: 'text' | 'sketch' | 'sketchGesture' | 'inline' | 'drag' }
  | { kind: 'selection'; page: string; stash(): boolean }
  | { kind: 'retarget'; page: string; note: Editor; stash(): boolean }
  | { kind: 'pencil'; note: Editor; discard(): void }
  | { kind: 'reply'; note: Editor; stash(): boolean }
  | { kind: 'colour' | 'nudge'; flush(): Promise<boolean> | undefined }
);
export type WorkKind = Work['kind'];
type Transition = 'submit' | 'reload' | 'navigate' | 'openPage' | 'switchMode' | 'close' | 'endReview';
type Policy = 'allow' | 'flush' | 'stash' | 'block';
const live = { submit: 'block', reload: 'block', navigate: 'allow', openPage: 'block', switchMode: 'block', close: 'block', endReview: 'block' } as const;
const persisted = { submit: 'block', reload: 'block', navigate: 'stash', openPage: 'stash', switchMode: 'stash', close: 'stash', endReview: 'block' } as const;
const policies = {
  comment: { ...live, reload: 'stash' },
  text: live,
  sketch: live,
  sketchGesture: live,
  inline: live,
  drag: live,
  selection: persisted,
  retarget: persisted,
  pencil: { ...live, switchMode: 'allow', close: 'allow' },
  reply: { ...persisted, reload: 'stash' },
  colour: { ...live, submit: 'flush', navigate: 'flush', openPage: 'flush', switchMode: 'flush', close: 'flush' },
  nudge: { ...live, navigate: 'flush', switchMode: 'flush', close: 'flush' },
} satisfies Record<WorkKind, Record<Transition, Policy>>;

export function createWork(app: string, store: DraftStore, toast: Ctx['toast'], busy: () => boolean,
  page: () => string, revealSelection: () => void) {
  const sources: (() => Work[])[] = [];
  function current(allPages: boolean) {
    const work = sources.flatMap(source => source());
    if (!allPages) return work;
    for (const [route, saved] of store.selections) {
      // Sketch can occupy the canvas while this route's Edit draft is stashed.
      if (!hasInstruction(saved) || work.some(item => 'page' in item && item.page === route)) continue;
      const reveal = route === page() ? revealSelection : () => toast(`Return to ${route} to save or cancel the selection draft.`, true, undefined, [{
        label: 'Return to draft', primary: true, onClick: () => navigate(saved.url || route, true, route),
      }]);
      const state = { page: route, reveal, stash: () => store.saveSelection(route, saved) };
      work.push(saved.id ? { ...state, kind: 'retarget', note: { app, id: saved.id } } : { ...state, kind: 'selection' });
    }
    return work;
  }

  function before(transition: Transition, retry?: () => void): boolean {
    const work = current(transition === 'submit' || transition === 'endReview').filter(item =>
      transition !== 'submit' || !('note' in item) || (item.note.app ?? '') === app);
    const policy = (item: Work) => policies[item.kind][transition];
    // SPA navigation was already committed. Settle the old page before swapping selections.
    for (const item of work) {
      if (policy(item) !== 'flush' || !('flush' in item)) continue;
      const pending = item.flush();
      if (pending && retry) {
        void pending.then(saved => { if (saved) retry(); });
        return false;
      }
    }
    if (transition !== 'navigate' && busy()) {
      if (transition === 'submit') toast('Saving the current edit. Submit when it finishes.');
      if (transition === 'endReview') toast('Saving the current edit. Close Redline when it finishes.');
      return false;
    }
    let discard: (() => void) | undefined;
    for (const item of work) {
      if (policy(item) !== 'block') continue;
      if (transition === 'reload') return false;
      if (transition === 'openPage' && item.kind === 'pencil' &&
        window.confirm('Discard your unsaved note revision and open another page?')) {
        discard = item.discard;
        continue;
      }
      const action = transition === 'submit' ? 'submitting' : transition === 'close' || transition === 'endReview' ? 'closing Redline'
        : transition === 'switchMode' ? 'switching modes' : 'opening another page';
      toast(`Save or cancel your draft before ${action}.`, true);
      item.reveal();
      return false;
    }
    for (const item of work) {
      if (policy(item) !== 'stash' || !('stash' in item) || item.stash()) continue;
      if (transition === 'navigate' || transition === 'switchMode' || transition === 'close') continue;
      if (transition !== 'reload') item.reveal();
      return false;
    }
    discard?.();
    return true;
  }

  function navigate(address: string, sameApp: boolean, returning?: string) {
    const url = new URL(address, location.href);
    if (!['http:', 'https:'].includes(url.protocol)) return;
    if (!before('openPage', () => navigate(address, sameApp, returning))) return;
    if (returning && !store.returnTo(returning)) return;
    location.href = sameApp ? location.origin + url.pathname + url.search + url.hash : url.href;
  }

  return {
    before, navigate,
    returnToApp(origin: string) {
      location.replace(origin + location.pathname + location.search + location.hash);
    },
    origin: (page: string) => ({ page, url: location.href, title: document.title }),
    track(source: () => Work[]) { sources.push(source); },
    openRevision(note: StoredNote, editor: 'pencil' | 'retarget') {
      const work = current(true);
      const owner = work.find(item => (item.kind === 'pencil' || item.kind === 'retarget') &&
        (item.note.app ?? '') === (note.app ?? '') && item.note.id === note.id);
      const existing = owner ?? (editor === 'pencil' && work.find(item => item.kind === 'pencil'));
      if (!existing) return true;
      existing.reveal();
      return false;
    },
    reload(revision: number) {
      if (revision > store.viewStore.revision() && before('reload') && store.viewStore.completed(revision)) location.reload();
    },
  };
}
