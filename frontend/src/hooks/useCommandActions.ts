// useCommandActions wires the command palette's callbacks to the app's
// navigation, file-operation and view handlers. It closes over the currently
// active side, language and theme, so the palette always reflects live state.
// Keeping this here leaves App with plain handler wiring instead of a large
// object literal.

import type { Dispatch, SetStateAction } from 'react';
import type { Dialog } from '../components/DialogHost';
import type { CommandActions } from '../lib/commands';
import type { Side, SortKey } from '../types';

export interface CommandActionsOptions {
  side: Side;
  otherSide: Side;
  setSide: Dispatch<SetStateAction<Side>>;
  goUp: (s: Side) => void;
  refresh: (s: Side, focusName?: string) => Promise<void>;
  refreshBoth: () => Promise<void>;
  newTab: (s: Side) => void;
  closeTab: (s: Side) => void;
  cycleTab: (s: Side, delta: number) => void;
  sortBy: (s: Side, key: SortKey) => void;
  selectAll: (s: Side) => void;
  clearSelection: (s: Side) => void;
  toggleHidden: (s: Side) => void;
  computeSize: (s: Side, allSelected: boolean) => void;
  setPathEditTick: Dispatch<SetStateAction<number>>;
  setFinderOpen: Dispatch<SetStateAction<boolean>>;
  setDrivesMenu: Dispatch<SetStateAction<Side | null>>;
  setDialog: Dispatch<SetStateAction<Dialog | null>>;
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
    side,
    otherSide,
    setSide,
    goUp,
    refresh,
    refreshBoth,
    newTab,
    closeTab,
    cycleTab,
    sortBy,
    selectAll,
    clearSelection,
    toggleHidden,
    computeSize,
    setPathEditTick,
    setFinderOpen,
    setDrivesMenu,
    setDialog,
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
