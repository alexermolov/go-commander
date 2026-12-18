// PanelColumn renders one side of the dual-pane layout: the file Panel plus the
// docked TerminalPanel beneath it. It derives the virtual/archive path details
// from the panel itself, so App only passes the raw state and side-aware
// handlers (each already takes a Side as its first argument).

import React from 'react';
import type { Drive, Side } from '../types';
import { useSessionStore } from '../store/sessionStore';
import { activeTabOf } from '../lib/panelState';
import { archiveFileOf, innerPathOf, isVirtualPath } from '../utils';
import Panel from './Panel';
import TerminalPanel from './TerminalPanel';
import type { Row } from './FileTable';

interface Props {
  side: Side;
  drives: Drive[];
  rows: Row[];
  diffMap?: Record<string, string>;
  highlightNew: boolean;
  newItemHours: number;
  filterRef: React.RefObject<HTMLInputElement | null>;
  pathEditTick: number;
  terminalOpen: boolean;
  terminalCwd: string;
  terminalTick: number;
  activateRow: (s: Side, row: Row) => void;
  toggleSelect: (s: Side, name: string) => void;
  openRowContextMenu: (s: Side, row: Row, e: React.MouseEvent) => void;
  handleRowDragStart: (s: Side, row: Row, e: React.DragEvent) => void;
  handleDropRow: (s: Side, row: Row | null, e: React.DragEvent) => void;
  closeTerminal: (s: Side) => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

export default function PanelColumn({
  side,
  drives,
  rows,
  diffMap,
  highlightNew,
  newItemHours,
  filterRef,
  pathEditTick,
  terminalOpen,
  terminalCwd,
  terminalTick,
  activateRow,
  toggleSelect,
  openRowContextMenu,
  handleRowDragStart,
  handleDropRow,
  closeTerminal,
  onToast,
}: Props) {
  // The panel, its active flag and all navigation actions live in the session
  // store, so App only passes the app-level handlers and presentation props.
  const panel = useSessionStore((s) => s.panels[side]);
  const active = useSessionStore((s) => s.side === side);
  const { load, setSide, setCursor, sortBy, setFilter, toggleHidden, newTab, closeTab, selectTab } =
    useSessionStore.getState();
  const t = activeTabOf(panel)!;
  const virtual = isVirtualPath(t.path);
  const archivePath = virtual ? (archiveFileOf(t.path) ?? '') : t.path;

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
        onFocus={() => setSide(side)}
        onNavigate={(path) => void load(side, t.id, path)}
        onCursor={(index) => setCursor(side, index)}
        onActivateRow={(row) => activateRow(side, row)}
        onToggleSelect={(name) => toggleSelect(side, name)}
        onContextMenuRow={(row, e) => openRowContextMenu(side, row, e)}
        onSort={(key) => sortBy(side, key)}
        onFilter={(value) => setFilter(side, value)}
        onToggleHidden={() => toggleHidden(side)}
        onRowDragStart={(row, e) => handleRowDragStart(side, row, e)}
        onDropRow={(row, e) => handleDropRow(side, row, e)}
        onNewTab={() => newTab(side)}
        onCloseTab={() => closeTab(side)}
        onSelectTab={(index) => selectTab(side, index)}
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
        onClose={() => closeTerminal(side)}
        onToast={onToast}
      />
    </div>
  );
}
