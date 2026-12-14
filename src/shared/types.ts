// The note model shared by the overlay (browser) and the store (Node).
// Everything in `Note` except body/reply/done is written into the anchor comment
// of the markdown file; body, reply and done live in the markdown itself so an
// agent (or a human) can edit them by hand.

export type NoteType = 'comment' | 'sketch' | 'text' | 'edit';
export type Rect = [number, number, number, number];
export type Drawing = { c?: string } & (
  | { t: 'rect' | 'arrow' | 'line'; x1: number; y1: number; x2: number; y2: number }
  | { t: 'pen'; pts: [number, number][] }
  | { t: 'text'; x: number; y: number; s: string });
export type EditProperty = 'text' | 'display' | 'translate' | 'width' | 'height' | 'color' | 'background-color' | 'siblingIndex';
export interface Change {
  target: number; // index in targets
  property: EditProperty;
  before: string;
  after: string;
}

export interface SourceLoc {
  file: string;   // repo-relative where we can tell, otherwise as reported by the framework
  line?: number;
  col?: number;
}

export interface Target {
  anchorId?: string;        // browser preview identity, not a source-code locator
  selector?: string;        // best unique CSS selector we could build
  testid?: string;          // data-testid / data-test / data-cy
  id?: string;
  xpath?: string;
  tag?: string;
  text?: string;            // trimmed text snippet, used to re-find the element
  role?: string;
  name?: string;            // accessible name
  html?: string;            // outerHTML excerpt
  source?: SourceLoc;       // where the element is written in source (framework dev metadata)
  components?: string[];    // component chain, innermost first (React/Svelte where available)
  box?: [number, number, number, number]; // document coords x,y,w,h at capture time
  fx?: number;              // pin position as a fraction of the element box
  fy?: number;
}

export interface Note {
  id: string;
  type: NoteType;
  page: string;             // normalised pathname; one markdown file per page (per app)
  app?: string;             // monorepos: the dev server's folder relative to the root, e.g. "apps/web"
  url: string;
  title?: string;           // document.title
  at: string;               // 'YYYY-MM-DD HH:MM'
  whole?: boolean;          // note about the whole page, no element
  target?: Target;
  targets?: Target[];
  regions?: Rect[]; // document coordinates, zero size for a point
  drawings?: Drawing[]; // document coordinates
  changes?: Change[];
  previewFinished?: boolean;
  viewport?: [number, number, number]; // width, height, devicePixelRatio
  scroll?: [number, number];
  theme?: 'light' | 'dark';
  from?: string;            // text notes: current text
  to?: string;              // text notes: wanted text
  screenshot?: string;      // path relative to the page file, e.g. ../assets/<id>.png
  screenshotOriginal?: boolean; // recapturing a revised edit was unavailable
  sketch?: string;          // ../assets/<id>.svg
  errors?: string[];        // recent console errors at capture time
  /** A conversation on the note, oldest first, separate from the Markdown `reply` line. */
  messages?: NoteMessage[];
  // markdown-owned
  body: string;
  reply: string;
  done: boolean;
}

export interface NoteMessage {
  body: string;
  /** Who wrote it: 'reviewer', 'agent', 'owner', or a product's own kind. Styles the bubble. */
  kind?: string;
  at?: string;
}

/** Computed from the stored instruction and sent over HTTP and MCP. */
export type StoredNote = Note & { revision: string; file: string };

export interface NewNoteRequest {
  note: Omit<Note, 'reply' | 'done' | 'screenshot' | 'sketch' | 'at' | 'id'> & { id?: string };
  screenshot?: string;      // data:image/png;base64,...
  sketch?: string;          // raw SVG
}

export type Opened = Pick<StoredNote, 'id' | 'revision'>;
/** Overlay only. Replace just the instructions touched by one gesture on one page. */
export interface EditUpdate {
  page: string;
  before: Opened[];
  after: Note[];
  screenshot?: string;
}
export type RevisionChanges = Partial<Pick<Note, 'body' | 'to' | 'targets' | 'regions' | 'drawings' | 'scroll' | 'viewport'>> &
  { afterValues?: string[]; screenshotData?: string; sketchData?: string; discardEdit?: boolean; done?: boolean; message?: NoteMessage; reply?: string };
export type NoteCommand =
  | { kind: 'setDone'; opened: Opened; done: boolean }
  | { kind: 'revise'; opened: Opened; changes: RevisionChanges }
  | { kind: 'remove'; opened: Opened }
  | { kind: 'reply'; id: string; reply: string }
  | { kind: 'message'; id: string; message: NoteMessage };

export interface NotesResponse {
  version: string;
  root: string;             // folder (relative to project root) holding the notes
  notes: StoredNote[];
}

export type LiveQueryRequest = { kind: 'console' } | { kind: 'dom'; target: Target; noteId: string; index: number; readOnlyComment: boolean };

export const API_BASE = '/__redline';
