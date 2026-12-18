// useCommandActions wires the command palette's callbacks to the app's
// navigation, file-operation and view handlers. It closes over the currently
// active side, language and theme, so the palette always reflects live state.
// Keeping this here leaves App with plain handler wiring instead of a large
// object literal.

import type { Dispatch, SetStateAction } from 'react';
import type { CommandActions } from '../lib/commands';
import { useDialogsStore } from '../store/dialogsStore';
import { useSessionStore } from '../store/sessionStore';
import type { Side } from '../types';

export interface CommandActionsOptions {
  selectAll: (s: Side) => void;
  clearSelection: (s: Side) => void;
  computeSize: (s: Side, allSelected: boolean) => void;
  setPathEditTick: Dispatch<SetStateAction<number>>;
  setFinderOpen: Dispatch<SetStateAction<boolean>>;
  setDrivesMenu: Dispatch<SetStateAction<Side | null>>;
  setBookmarksOpen: Dispatch<SetStateAction<boolean>>;
  setDirCompare: Dispatch<SetStateAction<boolean>>;
  setHighlightNew: Dispatch<SetStateAction<boolean>>;
  setLang: CommandActions['setLang'];
  setTheme: CommandActions['setTheme'];
  openViewer: (edit: boolean) => void;
  startCopyMove: (op: 'copy' | 'move', cursorOnly: boolean) => void;
  startArchive: () => void;
  startExtract: (folder: boolean) => void;
  startMkdir: () => void;
  startNewFile: () => void;
  startRename: () => void;
  startBulkRename: () => void;
  startDelete: () => void;
  startProperties: () => void;
  copyPaths: (names: boolean) => Promise<void>;
  openCursorContextMenu: () => void;
  toggleTerminal: () => void;
  terminalHere: () => void;
  addCurrent: () => void;
  startSelectForCompare: () => void;
  startCompareForSelected: () => void;
  startSync: () => void;
  startSetNewItemHours: () => void;
}

export function useCommandActions(opts: CommandActionsOptions): CommandActions {
  const {
    selectAll,
    clearSelection,
    computeSize,
    setPathEditTick,
    setFinderOpen,
    setDrivesMenu,
    setBookmarksOpen,
    setDirCompare,
    setHighlightNew,
    setLang,
    setTheme,
    openViewer,
    startCopyMove,
    startArchive,
    startExtract,
    startMkdir,
    startNewFile,
    startRename,
    startBulkRename,
    startDelete,
    startProperties,
    copyPaths,
    openCursorContextMenu,
    toggleTerminal,
    terminalHere,
    addCurrent,
    startSelectForCompare,
    startCompareForSelected,
    startSync,
    startSetNewItemHours,
  } = opts;

  const setDialog = useDialogsStore((s) => s.setDialog);
  // Session state and its navigation actions come straight from the store, so
  // the palette follows the active side without App threading them in.
  const side = useSessionStore((s) => s.side);
  const setSide = useSessionStore((s) => s.setSide);
  const goUp = useSessionStore((s) => s.goUp);
  const refresh = useSessionStore((s) => s.refresh);
  const refreshBoth = useSessionStore((s) => s.refreshBoth);
  const newTab = useSessionStore((s) => s.newTab);
  const closeTab = useSessionStore((s) => s.closeTab);
  const cycleTab = useSessionStore((s) => s.cycleTab);
  const sortBy = useSessionStore((s) => s.sortBy);
  const toggleHidden = useSessionStore((s) => s.toggleHidden);
  const otherSide: Side = side === 'left' ? 'right' : 'left';

  return {
    goUp: () => goUp(side),
    editPath: () => setPathEditTick((x) => x + 1),
    switchPanel: () => setSide(otherSide),
    focusLeft: () => setSide('left'),
    focusRight: () => setSide('right'),
    refresh: () => refresh(side),
    refreshBoth,
    find: () => setFinderOpen(true),
    drivesLeft: () => setDrivesMenu('left'),
    drivesRight: () => setDrivesMenu('right'),
    newTab: () => newTab(side),
    closeTab: () => closeTab(side),
    nextTab: () => cycleTab(side, 1),
    prevTab: () => cycleTab(side, -1),
    view: () => openViewer(false),
    edit: () => openViewer(true),
    copy: () => startCopyMove('copy', false),
    move: () => startCopyMove('move', false),
    archive: startArchive,
    extractAll: () => startExtract(true),
    extractHere: () => startExtract(false),
    newFolder: startMkdir,
    newFile: startNewFile,
    rename: startRename,
    bulkRename: startBulkRename,
    del: startDelete,
    properties: startProperties,
    copyPath: () => void copyPaths(false),
    copyName: () => void copyPaths(true),
    contextMenu: openCursorContextMenu,
    toggleTerminal,
    terminalHere,
    selectAll: () => selectAll(side),
    clearSelection: () => clearSelection(side),
    sort: (key) => sortBy(side, key),
    showBookmarks: () => setBookmarksOpen(true),
    addBookmark: addCurrent,
    showNetwork: () => setDialog({ kind: 'network' }),
    setLang,
    setTheme,
    calcSize: () => computeSize(side, true),
    toggleHidden: () => toggleHidden(side),
    selectForCompare: startSelectForCompare,
    compareForSelected: startCompareForSelected,
    syncDirs: startSync,
    toggleDirCompare: () => setDirCompare((v) => !v),
    toggleHighlightNew: () => setHighlightNew((v) => !v),
    setNewItemHours: startSetNewItemHours,
  };
}
