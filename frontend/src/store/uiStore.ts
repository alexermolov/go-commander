// Transient UI state shared across the app: the viewer and file diff overlays,
// the compare-file clipboard, directory-compare mode and the open/close state
// of the menus, command palette and finder. Any callback (file actions, the
// command palette, dialogs, keyboard handlers) can open an overlay without the
// setter being threaded through App as props.
//
// Unlike sessionStore (whose setters mirror the old useState pair), this store
// exposes named actions so callers express intent (openViewer, closeFinder)
// rather than reaching for a raw setter.

import { create } from 'zustand';
import { useDialogsStore } from './dialogsStore';
import { useOpsStore } from './opsStore';
import type { CompareFile, DiffState, Side, ViewerState } from '../types';

interface UiState {
  viewer: ViewerState | null;
  diff: DiffState | null;
  compareFile: CompareFile | null;
  dirCompare: boolean;
  commandOpen: boolean;
  finderOpen: boolean;
  finderFocus: number;
  drivesMenu: Side | null;
  bookmarksOpen: boolean;
  pathEditTick: number;

  openViewer: (state: ViewerState) => void;
  closeViewer: () => void;
  openDiff: (state: DiffState) => void;
  closeDiff: () => void;
  setCompareFile: (file: CompareFile | null) => void;
  toggleDirCompare: () => void;
  openCommands: () => void;
  closeCommands: () => void;
  openFinder: () => void;
  closeFinder: () => void;
  // Signals the finder to refocus (it re-runs its search on each bump).
  bumpFinderFocus: () => void;
  openDrivesMenu: (side: Side) => void;
  closeDrivesMenu: () => void;
  openBookmarks: () => void;
  closeBookmarks: () => void;
  // Asks the active panel to start editing its path.
  bumpPathEdit: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  viewer: null,
  diff: null,
  compareFile: null,
  dirCompare: false,
  commandOpen: false,
  finderOpen: false,
  finderFocus: 0,
  drivesMenu: null,
  bookmarksOpen: false,
  pathEditTick: 0,

  openViewer: (viewer) => set({ viewer }),
  closeViewer: () => set({ viewer: null }),
  openDiff: (diff) => set({ diff }),
  closeDiff: () => set({ diff: null }),
  setCompareFile: (compareFile) => set({ compareFile }),
  toggleDirCompare: () => set((s) => ({ dirCompare: !s.dirCompare })),
  openCommands: () => set({ commandOpen: true }),
  closeCommands: () => set({ commandOpen: false }),
  openFinder: () => set({ finderOpen: true }),
  closeFinder: () => set({ finderOpen: false }),
  bumpFinderFocus: () => set((s) => ({ finderFocus: s.finderFocus + 1 })),
  openDrivesMenu: (drivesMenu) => set({ drivesMenu }),
  closeDrivesMenu: () => set({ drivesMenu: null }),
  openBookmarks: () => set({ bookmarksOpen: true }),
  closeBookmarks: () => set({ bookmarksOpen: false }),
  bumpPathEdit: () => set((s) => ({ pathEditTick: s.pathEditTick + 1 })),
}));

// True while any overlay that owns the keyboard is open. Combines this store's
// overlays with the modal dialog/password prompt from the dialogs store and the
// operation prompt (delete/copy error or conflict) from the ops store, so the
// keyboard layer does not have to enumerate them itself.
export function useOverlayOpen(): boolean {
  const uiOpen = useUiStore(
    (s) =>
      s.viewer !== null ||
      s.diff !== null ||
      s.bookmarksOpen ||
      s.drivesMenu !== null ||
      s.commandOpen ||
      s.finderOpen,
  );
  const dialogOpen = useDialogsStore((s) => s.dialog !== null || s.passwordPrompt !== null);
  const promptOpen = useOpsStore((s) => s.prompt !== null);
  return uiOpen || dialogOpen || promptOpen;
}
