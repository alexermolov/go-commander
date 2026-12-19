import React, { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileJson,
  FileText,
  FileVideo,
  Folder,
  FolderUp,
  Link as LinkIcon,
} from 'lucide-react';
import type { Entry, Sort, SortKey } from '../types';
import { useI18n } from '../i18n';
import { formatDate, formatSize, joinPath } from '../utils';

export interface Row {
  entry: Entry | null;
  parent: boolean;
}

// Internal drag payload type. Distinct from the browser "Files" type so the
// Wails OS-drop handler ignores internal drags and vice versa.
export const COMMANDER_MIME = 'application/x-commander-paths';

// Windows exposes R/H/S/A attributes in the Attr column. Elsewhere the column
// falls back to the leading mode string, matching the previous behaviour.
const IS_WINDOWS = /Windows/i.test(navigator.userAgent);

// Row geometry. `.file-row` is `height: 23px` with a global `box-sizing:
// border-box`, and `.file-body` has `padding: 2px 0`, so a row's content top is
// BODY_PAD + index * ROW_HEIGHT. These drive the windowing math below.
const ROW_HEIGHT = 23;
const BODY_PAD = 2;
const OVERSCAN = 8;

const isCommanderDrag = (e: React.DragEvent) =>
  e.dataTransfer.types.includes(COMMANDER_MIME);

const dropEffect = (e: React.DragEvent): 'copy' | 'move' =>
  e.ctrlKey ? 'copy' : 'move';

interface Props {
  rows: Row[];
  dir: string;
  cursor: number;
  selected: Set<string>;
  sort: Sort;
  loading: boolean;
  error: string;
  onCursor: (index: number) => void;
  onActivate: (row: Row) => void;
  onToggleSelect: (name: string) => void;
  onSort: (key: SortKey) => void;
  onContextMenu?: (row: Row, e: React.MouseEvent) => void;
  onRowDragStart?: (row: Row, e: React.DragEvent) => void;
  onDropRow?: (row: Row | null, e: React.DragEvent) => void;
  diffMap?: Record<string, string>;
  highlightNew?: boolean;
  newItemHours?: number;
}

const CODE_EXTS = new Set([
  'go', 'js', 'jsx', 'ts', 'tsx', 'py', 'rs', 'c', 'h', 'cpp', 'hpp', 'cs', 'java', 'kt',
  'rb', 'php', 'sh', 'ps1', 'bat', 'cmd', 'html', 'htm', 'css', 'scss', 'less', 'sql', 'yaml', 'yml',
  'toml', 'ini', 'conf', 'xml', 'vue', 'svelte', 'lua', 'dart', 'swift', 'gradle', 'mod', 'sum',
]);
const TEXT_EXTS = new Set(['txt', 'md', 'log', 'csv', 'rst', 'nfo', 'license', 'readme']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'ico', 'svg', 'tif', 'tiff']);
const VIDEO_EXTS = new Set(['mp4', 'mkv', 'avi', 'mov', 'wmv', 'webm', 'flv', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'wma', 'opus']);
const JSON_EXTS = new Set(['json', 'jsonc']);

function FileGlyph({ entry }: { entry: Entry }) {
  if (entry.isDir) {
    return <Folder size={15} className="icon icon-dir" />;
  }
  const ext = entry.ext;
  if (entry.isSymlink) {
    return <LinkIcon size={15} className="icon icon-link" />;
  }
  if (entry.isArchive) {
    return <FileArchive size={15} className="icon icon-archive" />;
  }
  if (JSON_EXTS.has(ext)) {
    return <FileJson size={15} className="icon icon-json" />;
  }
  if (IMAGE_EXTS.has(ext)) {
    return <FileImage size={15} className="icon icon-image" />;
  }
  if (VIDEO_EXTS.has(ext)) {
    return <FileVideo size={15} className="icon icon-video" />;
  }
  if (AUDIO_EXTS.has(ext)) {
    return <FileAudio size={15} className="icon icon-audio" />;
  }
  if (CODE_EXTS.has(ext)) {
    return <FileCode size={15} className="icon icon-code" />;
  }
  if (TEXT_EXTS.has(ext) || entry.name.toLowerCase().startsWith('readme')) {
    return <FileText size={15} className="icon icon-text" />;
  }
  return <FileIcon size={15} className="icon icon-file" />;
}

function SortMarker({ active, dir }: { active: boolean; dir: 1 | -1 }) {
  if (!active) {
    return <span className="sort-marker dim">↕</span>;
  }
  return <span className="sort-marker">{dir === 1 ? '↑' : '↓'}</span>;
}

type ColKey = SortKey | 'attrs';

interface ColumnDef {
  key: ColKey;
  cls: string;
  labelKey: 'file.colName' | 'file.colExt' | 'file.colSize' | 'file.colDate' | 'file.colAttrs';
  defaultWidth: number;
  minWidth: number;
  sortKey?: SortKey;
}

const COLUMNS: ColumnDef[] = [
  { key: 'name', cls: 'col-name', labelKey: 'file.colName', defaultWidth: 260, minWidth: 80, sortKey: 'name' },
  { key: 'ext', cls: 'col-ext', labelKey: 'file.colExt', defaultWidth: 64, minWidth: 40, sortKey: 'ext' },
  { key: 'size', cls: 'col-size', labelKey: 'file.colSize', defaultWidth: 92, minWidth: 56, sortKey: 'size' },
  { key: 'date', cls: 'col-date', labelKey: 'file.colDate', defaultWidth: 132, minWidth: 90, sortKey: 'date' },
  { key: 'attrs', cls: 'col-attr', labelKey: 'file.colAttrs', defaultWidth: 100, minWidth: 56 },
];

const DEFAULT_WIDTHS: Record<ColKey, number> = {
  name: 260,
  ext: 64,
  size: 92,
  date: 132,
  attrs: 100,
};

const WIDTHS_STORAGE_KEY = 'commander.columnWidths';

function loadWidths(): { widths: Record<ColKey, number>; stored: boolean } {
  try {
    const raw = localStorage.getItem(WIDTHS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<ColKey, number>>;
      const next = { ...DEFAULT_WIDTHS };
      (Object.keys(DEFAULT_WIDTHS) as ColKey[]).forEach((key) => {
        const value = parsed[key];
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          next[key] = value;
        }
      });
      return { widths: next, stored: true };
    }
  } catch {
    // Ignore corrupted storage and fall back to defaults.
  }
  return { widths: { ...DEFAULT_WIDTHS }, stored: false };
}

// --------------------------------------------------------------- row (memo)

interface FileRowProps {
  row: Row;
  index: number;
  dir: string;
  widths: Record<ColKey, number>;
  isCursor: boolean;
  isSelected: boolean;
  isDropTarget: boolean;
  diffStatus?: string;
  isNew: boolean;
  t: ReturnType<typeof useI18n>['t'];
  onCursor: (index: number) => void;
  onActivate: (row: Row) => void;
  onToggleSelect: (name: string) => void;
  onContextMenu?: (row: Row, e: React.MouseEvent) => void;
  onRowDragStart?: (row: Row, e: React.DragEvent) => void;
  onDropRow?: (row: Row | null, e: React.DragEvent) => void;
  setDropIndex: React.Dispatch<React.SetStateAction<number | null>>;
  setBodyDrop: React.Dispatch<React.SetStateAction<boolean>>;
  resetDrop: () => void;
}

// FileRow is memoized so that, as the cursor moves or the list scrolls, only the
// rows whose props actually changed re-render instead of every visible row.
const FileRow = memo(function FileRow({
  row,
  index,
  dir,
  widths,
  isCursor,
  isSelected,
  isDropTarget,
  diffStatus,
  isNew,
  t,
  onCursor,
  onActivate,
  onToggleSelect,
  onContextMenu,
  onRowDragStart,
  onDropRow,
  setDropIndex,
  setBodyDrop,
  resetDrop,
}: FileRowProps) {
  const entry = row.entry;
  const classes = ['file-row'];
  if (isCursor) classes.push('cursor');
  if (isSelected) classes.push('selected');
  if (isDropTarget) classes.push('drop-target');
  if (diffStatus) classes.push(`diff-${diffStatus}`);
  if (isNew) classes.push('new-item');

  return (
    <div
      data-row-index={index}
      data-entry-path={row.parent ? undefined : joinPath(dir, entry!.name)}
      data-entry-dir={row.parent ? undefined : entry!.isDir ? '1' : '0'}
      className={classes.join(' ')}
      draggable={!row.parent && Boolean(entry)}
      onDragStart={(e) => {
        if (entry) {
          onRowDragStart?.(row, e);
        }
      }}
      onDragOver={(e) => {
        if (!isCommanderDrag(e)) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = dropEffect(e);
        setDropIndex(index);
        setBodyDrop(false);
      }}
      onDragLeave={() => {
        setDropIndex((prev) => (prev === index ? null : prev));
      }}
      onDrop={(e) => {
        if (!isCommanderDrag(e)) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        resetDrop();
        onDropRow?.(row, e);
      }}
      onMouseDown={(e) => {
        onCursor(index);
        if (e.ctrlKey && entry) {
          onToggleSelect(entry.name);
        }
      }}
      onContextMenu={(e) => {
        if (!entry) {
          return;
        }
        e.preventDefault();
        onCursor(index);
        onContextMenu?.(row, e);
      }}
      onDoubleClick={() => onActivate(row)}
    >
      <span className="col col-name" style={{ width: widths.name }}>
        {row.parent ? <FolderUp size={15} className="icon icon-up" /> : <FileGlyph entry={entry!} />}
        <span className="name-text">{row.parent ? '..' : entry!.name}</span>
      </span>
      <span className="col col-ext" style={{ width: widths.ext }}>
        {row.parent || entry!.isDir ? '' : entry!.ext}
      </span>
      <span className="col col-size" style={{ width: widths.size }}>
        {row.parent ? '' : entry!.isDir ? t('file.dirPlaceholder') : formatSize(entry!.size)}
      </span>
      <span className="col col-date" style={{ width: widths.date }}>
        {row.parent ? '' : formatDate(entry!.modTime)}
      </span>
      <span
        className="col col-attr"
        style={{ width: widths.attrs }}
        title={
          !row.parent && entry!.real && IS_WINDOWS && entry!.attrs
            ? t('file.attrLegend')
            : undefined
        }
      >
        {row.parent
          ? ''
          : entry!.real
            ? entry!.attrs || (IS_WINDOWS ? '' : entry!.mode.slice(0, 10))
            : entry!.mode.slice(0, 10)}
      </span>
    </div>
  );
});

// --------------------------------------------------------------- table

function FileTable({
  rows,
  dir,
  cursor,
  selected,
  sort,
  loading,
  error,
  onCursor,
  onActivate,
  onToggleSelect,
  onSort,
  onContextMenu,
  onRowDragStart,
  onDropRow,
  diffMap,
  highlightNew,
  newItemHours,
}: Props) {
  const { t } = useI18n();
  const bodyRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const storedRef = useRef(false);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [bodyDrop, setBodyDrop] = useState(false);
  const [widths, setWidths] = useState<Record<ColKey, number>>(() => {
    const { widths: initial, stored } = loadWidths();
    storedRef.current = stored;
    return initial;
  });

  // Windowing: render only the rows intersecting the viewport (plus overscan).
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const rafRef = useRef(0);

  // On first run, stretch the name column so the table fills the panel.
  useEffect(() => {
    if (storedRef.current) {
      return;
    }
    const el = tableRef.current;
    if (!el) {
      return;
    }
    const available = el.clientWidth - 16;
    const rest = COLUMNS.filter((c) => c.key !== 'name').reduce((acc, c) => acc + widths[c.key], 0);
    if (available > 0) {
      setWidths((prev) => ({ ...prev, name: Math.max(160, available - rest) }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(WIDTHS_STORAGE_KEY, JSON.stringify(widths));
    } catch {
      // Storage may be unavailable; resizing still works for the session.
    }
  }, [widths]);

  const startResize = (e: React.MouseEvent, key: ColKey) => {
    e.preventDefault();
    e.stopPropagation();
    const def = COLUMNS.find((c) => c.key === key);
    const minWidth = def?.minWidth ?? 40;
    const startX = e.clientX;
    const startWidth = widths[key];

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(minWidth, Math.round(startWidth + ev.clientX - startX));
      setWidths((prev) => (prev[key] === next ? prev : { ...prev, [key]: next }));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('col-resizing');
    };

    document.body.classList.add('col-resizing');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Track the scroll container's size so the window length matches the viewport.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    const update = () => setViewportHeight(body.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(body);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const body = bodyRef.current;
    if (!body || rafRef.current) {
      return;
    }
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      setScrollTop(body.scrollTop);
    });
  };

  useEffect(
    () => () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
      }
    },
    [],
  );

  // Keep the cursor row in view. Replaces the former scrollIntoView lookup: the
  // cursor row may not be rendered yet when the window has not caught up.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    const rowTop = BODY_PAD + cursor * ROW_HEIGHT;
    const rowBottom = rowTop + ROW_HEIGHT;
    const viewTop = body.scrollTop;
    const viewBottom = viewTop + body.clientHeight;
    let next: number | null = null;
    if (rowTop < viewTop) {
      next = Math.max(0, rowTop - BODY_PAD);
    } else if (rowBottom > viewBottom) {
      next = rowBottom - body.clientHeight;
    }
    if (next !== null) {
      body.scrollTop = next;
      // Mirror the change into state immediately so the window renders the
      // cursor row without waiting for the async scroll event to catch up.
      setScrollTop(next);
    }
  }, [cursor, rows.length]);

  const total = rows.length;
  // Clamp the scroll offset to the current content height so a stale offset
  // (e.g. after switching from a scrolled large folder to a small one) never
  // yields an empty window before the cursor effect resets the scroll.
  const contentHeight = total * ROW_HEIGHT + BODY_PAD * 2;
  const maxScroll = Math.max(0, contentHeight - (viewportHeight || 0));
  const effScroll = Math.min(scrollTop, maxScroll);
  const first = Math.max(0, Math.floor((effScroll - BODY_PAD) / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(
    total,
    Math.ceil((effScroll + (viewportHeight || 0)) / ROW_HEIGHT) + OVERSCAN + 1,
  );
  const topSpacer = first * ROW_HEIGHT;
  const bottomSpacer = Math.max(0, (total - last) * ROW_HEIGHT);

  // Single timestamp for the "new item" check instead of one per row.
  const now = Date.now();
  const newCutoff =
    highlightNew && (newItemHours || 0) > 0 ? now - (newItemHours || 0) * 3600 * 1000 : 0;

  const resetDrop = useCallback(() => {
    setDropIndex(null);
    setBodyDrop(false);
  }, []);

  return (
    <div className="file-table" ref={tableRef}>
      <div className="file-head">
        {COLUMNS.map((col) => {
          const active = col.sortKey != null && sort.key === col.sortKey;
          return (
            <span
              key={col.key}
              className={`col ${col.cls}${active ? ' sorted' : ''}`}
              style={{ width: widths[col.key] }}
              onClick={
                col.sortKey
                  ? (e) => {
                      e.stopPropagation();
                      onSort(col.sortKey!);
                    }
                  : undefined
              }
            >
              {t(col.labelKey)}
              {col.sortKey ? <> <SortMarker active={active} dir={sort.dir} /></> : null}
              <span
                className="col-resizer"
                onMouseDown={(e) => startResize(e, col.key)}
                onClick={(e) => e.stopPropagation()}
                role="separator"
                aria-orientation="vertical"
              />
            </span>
          );
        })}
      </div>
      <div
        className={`file-body${bodyDrop ? ' drop-target' : ''}`}
        ref={bodyRef}
        onScroll={onScroll}
        onDragOver={(e) => {
          if (!isCommanderDrag(e)) {
            return;
          }
          e.preventDefault();
          e.dataTransfer.dropEffect = dropEffect(e);
          setBodyDrop(true);
          setDropIndex(null);
        }}
        onDragLeave={(e) => {
          if (e.target === e.currentTarget) {
            setBodyDrop(false);
          }
        }}
        onDrop={(e) => {
          if (!isCommanderDrag(e)) {
            return;
          }
          e.preventDefault();
          resetDrop();
          onDropRow?.(null, e);
        }}
      >
        {error ? <div className="file-error">{error}</div> : null}
        {!error && rows.length === 0 && !loading ? <div className="file-empty">{t('file.empty')}</div> : null}
        {topSpacer > 0 ? <div style={{ height: topSpacer }} aria-hidden /> : null}
        {rows.slice(first, last).map((row, offset) => {
          const index = first + offset;
          const isNew = Boolean(
            newCutoff && row.entry && row.entry.modTime >= newCutoff,
          );
          return (
            <FileRow
              key={row.parent ? '..' : row.entry!.name}
              row={row}
              index={index}
              dir={dir}
              widths={widths}
              isCursor={index === cursor}
              isSelected={row.entry ? selected.has(row.entry.name) : false}
              isDropTarget={dropIndex === index}
              diffStatus={row.entry && diffMap ? diffMap[row.entry.name] : undefined}
              isNew={isNew}
              t={t}
              onCursor={onCursor}
              onActivate={onActivate}
              onToggleSelect={onToggleSelect}
              onContextMenu={onContextMenu}
              onRowDragStart={onRowDragStart}
              onDropRow={onDropRow}
              setDropIndex={setDropIndex}
              setBodyDrop={setBodyDrop}
              resetDrop={resetDrop}
            />
          );
        })}
        {bottomSpacer > 0 ? <div style={{ height: bottomSpacer }} aria-hidden /> : null}
      </div>
    </div>
  );
}

// FileTable is memoized so a re-render triggered by something other than the
// rows (e.g. a cursor move) only re-renders the changed window, and the
// memoized FileRows inside skip rows whose props are unchanged.
export default memo(FileTable);
