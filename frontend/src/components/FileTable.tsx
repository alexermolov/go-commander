import React, { useEffect, useRef } from 'react';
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
import { formatDate, formatSize } from '../utils';

export interface Row {
  entry: Entry | null;
  parent: boolean;
}

interface Props {
  rows: Row[];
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

export default function FileTable({
  rows,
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
}: Props) {
  const { t } = useI18n();
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    const el = body.querySelector<HTMLElement>(`[data-row-index="${cursor}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [cursor, rows.length]);

  const head = (key: SortKey, label: string, cls: string) => {
    const active = sort.key === key;
    return (
      <span
        className={`col ${cls}${active ? ' sorted' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          onSort(key);
        }}
      >
        {label} <SortMarker active={active} dir={sort.dir} />
      </span>
    );
  };

  return (
    <div className="file-table">
      <div className="file-head">
        {head('name', t('file.colName'), 'col-name')}
        {head('ext', t('file.colExt'), 'col-ext')}
        {head('size', t('file.colSize'), 'col-size')}
        {head('date', t('file.colDate'), 'col-date')}
        <span className="col col-attr">{t('file.colAttrs')}</span>
      </div>
      <div className="file-body" ref={bodyRef}>
        {error ? <div className="file-error">{error}</div> : null}
        {!error && rows.length === 0 && !loading ? <div className="file-empty">{t('file.empty')}</div> : null}
        {rows.map((row, index) => {
          const entry = row.entry;
          const isCursor = index === cursor;
          const isSelected = entry ? selected.has(entry.name) : false;
          const classes = ['file-row'];
          if (isCursor) classes.push('cursor');
          if (isSelected) classes.push('selected');
          return (
            <div
              key={row.parent ? '..' : entry!.name}
              data-row-index={index}
              className={classes.join(' ')}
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
              <span className="col col-name">
                {row.parent ? <FolderUp size={15} className="icon icon-up" /> : <FileGlyph entry={entry!} />}
                <span className="name-text">{row.parent ? '..' : entry!.name}</span>
              </span>
              <span className="col col-ext">
                {row.parent || entry!.isDir ? '' : entry!.ext}
              </span>
              <span className="col col-size">
                {row.parent ? '' : entry!.isDir ? t('file.dirPlaceholder') : formatSize(entry!.size)}
              </span>
              <span className="col col-date">{row.parent ? '' : formatDate(entry!.modTime)}</span>
              <span className="col col-attr">{row.parent ? '' : entry!.mode.slice(0, 10)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
