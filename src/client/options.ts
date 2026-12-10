import type { PageKeyMode } from '../shared/page.ts';
import type { LauncherPosition } from '../shared/place.ts';

export interface OverlayConfig {
  hotkey: string;
  launcher: boolean;
  draggable: boolean;
  dir: string;
  app?: string;
  launcherPosition?: LauncherPosition;
  launcherSize?: string | number;
  pageKey?: PageKeyMode;
  live?: boolean;
}
