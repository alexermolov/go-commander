// PanelColumn renders one side of the dual-pane layout: the file Panel plus the
// docked TerminalPanel beneath it. It derives the virtual/archive path details,
// the table rows and the terminal working directory from the session store
// itself, so App only passes the raw state and side-aware handlers (each
// already takes a Side as its first argument).
//
// Row derivation lives here (rather than in App) so that cursor moves, filter
// keystrokes and selection changes re-render only this column; the handlers
// passed down to Panel are memoized so the memoized rows in FileTable stay
// stable across those renders.

import React, { memo, useCallback, useMemo } from 'react';
import type { Drive, Side, SortKey } from '../types';
import { useSessionStore } from '../store/sessionStore';
import { useUiStore } from '../store/uiStore';
import { activeTabOf, rowsForTab } from '../lib/panelState';
import {
  archiveFileOf,
  hostDirOf,
  innerPathOf,
  isRemotePath,
  isVirtualPath,
} from '../utils';
import Panel from './Panel';
import TerminalPanel from './TerminalPanel';
import type { Row } from './FileTable';

interface Props {
  side: Side;
  drives: Drive[];
  diffMap?: Record<string, string>;
  highlightNew: boolean;
  newItemHours: number;
  filterRef: React.RefObject<HTMLInputElement | null>;
  pathEditTick: number;
  terminalOpen: boolean;
  terminalTick: number;
  activateRow: (s: Side, row: Row) => void;
  toggleSelect: (s: Side, name: string) => void;
  openRowContextMenu: (s: Side, row: Row, e: React.MouseEvent) => void;
  handleRowDragStart: (s: Side, row: Row, e: React.DragEvent) => void;
  handleDropRow: (s: Side, row: Row | null, e: React.DragEvent) => void;
  closeTerminal: (s: Side) => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

function panelColumn({
  side,
  drives,
  diffMap,
  highlightNew,
  newItemHours,
  filterRef,
  pathEditTick,
  terminalOpen,
  terminalTick,
  activateRow,
  toggleSelect,
  openRowContextMenu,
  handleRowDragStart,
  handleDropRow,
  closeTerminal,
  onToast,
}: Props) {
  // The panel and its active flag live in the session store. Subscribing to the
  // whole panel object here (and not in App) confines cursor/selection/filter
  // updates to this column.
  const panel = useSessionStore((s) => s.panels[side]);
  const active = useSessionStore((s) => s.side === side);
  const { load, setSide, setCursor, sortBy, setFilter, toggleHidden, newTab, closeTab, selectTab } =
    useSessionStore.getState();
  const t = activeTabOf(panel)!;
  const virtual = isVirtualPath(t.path);
  const archivePath = virtual ? (archiveFileOf(t.path) ?? '') : t.path;

  // Rows depend on entries/filter/sort/path, not on the cursor, so arrow-key
  // navigation never re-sorts the listing.
  const rows = useMemo(
    () => rowsForTab(t),
    [t.entries, t.filter, t.sort, t.path],
  );

  // The terminal starts in the panel's real directory (network locations and
  // virtual paths fall back accordingly).
  const terminalCwd = useMemo(() => {
    const host = hostDirOf(t.path);
    if (host) {
      return host;
    }
    return isRemotePath(t.path) ? '' : t.path;
  }, [t.path]);

  // Handlers are memoized (and only depend on stable props/store actions) so
  // FileTable/FileRow keep their identity as the cursor moves.
  const onFocus = useCallback(() => setSide(side), [setSide, side]);
  const tabId = t.id;
  const onNavigate = useCallback((path: string) => void load(side, tabId, path), [load, side, tabId]);
  const onCursor = useCallback((index: number) => setCursor(side, index), [setCursor, side]);
  const onActivateRow = useCallback((row: Row) => activateRow(side, row), [activateRow, side]);
  const onToggleSelect = useCallback((name: string) => toggleSelect(side, name), [side, toggleSelect]);
  const onContextMenuRow = useCallback(
    (row: Row, e: React.MouseEvent) => openRowContextMenu(side, row, e),
    [openRowContextMenu, side],
  );
  const onSort = useCallback((key: SortKey) => sortBy(side, key), [side, sortBy]);
  const onFilter = useCallback((value: string) => setFilter(side, value), [setFilter, side]);
  const onToggleHidden = useCallback(() => toggleHidden(side), [side, toggleHidden]);
  const onRowDragStart = useCallback(
    (row: Row, e: React.DragEvent) => handleRowDragStart(side, row, e),
    [handleRowDragStart, side],
  );
  const onDropRow = useCallback(
    (row: Row | null, e: React.DragEvent) => handleDropRow(side, row, e),
    [handleDropRow, side],
  );
  const onNewTab = useCallback(() => newTab(side), [newTab, side]);
  const onCloseTab = useCallback(() => closeTab(side), [closeTab, side]);
  const onSelectTab = useCallback((index: number) => selectTab(side, index), [selectTab, side]);
  const onCloseTerminal = useCallback(() => closeTerminal(side), [closeTerminal, side]);

  return (
    <div className="panel-col">
      <Panel
        side={side}
        panel={panel}
        active={active}
        drives={drives}
        rows={rows}
        virtual={virtual}
        realPath={archivePath}
        innerPath={virtual ? innerPathOf(t.path) : ''}
        onFocus={onFocus}
        onNavigate={onNavigate}
        onCursor={onCursor}
        onActivateRow={onActivateRow}
        onToggleSelect={onToggleSelect}
        onContextMenuRow={onContextMenuRow}
        onSort={onSort}
        onFilter={onFilter}
        onToggleHidden={onToggleHidden}
        onRowDragStart={onRowDragStart}
        onDropRow={onDropRow}
        onNewTab={onNewTab}
        onCloseTab={onCloseTab}
        onSelectTab={onSelectTab}
        diffMap={diffMap}
        highlightNew={highlightNew}
        newItemHours={newItemHours}
        filterRef={filterRef}
        pathEditTick={pathEditTick}
      />
      <TerminalPanel
        open={terminalOpen}
        cwd={terminalCwd}
        restartTick={terminalTick}
        onClose={onCloseTerminal}
        onToast={onToast}
      />
    </div>
  );
}

export default memo(panelColumn);
