import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Eye, EyeOff, FolderOpen, HardDrive, Loader2, Plus, X } from 'lucide-react';
import type { Drive, PanelState, Side, SortKey } from '../types';
import { useI18n } from '../i18n';
import { baseName, formatCount, formatSize } from '../utils';
import FileTable, { type Row } from './FileTable';

// prettifyPath renders an MTP path with its device name instead of the opaque
// hex-encoded authority, so "mtp://5c5c.../Internal storage" reads as
// "HONOR Magic V5/Internal storage". Other paths are returned unchanged.
function prettifyPath(path: string, drives: Drive[]): string {
  if (!path.startsWith('mtp://')) {
    return path;
  }
  const drive = drives.find((d) => d.kind === 'mtp' && path.startsWith(d.path));
  if (!drive) {
    return path;
  }
  const rest = path.slice(drive.path.length).replace(/^\/+/, '');
  const label = drive.label || 'MTP';
  return rest ? `${label}/${rest}` : label;
}

interface Props {
  side: Side;
  panel: PanelState;
  active: boolean;
  drives: Drive[];
  rows: Row[];
  virtual: boolean;
  realPath: string;
  innerPath: string;
  diffMap?: Record<string, string>;
  highlightNew?: boolean;
  newItemHours?: number;
  onFocus: () => void;
  onNavigate: (path: string) => void;
  onCursor: (index: number) => void;
  onActivateRow: (row: Row) => void;
  onToggleSelect: (name: string) => void;
  onContextMenuRow: (row: Row, e: React.MouseEvent) => void;
  onSort: (key: SortKey) => void;
  onFilter: (value: string) => void;
  onToggleHidden: () => void;
  onRowDragStart: (row: Row, e: React.DragEvent) => void;
  onDropRow: (row: Row | null, e: React.DragEvent) => void;
  onNewTab: () => void;
  onCloseTab: () => void;
  onSelectTab: (index: number) => void;
  filterRef: React.RefObject<HTMLInputElement | null>;
  pathEditTick: number;
}

export default function Panel({
  side,
  panel,
  active,
  drives,
  rows,
  virtual,
  realPath,
  innerPath,
  diffMap,
  highlightNew,
  newItemHours,
  onFocus,
  onNavigate,
  onCursor,
  onActivateRow,
  onToggleSelect,
  onContextMenuRow,
  onSort,
  onFilter,
  onToggleHidden,
  onRowDragStart,
  onDropRow,
  onNewTab,
  onCloseTab,
  onSelectTab,
  filterRef,
  pathEditTick,
}: Props) {
  const { t, tn } = useI18n();
  const tab = panel.tabs[panel.active];
  const bodyRef = useRef<HTMLDivElement>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const lastPathTick = useRef(0);
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState('');

  useEffect(() => {
    if (active) {
      bodyRef.current?.focus();
    }
  }, [active]);

  const beginPathEdit = useCallback(() => {
    setPathDraft(tab.path);
    setEditingPath(true);
  }, [tab.path]);

  // Ctrl+Shift+L (or the palette command) asks the active panel to edit its path.
  useEffect(() => {
    if (pathEditTick > lastPathTick.current) {
      lastPathTick.current = pathEditTick;
      if (active) {
        beginPathEdit();
      }
    }
  }, [pathEditTick, active, beginPathEdit]);

  useEffect(() => {
    if (editingPath) {
      pathInputRef.current?.focus();
      pathInputRef.current?.select();
    }
  }, [editingPath]);

  const commitPath = () => {
    const next = pathDraft.trim().replace(/^["']+|["']+$/g, '');
    setEditingPath(false);
    bodyRef.current?.focus();
    if (next && next !== tab.path) {
      onNavigate(next);
    }
  };

  // Keep the selection Set stable across cursor-only re-renders so the
  // memoized rows in FileTable receive the same `selected` reference.
  const selectedSet = useMemo(() => new Set(tab.selected), [tab.selected]);
  // The footer counts and the selection size scan every entry. Fold them into a
  // single pass memoized on the listing (not the cursor), so arrow-key
  // navigation does not re-walk a large directory on each keystroke.
  const { files, dirs, selSize } = useMemo(() => {
    let fileCount = 0;
    let dirCount = 0;
    let size = 0;
    for (const e of tab.entries) {
      if (e.isDir) {
        dirCount++;
      } else {
        fileCount++;
        if (selectedSet.has(e.name)) {
          size += e.size;
        }
      }
    }
    return { files: fileCount, dirs: dirCount, selSize: size };
  }, [tab.entries, selectedSet]);

  return (
    <section
      className={`panel ${active ? 'active' : ''}`}
      onMouseDown={() => onFocus()}
      data-side={side}
    >
      <div className="panel-tabs">
        {panel.tabs.map((tabItem, index) => (
          <button
            key={tabItem.id}
            className={`tab ${index === panel.active ? 'tab-active' : ''}`}
            onClick={() => onSelectTab(index)}
            title={tabItem.path}
          >
            <FolderOpen size={12} className="tab-icon" />
            <span className="tab-label">{baseName(tabItem.path) || tabItem.path}</span>
            {panel.tabs.length > 1 ? (
              <span
                className="tab-close"
                onMouseDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  if (index === panel.active) {
                    onCloseTab();
                  } else {
                    onSelectTab(index);
                    setTimeout(onCloseTab, 0);
                  }
                }}
                role="button"
                aria-label={t('panel.closeTab')}
              >
                <X size={11} />
              </span>
            ) : null}
          </button>
        ))}
        <button className="tab-add" onClick={onNewTab} title={t('panel.newTab')}>
          <Plus size={13} />
        </button>
      </div>

      <div className="panel-toolbar">
        <div className="drives">
          {drives.map((d) => (
            <button
              key={d.path}
              className={`drive-btn ${tab.path.startsWith(d.path) ? 'drive-current' : ''}`}
              title={`${d.path} ${d.label ? `(${d.label})` : ''} — ${t('panel.driveFree', { size: formatSize(d.free) })}`}
              onClick={() => onNavigate(d.path)}
            >
              {d.label ? d.label.slice(0, 2) : d.path.slice(0, 2)}
            </button>
          ))}
        </div>
        <div
          className="pathbar"
          title={editingPath ? undefined : `${tab.path}\n${t('panel.editPath')}`}
          onMouseDown={(e) => {
            if (!editingPath) {
              e.preventDefault();
              beginPathEdit();
            }
          }}
        >
          {editingPath ? (
            <input
              ref={pathInputRef}
              className="path-input"
              value={pathDraft}
              placeholder={t('panel.pathPlaceholder')}
              spellCheck={false}
              autoComplete="off"
              data-path-input="true"
              onChange={(e) => setPathDraft(e.target.value)}
              onBlur={() => setEditingPath(false)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitPath();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditingPath(false);
                  bodyRef.current?.focus();
                }
              }}
            />
          ) : virtual ? (
            <>
              <HardDrive size={12} className="path-icon" />
              <span className="path-chip" title={t('panel.archive')}>
                {baseName(realPath)}
              </span>
              <ChevronRight size={12} className="path-sep" />
              <span className="path-inner">{innerPath === '.' ? '' : innerPath}</span>
            </>
          ) : (
            <span className="path-real">{prettifyPath(tab.path, drives)}</span>
          )}
        </div>
        <button
          className={`icon-btn hidden-toggle${tab.showHidden ? ' active' : ''}`}
          onClick={onToggleHidden}
          title={tab.showHidden ? t('panel.hideHidden') : t('panel.showHidden')}
          aria-pressed={tab.showHidden}
        >
          {tab.showHidden ? <Eye size={13} /> : <EyeOff size={13} />}
        </button>
      </div>

      <div className="panel-body" ref={bodyRef} tabIndex={-1}>
        <FileTable
          rows={rows}
          dir={tab.path}
          cursor={tab.cursor}
          selected={selectedSet}
          sort={tab.sort}
          loading={tab.loading}
          error={tab.error}
          onCursor={onCursor}
          onActivate={onActivateRow}
          onToggleSelect={onToggleSelect}
          onSort={onSort}
          onContextMenu={onContextMenuRow}
          onRowDragStart={onRowDragStart}
          onDropRow={onDropRow}
          diffMap={diffMap}
          highlightNew={highlightNew}
          newItemHours={newItemHours}
        />
      </div>

      <div className="panel-footer">
        <input
          ref={filterRef}
          className="quick-filter"
          placeholder={t('panel.filterPlaceholder')}
          value={tab.filter}
          onChange={(e) => onFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              onFilter('');
              e.currentTarget.blur();
              e.stopPropagation();
            } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
              e.currentTarget.blur();
              e.preventDefault();
            }
          }}
        />
        <span className="counts">
          {t('panel.counts', {
            folders: tn('panel.folders', dirs),
            files: tn('panel.files', files),
          })}
        </span>
        {tab.selected.length > 0 ? (
          <span className="selected-info">
            {t('panel.selected', {
              count: formatCount(tab.selected.length),
              size: formatSize(selSize),
            })}
          </span>
        ) : null}
        {tab.computing ? (
          <span className="size-info">
            <Loader2 size={11} className="spin" /> {t('panel.computing')}
          </span>
        ) : tab.sizeInfo ? (
          <span className="size-info">
            {t('panel.sizeInfo', {
              size: formatSize(tab.sizeInfo.size),
              folders: tn('panel.folders', tab.sizeInfo.folders),
              files: tn('panel.files', tab.sizeInfo.files),
            })}
          </span>
        ) : null}
        {tab.loading ? <span className="loading-dot">…</span> : null}
      </div>
    </section>
  );
}
