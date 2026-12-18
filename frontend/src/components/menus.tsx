import React, { useEffect, useRef, useState } from 'react';
import { Bookmark, Globe, HardDrive, Plus, Smartphone, Trash2, X } from 'lucide-react';
import type { Bookmark as BookmarkType, Drive } from '../types';
import { useI18n } from '../i18n';
import { formatSize, uid } from '../utils';

// ------------------------------------------------------------- Bookmarks (Ctrl+D)

interface BookmarksProps {
  bookmarks: BookmarkType[];
  currentPath: string;
  onGo: (path: string) => void;
  onAdd: (bookmark: BookmarkType) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
}

export function BookmarksMenu({ bookmarks, currentPath, onGo, onAdd, onRemove, onClose }: BookmarksProps) {
  const { t } = useI18n();
  const boxRef = useRef<HTMLDivElement>(null);
  // The list holds every bookmark plus one trailing "add current folder" row,
  // so the whole menu is reachable with the arrow keys.
  const rowCount = bookmarks.length + 1;
  const addIndex = bookmarks.length;
  const [active, setActive] = useState(() => {
    const idx = bookmarks.findIndex((b) => b.path === currentPath);
    return idx >= 0 ? idx : 0;
  });

  // Keep the highlighted row within bounds as the list changes.
  useEffect(() => {
    setActive((i) => Math.min(Math.max(i, 0), rowCount - 1));
  }, [rowCount]);

  // Scroll the highlighted row into view.
  useEffect(() => {
    const row = boxRef.current?.querySelectorAll<HTMLElement>('.popup-item')[active];
    row?.scrollIntoView({ block: 'nearest' });
  }, [active, rowCount]);

  const addCurrent = () => {
    const label = currentPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || currentPath;
    onAdd({ id: uid(), label, path: currentPath });
  };

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.stopPropagation();
        e.preventDefault();
        setActive((i) => {
          const last = rowCount - 1;
          switch (e.key) {
            case 'Home':
              return 0;
            case 'End':
              return last;
            case 'ArrowUp':
              return Math.max(i - 1, 0);
            default:
              return Math.min(i + 1, last);
          }
        });
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.stopPropagation();
        e.preventDefault();
        if (active >= addIndex) {
          addCurrent();
          setActive(addIndex); // stay on the newly created bookmark
        } else {
          const target = bookmarks[active];
          if (target) {
            onGo(target.path);
          }
        }
        return;
      }
      if (e.key === 'Delete') {
        const target = bookmarks[active];
        if (target) {
          e.stopPropagation();
          e.preventDefault();
          onRemove(target.id);
          setActive((i) => Math.max(Math.min(i, addIndex - 1), 0));
        }
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose, onGo, onRemove, bookmarks, active, addIndex, rowCount]);

  return (
    <div className="modal-backdrop">
      <div className="popup" ref={boxRef}>
        <header className="popup-header">
          <span>
            <Bookmark size={13} /> {t('menu.bookmarks')}
          </span>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <X size={14} />
          </button>
        </header>
        <div className="popup-list">
          {bookmarks.length === 0 ? <div className="popup-empty">{t('menu.noBookmarks')}</div> : null}
          {bookmarks.map((b, i) => (
            <div
              key={b.id}
              className={`popup-item${i === active ? ' popup-item-active' : ''}`}
              onClick={() => onGo(b.path)}
              onMouseEnter={() => setActive(i)}
              title={b.path}
            >
              <span className="popup-item-label">{b.label}</span>
              <span className="popup-item-path">{b.path}</span>
              <button
                className="icon-btn popup-remove"
                title={t('menu.removeBookmark')}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(b.id);
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
          <div
            className={`popup-item popup-item-add${active === addIndex ? ' popup-item-active' : ''}`}
            onClick={addCurrent}
            onMouseEnter={() => setActive(addIndex)}
            title={t('menu.addCurrentTitle', { path: currentPath })}
          >
            <span className="popup-item-label">
              <Plus size={12} /> {t('menu.addCurrent')}
            </span>
            <span className="popup-item-path">{currentPath}</span>
          </div>
        </div>
        <footer className="popup-footer">
          <span className="popup-hint">{t('menu.bookmarksHint')}</span>
        </footer>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- Drives (Alt+F1/F2)

interface DrivesProps {
  drives: Drive[];
  onPick: (path: string) => void;
  onAddNetwork: () => void;
  onClose: () => void;
}

export function DrivesMenu({ drives, onPick, onAddNetwork, onClose }: DrivesProps) {
  const { t } = useI18n();
  const boxRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const remoteCount = drives.filter((d) => d.kind === 'remote').length;
  // The list plus one trailing "add network location" row.
  const rowCount = drives.length + 1;
  const addIndex = drives.length;

  // Keep the highlighted row within bounds as the list changes.
  useEffect(() => {
    setActive((i) => Math.min(Math.max(i, 0), Math.max(rowCount - 1, 0)));
  }, [rowCount]);

  // Scroll the highlighted row into view.
  useEffect(() => {
    const row = boxRef.current?.querySelectorAll<HTMLElement>('.popup-item')[active];
    row?.scrollIntoView({ block: 'nearest' });
  }, [active, drives.length]);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        e.stopPropagation();
        e.preventDefault();
        if (drives.length === 0) {
          return;
        }
        setActive((i) => {
          const last = drives.length - 1;
          switch (e.key) {
            case 'Home':
              return 0;
            case 'End':
              return last;
            case 'ArrowUp':
              return Math.max(i - 1, 0);
            default:
              return Math.min(i + 1, last);
          }
        });
        return;
      }
      if (e.key === 'Enter') {
        e.stopPropagation();
        e.preventDefault();
        if (active >= addIndex) {
          onAddNetwork();
          return;
        }
        const target = drives[active];
        if (target) {
          onPick(target.path);
        }
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose, onPick, onAddNetwork, drives, active, addIndex]);

  return (
    <div className="modal-backdrop">
      <div className="popup" ref={boxRef}>
        <header className="popup-header">
          <span>
            <HardDrive size={13} /> {t('menu.drives')}
          </span>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <X size={14} />
          </button>
        </header>
        <div className="popup-list">
          {drives.map((d, i) => (
            <div
              key={d.path}
              className={`popup-item${i === active ? ' popup-item-active' : ''}`}
              onClick={() => onPick(d.path)}
              onMouseEnter={() => setActive(i)}
            >
              <span className="popup-item-label">
                {d.kind === 'remote' ? <Globe size={12} /> : null}{' '}
                {d.kind === 'mtp' ? <Smartphone size={12} /> : null}{' '}
                {d.kind === 'mtp' ? d.label || d.path : d.path}{' '}
                {d.kind !== 'mtp' && d.label ? `(${d.label})` : ''}
              </span>
              <span className="popup-item-path">
                {d.total > 0
                  ? t('menu.freeOf', { free: formatSize(d.free), total: formatSize(d.total) })
                  : d.kind === 'remote'
                    ? t('menu.networkLocation')
                    : d.kind === 'mtp'
                      ? t('menu.mtpDevice')
                      : d.kind}
              </span>
            </div>
          ))}
          {remoteCount === 0 ? (
            <div
              className={`popup-item popup-item-add${active === addIndex ? ' popup-item-active' : ''}`}
              onClick={onAddNetwork}
              onMouseEnter={() => setActive(addIndex)}
            >
              <span className="popup-item-label">
                <Globe size={12} /> {t('menu.addNetwork')}
              </span>
              <span className="popup-item-path">{t('menu.addNetworkHint')}</span>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Toasts

export interface ToastItem {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

export function Toasts({ items }: { items: ToastItem[] }) {
  return (
    <div className="toasts">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind === 'error' ? 'toast-error' : ''}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

// Small hook helper used by App for toast lifecycle.
export function useToastState(): [ToastItem[], (text: string, kind?: 'info' | 'error') => void] {
  const [items, setItems] = useState<ToastItem[]>([]);
  const counter = useRef(0);
  const push = (text: string, kind: 'info' | 'error' = 'info') => {
    const id = ++counter.current;
    setItems((prev) => [...prev, { id, text, kind }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, kind === 'error' ? 6000 : 3000);
  };
  return [items, push];
}
