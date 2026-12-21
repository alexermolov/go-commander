// Central keyboard handling for the two-panel file manager. The handler is
// registered once on window and reads the latest state/actions through a ref,
// so it never needs to be re-bound as state changes. Overlays (viewer, dialogs,
// menus, palette, finder) own their own keys while open.

import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { Row } from '../components/FileTable';
import type { PanelState, Side } from '../types';
import { useSessionStore } from '../store/sessionStore';
import { activeTabOf, rowsFor } from '../lib/panelState';

export interface GlobalKeyActions {
  toggleTerminal: () => void;
  openCommands: () => void;
  editPath: () => void;
  focusSide: (side: Side) => void;
  openBookmarks: () => void;
  openDrivesMenu: (side: Side) => void;
  openFinder: () => void;
  cycleTab: (side: Side, delta: number) => void;
  newTab: (side: Side) => void;
  closeTab: (side: Side) => void;
  addBookmarkCurrent: () => void;
  clearSelection: (side: Side) => void;
  selectAll: (side: Side) => void;
  refresh: (side: Side) => void;
  goTo: (side: Side, path: string) => void;
  historyGo: (side: Side, delta: number) => void;
  startArchive: () => void;
  startExtract: (folder: boolean) => void;
  openContextMenu: () => void;
  moveCursor: (side: Side, delta: number) => void;
  setCursor: (side: Side, index: number) => void;
  activateRow: (side: Side, row: Row) => void;
  goUp: (side: Side) => void;
  toggleSelectAtCursor: (side: Side, advance?: boolean) => void;
  openViewer: (edit: boolean) => void;
  startNewFile: () => void;
  startCopyMove: (op: 'copy' | 'move', cursorOnly: boolean) => void;
  startBulkRename: () => void;
  startRename: () => void;
  startMkdir: () => void;
  startDelete: (recycle?: boolean) => void;
  startProperties: () => void;
  copyPath: () => void;
  setFilter: (side: Side, value: string) => void;
  calcSize: (side: Side, allSelected: boolean) => void;
  toggleHidden: (side: Side) => void;
  clipboardCopy: () => void;
  clipboardCut: () => void;
  clipboardPaste: () => void;
}

export interface GlobalKeyOptions {
  /** True while any overlay that captures keys is open. */
  overlayOpen: boolean;
  terminalOpen: boolean;
  side: Side;
  otherSide: Side;
  panels: Record<Side, PanelState>;
  leftFilterRef: RefObject<HTMLInputElement | null>;
  rightFilterRef: RefObject<HTMLInputElement | null>;
  actions: GlobalKeyActions;
}

// The session-owned actions (navigation, tabs, cursor, filters) are read from
// the session store by useGlobalKeys, so callers only supply the app-level
// callbacks here.
export type AppKeyActions = Omit<
  GlobalKeyActions,
  | 'focusSide'
  | 'cycleTab'
  | 'newTab'
  | 'closeTab'
  | 'refresh'
  | 'goTo'
  | 'historyGo'
  | 'moveCursor'
  | 'setCursor'
  | 'goUp'
  | 'setFilter'
  | 'toggleHidden'
>;

export interface GlobalKeyHookOptions {
  /** True while any overlay that captures keys is open. */
  overlayOpen: boolean;
  terminalOpen: boolean;
  leftFilterRef: RefObject<HTMLInputElement | null>;
  rightFilterRef: RefObject<HTMLInputElement | null>;
  actions: AppKeyActions;
}

export function useGlobalKeys(options: GlobalKeyHookOptions): void {
  const ref = useRef(options);
  ref.current = options;

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Merge the current session state and its navigation actions with the
      // app-level callbacks, then dispatch against the fully resolved options.
      const st = useSessionStore.getState();
      const o = ref.current;
      runGlobalKey(e, {
        overlayOpen: o.overlayOpen,
        terminalOpen: o.terminalOpen,
        side: st.side,
        otherSide: st.side === 'left' ? 'right' : 'left',
        panels: st.panels,
        leftFilterRef: o.leftFilterRef,
        rightFilterRef: o.rightFilterRef,
        actions: {
          focusSide: st.setSide,
          cycleTab: st.cycleTab,
          newTab: st.newTab,
          closeTab: st.closeTab,
          refresh: st.refresh,
          goTo: st.goTo,
          historyGo: st.historyGo,
          moveCursor: st.moveCursor,
          setCursor: st.setCursor,
          goUp: st.goUp,
          setFilter: st.setFilter,
          toggleHidden: st.toggleHidden,
          ...o.actions,
        },
      });
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
}

// runGlobalKey dispatches a single key event against the current state. It is
// exported so the keyboard map can be exercised outside the React tree.
export function runGlobalKey(e: KeyboardEvent, o: GlobalKeyOptions): void {
  const a = o.actions;
  if (o.overlayOpen) {
    return; // overlays own their keys
  }
  // Ctrl+` toggles the embedded terminal. The backtick key is also matched by
  // its physical code and by the Russian "ё" so any layout works.
  if (
    (e.ctrlKey || e.metaKey) &&
    (e.code === 'Backquote' || e.key === '`' || e.key === '~' || e.key === 'ё' || e.key === 'Ё')
  ) {
    e.preventDefault();
    a.toggleTerminal();
    return;
  }
  // While the terminal is focused it owns every other key: the shell handles
  // typing, Escape, function keys and so on.
  if (o.terminalOpen && (e.target as HTMLElement | null)?.closest('.terminal-panel')) {
    return;
  }
  const target = e.target as HTMLElement | null;
  if (target?.dataset.pathInput === 'true') {
    return; // the path field owns its keys (copy/paste, Enter to open)
  }
  const inInput =
    target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || Boolean(target?.isContentEditable);
  const isFunctionKey = /^F\d{1,2}$/.test(e.key);
  const hasMod = e.ctrlKey || e.altKey || e.metaKey;

  if (inInput && !isFunctionKey && !hasMod) {
    return; // let the filter input handle typing
  }
  // While editing text let the browser handle Ctrl+C/X/V/A.
  if (inInput && e.ctrlKey && (e.key === 'c' || e.key === 'C' || e.key === 'x' || e.key === 'X' || e.key === 'v' || e.key === 'V' || e.key === 'a' || e.key === 'A')) {
    return;
  }

  const tab = activeTabOf(o.panels[o.side]);
  const ctrl = e.ctrlKey;

  if (ctrl && (e.key === 'p' || e.key === 'P')) {
    e.preventDefault();
    a.openCommands();
    return;
  }
  if (ctrl && !e.shiftKey && (e.key === 'l' || e.key === 'L')) {
    e.preventDefault();
    a.calcSize(o.side, true);
    return;
  }
  if (ctrl && e.shiftKey && (e.key === 'l' || e.key === 'L')) {
    e.preventDefault();
    a.editPath();
    return;
  }
  if (ctrl && (e.key === 'h' || e.key === 'H')) {
    e.preventDefault();
    a.toggleHidden(o.side);
    return;
  }
  if (ctrl && e.shiftKey && (e.key === 'c' || e.key === 'C')) {
    e.preventDefault();
    a.copyPath();
    return;
  }
  if (ctrl && !e.shiftKey && (e.key === 'c' || e.key === 'C')) {
    e.preventDefault();
    a.clipboardCopy();
    return;
  }
  if (ctrl && !e.shiftKey && (e.key === 'x' || e.key === 'X')) {
    e.preventDefault();
    a.clipboardCut();
    return;
  }
  if (ctrl && !e.shiftKey && (e.key === 'v' || e.key === 'V')) {
    e.preventDefault();
    a.clipboardPaste();
    return;
  }
  if (e.key === 'Tab' && !ctrl) {
    e.preventDefault();
    a.focusSide(o.otherSide);
    return;
  }
  if (ctrl && (e.key === 'Tab' || e.key === 'PageDown' || e.key === 'PageUp')) {
    e.preventDefault();
    a.cycleTab(o.side, e.key === 'PageUp' || e.shiftKey ? -1 : 1);
    return;
  }
  if (ctrl && !e.shiftKey && (e.key === 't' || e.key === 'T')) {
    e.preventDefault();
    a.newTab(o.side);
    return;
  }
  if (ctrl && !e.shiftKey && (e.key === 'w' || e.key === 'W')) {
    e.preventDefault();
    a.closeTab(o.side);
    return;
  }
  if (ctrl && (e.key === 'd' || e.key === 'D')) {
    e.preventDefault();
    if (e.shiftKey) {
      a.addBookmarkCurrent();
    } else {
      a.openBookmarks();
    }
    return;
  }
  if (ctrl && (e.key === 'a' || e.key === 'A')) {
    e.preventDefault();
    if (e.shiftKey) {
      a.clearSelection(o.side);
    } else {
      a.selectAll(o.side);
    }
    return;
  }
  if (ctrl && (e.key === 'r' || e.key === 'R')) {
    e.preventDefault();
    a.refresh(o.side);
    return;
  }
  if (ctrl && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    // Navigate the active panel to the other panel's path (TC style).
    const src = activeTabOf(o.panels[e.key === 'ArrowLeft' ? 'left' : 'right']);
    if (src) {
      a.goTo(o.side, src.path);
    }
    return;
  }
  if (e.altKey && !ctrl && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    a.historyGo(o.side, e.key === 'ArrowLeft' ? -1 : 1);
    return;
  }
  if (e.altKey && (e.key === 'F1' || e.key === 'F2')) {
    e.preventDefault();
    a.openDrivesMenu(e.key === 'F1' ? 'left' : 'right');
    return;
  }
  if (e.altKey && e.key === 'F7') {
    e.preventDefault();
    a.openFinder();
    return;
  }
  if (e.altKey && e.key === 'F5') {
    e.preventDefault();
    a.startArchive();
    return;
  }
  if (e.altKey && e.key === 'F9') {
    e.preventDefault();
    a.startExtract(true);
    return;
  }
  if (e.altKey && !ctrl && e.key === 'Enter') {
    e.preventDefault();
    a.startProperties();
    return;
  }
  // Shift+F10 and the dedicated Menu key open the native context menu.
  if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
    e.preventDefault();
    a.openContextMenu();
    return;
  }

  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault();
      a.moveCursor(o.side, 1);
      return;
    case 'ArrowUp':
      e.preventDefault();
      a.moveCursor(o.side, -1);
      return;
    case 'PageDown':
      e.preventDefault();
      a.moveCursor(o.side, 15);
      return;
    case 'PageUp':
      e.preventDefault();
      a.moveCursor(o.side, -15);
      return;
    case 'Home':
      e.preventDefault();
      a.setCursor(o.side, 0);
      return;
    case 'End': {
      e.preventDefault();
      // Derive the (sorted) rows only when a key actually needs them, so the
      // common arrow-key path does not re-sort the directory on every press.
      const rows = rowsFor(o.panels[o.side]);
      a.setCursor(o.side, rows.length - 1);
      return;
    }
    case 'Enter': {
      e.preventDefault();
      const rows = rowsFor(o.panels[o.side]);
      const row = rows[tab?.cursor ?? 0];
      if (row) {
        a.activateRow(o.side, row);
      }
      return;
    }
    case 'Backspace':
      e.preventDefault();
      a.goUp(o.side);
      return;
    case ' ': {
      e.preventDefault();
      a.toggleSelectAtCursor(o.side, false);
      return;
    }
    case 'Insert': {
      e.preventDefault();
      a.toggleSelectAtCursor(o.side);
      return;
    }
    case 'Escape':
      e.preventDefault();
      a.clearSelection(o.side);
      return;
    case 'F2':
      e.preventDefault();
      a.refresh(o.side);
      return;
    case 'F3':
      e.preventDefault();
      a.openViewer(false);
      return;
    case 'F4':
      e.preventDefault();
      if (e.shiftKey) {
        a.startNewFile();
      } else {
        a.openViewer(true);
      }
      return;
    case 'F5':
      e.preventDefault();
      a.startCopyMove('copy', e.shiftKey);
      return;
    case 'F6':
      e.preventDefault();
      if (e.shiftKey) {
        if ((tab?.selected.length ?? 0) >= 2) {
          a.startBulkRename();
        } else {
          a.startRename();
        }
      } else {
        a.startCopyMove('move', false);
      }
      return;
    case 'F7':
      e.preventDefault();
      a.startMkdir();
      return;
    case 'F8':
      e.preventDefault();
      a.startDelete();
      return;
    case 'Delete':
      e.preventDefault();
      // Shift+Delete opens the dialog with "move to recycle bin" unchecked.
      a.startDelete(!e.shiftKey);
      return;
    default:
      break;
  }

  // Quick search: a printable character focuses the filter input.
  if (!hasMod && e.key.length === 1 && e.key.charCodeAt(0) >= 32) {
    const ref = o.side === 'left' ? o.leftFilterRef : o.rightFilterRef;
    ref.current?.focus();
    a.setFilter(o.side, e.key);
    e.preventDefault();
  }
}
