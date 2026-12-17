import React, { useEffect, useRef, useState } from 'react';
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

export default function FileTable({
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

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    const el = body.querySelector<HTMLElement>(`[data-row-index="${cursor}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [cursor, rows.length]);

  const isCommanderDrag = (e: React.DragEvent) =>
    e.dataTransfer.types.includes(COMMANDER_MIME);

  const dropEffect = (e: React.DragEvent): 'copy' | 'move' => (e.ctrlKey ? 'copy' : 'move');

  const resetDrop = () => {
    setDropIndex(null);
    setBodyDrop(false);
  };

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
        {rows.map((row, index) => {
          const entry = row.entry;
          const isCursor = index === cursor;
          const isSelected = entry ? selected.has(entry.name) : false;
          const classes = ['file-row'];
          if (isCursor) classes.push('cursor');
          if (isSelected) classes.push('selected');
          if (dropIndex === index) classes.push('drop-target');
          const diffStatus = entry && diffMap ? diffMap[entry.name] : undefined;
          if (diffStatus) classes.push(`diff-${diffStatus}`);
          const isNew = entry && highlightNew && (newItemHours || 0) > 0
            ? entry.modTime >= Date.now() - (newItemHours || 0) * 3600 * 1000
            : false;
          if (isNew) classes.push('new-item');
          return (
            <div
              key={row.parent ? '..' : entry!.name}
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
        })}
      </div>
    </div>
  );
}
