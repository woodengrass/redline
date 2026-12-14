// The state one mounted overlay shares between its parts (bar, panel, pins, draft, text, sketch,
// keys). Each part is a function `(ctx) => { its actions }`; mount() assigns them all onto ctx,
// so a part calls another through ctx and never imports it.

import type { Note, NoteType, StoredNote, Target } from '../shared/types.ts';
import type { Life } from './dom.ts';
import type { Shield } from './shield.ts';
import type { Mark } from './capture.ts';
import type { SketchLayer } from './sketch.ts';
import type { OverlayConfig } from './options.ts';
import type { Translate } from './strings.ts';
import type { noteCommands, transport } from './transport.ts';
import type { createWork } from './work.ts';
import type { DraftStore, Store } from './draft-store.ts';

export interface ToastAction { label: string; title?: string; primary?: boolean; onClick(): void }
export type Mode = 'idle' | 'text' | 'comment' | 'sketch' | 'edit';

export interface Draft {
  origin: { page: string; url: string; title: string };
  type: Exclude<NoteType, 'edit'>; el?: Element | null; whole?: boolean; x: number; y: number;
  target?: Target;     // retained when a restored comment's element no longer resolves
  from?: string; to?: string; sketch?: SketchLayer; editor?: HTMLElement;
  pos?: { x: number; y: number };     // where the popover was dragged to (D69): kept until the draft closes
}

/** Kept in sessionStorage, so a reload comes back to the same view. */
export interface ViewState {
  open: boolean; mode: Mode; panel: boolean; scope: 'page' | 'all'; showDone: boolean;
}

export interface Layers {
  launcher: HTMLButtonElement; hl: HTMLElement; hlLabel: HTMLElement; pins: HTMLElement; tip: HTMLElement;
  bar: HTMLElement; panel: HTMLElement; popLayer: HTMLElement; toast: HTMLElement;
}

export interface Ctx extends UiParts {
  /* fixed for the overlay's life */
  config: OverlayConfig;
  transport: typeof transport;
  store: Store;
  draftStore: DraftStore;
  work: ReturnType<typeof createWork>;
  life: Life;
  shield: Shield;
  host: HTMLElement;
  shadow: ShadowRoot;
  ui: HTMLElement;
  el: Layers;
  /** This app's notes are pinned and numbered; others are only listed (D17). */
  app: string;
  /** Storage prefix and `data-<ns>-open` trigger attribute. */
  ns: string;
  errors(): string[];
  /** Localized UI text with interpolated values. */
  t: Translate;
  shoot(mark: Mark): Promise<string | undefined>;

  /* changing state */
  state: ViewState;
  savedNotes: StoredNote[];
  version: string;
  draft: Draft | null;
  page: string;
  focusId: string | null;
  /** A save is running: picking pauses. */
  busy: boolean;

  /* core (mount.ts) */
  persist(): void;
  poll(force?: boolean): Promise<void>;
  setOpen(v: boolean): void;
  setMode(m: Mode): boolean;
  renderAll(): void;
  releaseTextFocus(): void;
  checkPage(): boolean;
  pageNotes(p?: string, a?: string): StoredNote[];
  numberOf(n: Note): number;
  openCount(): number;
  /** Store calls from the UI: toast on failure, reload on success. */
  notes: ReturnType<typeof noteCommands>;
}

export interface UiParts {
  syncLoop(hasPins: boolean): void;
  syncEditor(invalidate?: boolean): void;
  editRevised(original: StoredNote, saved: StoredNote): void;
  preview: Pick<ReturnType<typeof import('./preview.ts').livePreview>, 'captureAt'>;
  bindings: ReturnType<typeof import('./anchor.ts').createBindings>;
  editSelection(note: StoredNote): void;
  /* toast.ts */
  /** Returns close. With `actions` (v7): clickable, 8 s by default, paused on hover, with ✕. */
  toast(msg: string, err?: boolean, ms?: number, actions?: ToastAction[]): () => void;
  savingNotice(): () => void;
  /* bar.ts */
  renderBar(): void;
  renderLauncher(): void;
  syncPanel(): void;
  panelState(): { open: boolean; width: number };
  showHl(el: Element, label: string | null, cls?: string): void;
  hideHl(): void;
  /* review.ts */
  review: { toolbar: HTMLSpanElement; panelSubmit: HTMLButtonElement; close: HTMLButtonElement; renderScope(): void; submitted(id: string): boolean };
  /* drag.ts */
  placeLauncher(): void;
  placeBar(): void;
  placeTools(): void;
  /** The gate or a toast next to a moved toolbar; the stylesheet's place otherwise. */
  placeNearBar(node: HTMLElement): void;
  /* pins.ts */
  previewMarks(note?: Note): void;
  renderPins(mode?: 'refresh' | 'scroll' | 'layout'): boolean;
  targetOf(n: Note): Element | null;
  /* panel.ts */
  renderPanel(): void;
  togglePanel(v?: boolean): void;
  closeZoom(): boolean;
  /* draft.ts */
  openDraft(d: Draft): void;
  cancelDraft(): void;
  renderPop(): void;
  placePop(): void;
  restoreDraft(): boolean;
  /* text.ts */
  startTextEdit(block: Element): Promise<void>;
  /* sketch-tools.ts */
  startSketch(): void;
  endSketch(keep: boolean): void;
  renderTools(): void;
  /** A key while sketching; true when it was the sketch's. */
  sketchKey(e: KeyboardEvent): boolean;
}

/** One overlay part: gets the shared context, returns the actions it provides. */
export type Part<K extends keyof Ctx> = (ctx: Ctx) => Pick<Ctx, K>;

export const ICON = `<svg viewBox="0 0 24 24" fill="none" style="stroke:var(--ink)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/><path d="M14 20h6"/></svg>`;
