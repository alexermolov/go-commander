import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorView } from '@codemirror/view';
import { Compartment, EditorState } from '@codemirror/state';
import { basicSetup } from 'codemirror';
import { oneDark } from '@codemirror/theme-one-dark';
import { findNext, getSearchQuery, openSearchPanel, search, SearchQuery, setSearchQuery } from '@codemirror/search';
import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  Eye,
  FileWarning,
  Maximize,
  Pencil,
  RotateCw,
  Save,
  Scan,
  Search,
  WrapText,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../api';
import type { TextResult, ViewerState } from '../types';
import { useI18n } from '../i18n';
import { formatSize, hostDirOf, isEditableArchiveVirtualPath, joinPath, parentOf } from '../utils';
import MarkdownView from './Markdown';
import { SaveAsDialog } from './dialogs';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface Props {
  state: ViewerState;
  onClose: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

type FocusStep = 1 | -1 | 'first' | 'last';

// moveButtonFocus implements roving focus inside a button row so the toolbar and
// the unsaved-changes bar can be driven with the arrow keys. Returns true when
// focus was moved.
function moveButtonFocus(container: HTMLElement | null, step: FocusStep): boolean {
  if (!container) {
    return false;
  }
  const buttons = Array.from(
    container.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
  );
  if (buttons.length === 0) {
    return false;
  }
  const active = document.activeElement as HTMLButtonElement | null;
  const current = active ? buttons.indexOf(active) : -1;
  let next: number;
  if (step === 'first') {
    next = 0;
  } else if (step === 'last') {
    next = buttons.length - 1;
  } else if (current === -1) {
    next = step > 0 ? 0 : buttons.length - 1;
  } else {
    next = (current + step + buttons.length) % buttons.length;
  }
  buttons[next].focus();
  return true;
}

// buttonRowKeys maps arrow/Home/End keys to moveButtonFocus for a button row.
function buttonRowKeys(
  container: React.RefObject<HTMLDivElement | null>,
): (e: React.KeyboardEvent<HTMLDivElement>) => void {
  return (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) {
      return;
    }
    let step: FocusStep | null = null;
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        step = 1;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        step = -1;
        break;
      case 'Home':
        step = 'first';
        break;
      case 'End':
        step = 'last';
        break;
      default:
        return;
    }
    if (moveButtonFocus(container.current, step)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
}

const MARKDOWN_EXT = /\.(md|markdown|mdown|mkd)$/i;

// ImageView shows an image with zoom, rotate and pan. Zoom is driven by the
// mouse wheel or +/−; panning works once the image is larger than the viewport.
function ImageView({ src, alt }: { src: string; alt: string }) {
  const { t } = useI18n();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(true);
  const [scale, setScale] = useState(1);
  const [rotate, setRotate] = useState(0);
  const [nat, setNat] = useState({ w: 0, h: 0 });
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  const reset = useCallback(() => {
    setFit(true);
    setScale(1);
    setRotate(0);
    setOffset({ x: 0, y: 0 });
  }, []);

  const zoom = useCallback((factor: number) => {
    setScale((s) => Math.min(16, Math.max(0.1, s * factor)));
  }, []);

  // Native wheel listener so preventDefault can stop page scrolling.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) {
      return;
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom]);

  // Keyboard shortcuts that only make sense while an image is shown.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) {
        return;
      }
      switch (e.key) {
        case '+':
        case '=':
          e.preventDefault();
          zoom(1.15);
          break;
        case '-':
        case '_':
          e.preventDefault();
          zoom(1 / 1.15);
          break;
        case '0':
          e.preventDefault();
          reset();
          break;
        case 'r':
        case 'R':
          e.preventDefault();
          setRotate((r) => (r + 90) % 360);
          break;
        case 'f':
        case 'F':
          e.preventDefault();
          setFit((f) => !f);
          break;
        default:
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [reset, zoom]);

  const pannable = !fit || scale > 1;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pannable) {
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) {
      return;
    }
    setOffset({ x: d.ox + (e.clientX - d.x), y: d.oy + (e.clientY - d.y) });
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) {
      return;
    }
    drag.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* pointer already released */
    }
  };

  const imgStyle: React.CSSProperties = {
    transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale}) rotate(${rotate}deg)`,
    ...(fit ? { maxWidth: '100%', maxHeight: '100%' } : nat.w ? { width: nat.w, height: nat.h } : {}),
    cursor: pannable ? 'grab' : 'default',
  };

  return (
    <div
      className="viewer-image"
      ref={wrapRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <img
        src={src}
        alt={alt}
        style={imgStyle}
        draggable={false}
        onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
      />
      <div className="viewer-image-bar" onPointerDown={(e) => e.stopPropagation()}>
        <button className="icon-btn" onClick={() => zoom(1 / 1.15)} title={t('viewer.zoomOut')}>
          <ZoomOut size={14} />
        </button>
        <span className="viewer-image-zoom">{Math.round(scale * 100)}%</span>
        <button className="icon-btn" onClick={() => zoom(1.15)} title={t('viewer.zoomIn')}>
          <ZoomIn size={14} />
        </button>
        <button
          className={`icon-btn ${fit ? 'icon-btn-on' : ''}`}
          onClick={() => setFit((f) => !f)}
          title={t('viewer.fit')}
        >
          <Maximize size={14} />
        </button>
        <button
          className="icon-btn"
          onClick={() => {
            setFit(false);
            setScale(1);
            setOffset({ x: 0, y: 0 });
          }}
          title={t('viewer.actual')}
        >
          <Scan size={14} />
        </button>
        <button
          className="icon-btn"
          onClick={() => setRotate((r) => (r + 90) % 360)}
          title={t('viewer.rotate')}
        >
          <RotateCw size={14} />
        </button>
      </div>
    </div>
  );
}

// pdfAssetUrl resolves a bundled pdf.js resource directory (cmaps, standard
// fonts) relative to the app root, where vite-plugin-static-copy puts them.
function pdfAssetUrl(sub: string): string {
  return new URL(`pdfjs/${sub}/`, document.baseURI).href;
}

// dataUrlToBytes decodes a base64 data URL into the raw bytes pdf.js expects.
function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const binary = atob(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// PdfView renders a PDF document (carried as a data URL) page by page onto
// canvases with pdf.js. Pages are stacked vertically and scaled to the
// container width; they are redrawn when the window is resized.
function PdfView({ src, alt }: { src: string; alt: string }) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    let cancelled = false;
    let doc: pdfjsLib.PDFDocumentProxy | null = null;
    let token = 0;

    const draw = async () => {
      if (!doc) {
        return;
      }
      const mine = ++token;
      const width = container.clientWidth || 800;
      const dpr = window.devicePixelRatio || 1;
      container.replaceChildren();
      for (let i = 1; i <= doc.numPages; i += 1) {
        if (cancelled || mine !== token) {
          return;
        }
        const page = await doc.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: width / base.width });
        const canvas = document.createElement('canvas');
        canvas.className = 'pdf-page';
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          continue;
        }
        container.appendChild(canvas);
        await page.render({
          canvasContext: ctx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        }).promise;
      }
    };

    setLoading(true);
    setError('');
    pdfjsLib
      .getDocument({
        data: dataUrlToBytes(src),
        cMapUrl: pdfAssetUrl('cmaps'),
        cMapPacked: true,
        standardFontDataUrl: pdfAssetUrl('standard_fonts'),
      })
      .promise.then((pdf) => {
        if (cancelled) {
          void pdf.destroy();
          return;
        }
        doc = pdf;
        return draw().finally(() => {
          if (!cancelled) {
            setLoading(false);
          }
        });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });

    let timer: number | undefined;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void draw(), 200);
    };
    window.addEventListener('resize', onResize);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener('resize', onResize);
      void doc?.destroy();
    };
  }, [src]);

  return (
    <div className="viewer-pdf-wrap">
      <div className="viewer-pdf" ref={containerRef} aria-label={alt} />
      {loading && !error ? <div className="viewer-loading">{t('viewer.loading')}</div> : null}
      {error ? <div className="viewer-error">{error}</div> : null}
    </div>
  );
}

export default function Viewer({ state, onClose, onToast }: Props) {
  const { t, tn } = useI18n();
  const mountRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const readOnlyComp = useRef(new Compartment());
  const wrapComp = useRef(new Compartment());
  const langComp = useRef(new Compartment());
  const actionsRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);

  const [meta, setMeta] = useState<TextResult | null>(null);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState(state.edit);
  const [wrap, setWrap] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [saveAs, setSaveAs] = useState(false);
  const [status, setStatus] = useState({ line: 1, col: 1, sel: 1 });

  const isMarkdown = MARKDOWN_EXT.test(state.name);
  const [mdPreview, setMdPreview] = useState(isMarkdown);
  const isImage = meta?.kind === 'image';
  const isPdf = meta?.kind === 'pdf';
  const showPreview = isMarkdown && !edit && mdPreview && !isImage && !meta?.binary;

  // Virtual entries inside an editable archive (zip/tar family, no nested
  // archive on the way) can be edited; other virtual entries are read-only.
  const virtualRO = state.virtual && !isEditableArchiveVirtualPath(state.path);

  const editable = edit && !virtualRO && !meta?.binary && !isImage && !isPdf;

  // Reset per-file view state when switching files.
  useEffect(() => {
    setMdPreview(MARKDOWN_EXT.test(state.name));
    setSaveAs(false);
  }, [state.path, state.name]);

  // Load content.
  useEffect(() => {
    let cancelled = false;
    setMeta(null);
    setError('');
    setDirty(false);
    api
      .read(state.path)
      .then((res) => {
        if (!cancelled) {
          setMeta(res);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [state.path]);

  // Create the editor once content arrives.
  useEffect(() => {
    const parent = mountRef.current;
    if (!parent || !meta || isImage || isPdf || showPreview) {
      return;
    }
    viewRef.current?.destroy();
    const view = new EditorView({
      parent,
      doc: meta.content,
      extensions: [
        basicSetup,
        search(),
        oneDark,
        EditorView.theme({
          '&': { height: '100%' },
          '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono)' },
        }),
        readOnlyComp.current.of(EditorState.readOnly.of(!(edit && !virtualRO && !meta.binary))),
        wrapComp.current.of([]),
        langComp.current.of([]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            setDirty(true);
          }
          if (u.selectionSet || u.docChanged || u.focusChanged) {
            const sel = u.state.selection.main;
            const line = u.state.doc.lineAt(sel.head);
            setStatus({
              line: line.number,
              col: sel.head - line.from + 1,
              sel: u.state.selection.ranges.length,
            });
          }
        }),
      ],
    });
    viewRef.current = view;
    view.focus();

    if (state.searchText) {
      const query = new SearchQuery({
        search: state.searchText,
        caseSensitive: state.caseSensitive,
        regexp: state.regexp,
      });
      view.dispatch({ effects: setSearchQuery.of(query) });
      openSearchPanel(view);
    }

    const desc = LanguageDescription.matchFilename(languages, state.name);
    if (desc) {
      desc
        .load()
        .then((support) => {
          view.dispatch({ effects: langComp.current.reconfigure(support) });
        })
        .catch(() => undefined);
    }
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta, state.name, state.path, isImage, showPreview]);

  // Live-reconfigure read-only state.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlyComp.current.reconfigure(EditorState.readOnly.of(!editable)),
    });
  }, [editable]);

  // Live-reconfigure wrapping.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: wrapComp.current.reconfigure(wrap ? EditorView.lineWrapping : []),
    });
  }, [wrap]);

  const save = useCallback(async (): Promise<boolean> => {
    const view = viewRef.current;
    if (!view) {
      return false;
    }
    const err = await api.write(state.path, view.state.doc.toString());
    if (err) {
      onToast(err, 'error');
      return false;
    }
    setDirty(false);
    onToast(t('toast.saved'), 'info');
    return true;
  }, [onToast, state.path, t]);

  const openExternal = useCallback(() => {
    void api.openWith(state.path).then((err) => {
      if (err) {
        onToast(err, 'error');
      }
    });
  }, [onToast, state.path]);

  // Suggested "Save as" destination: next to the host directory for archive
  // entries, or the file's own directory otherwise.
  const defaultSavePath = useMemo(() => {
    const host = hostDirOf(state.path) ?? parentOf(state.path);
    return host ? joinPath(host, state.name) : state.name;
  }, [state.path, state.name]);

  // doSaveAs exports the viewer content to a real file. Edited text is written
  // from the editor buffer; truncated or non-text content (including archive
  // entries) is copied byte-for-byte from the source so nothing is lost.
  const doSaveAs = useCallback(
    async (dest: string): Promise<string> => {
      let err: string;
      if (editable && !meta?.truncated && viewRef.current) {
        err = await api.write(dest, viewRef.current.state.doc.toString());
      } else {
        err = await api.saveCopy(state.path, dest);
      }
      if (err) {
        return err;
      }
      onToast(t('toast.savedCopy', { path: dest }), 'info');
      return '';
    },
    [editable, meta?.truncated, onToast, state.path, t],
  );

  // Toggle the markdown preview with M when not editing.
  useEffect(() => {
    if (isImage || !isMarkdown) {
      return;
    }
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) {
        return;
      }
      if (!edit && (e.key === 'm' || e.key === 'M')) {
        e.preventDefault();
        setMdPreview((p) => !p);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [edit, isImage, isMarkdown]);

  const requestClose = useCallback(() => {
    if (dirty && editable) {
      setConfirmClose(true);
      return;
    }
    onClose();
  }, [dirty, editable, onClose]);

  // Global Escape handler so the viewer can be closed even when focus
  // is not inside the viewer (e.g. an error is displayed and there is
  // no editor).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        if (saveAs) {
          setSaveAs(false);
        } else if (confirmClose) {
          setConfirmClose(false);
          viewRef.current?.focus();
        } else {
          requestClose();
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [confirmClose, requestClose, saveAs]);

  // Focus the default button as soon as the close confirmation appears, so the
  // dialog can be answered from the keyboard alone.
  useEffect(() => {
    if (confirmClose) {
      confirmRef.current?.querySelector<HTMLButtonElement>('button.btn-primary')?.focus();
    }
  }, [confirmClose]);

  const toggleEdit = useCallback(() => {
    if (isImage || isPdf) {
      return;
    }
    if (virtualRO) {
      onToast(t('toast.editArchiveDisabled'), 'error');
      return;
    }
    if (meta?.binary) {
      onToast(t('toast.binaryEditDisabled'), 'error');
      return;
    }
    setEdit((e) => !e);
    viewRef.current?.focus();
  }, [isImage, isPdf, meta?.binary, onToast, t, virtualRO]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const key = e.key;
    // While the "Save as" dialog is open it owns the keyboard.
    if (saveAs) {
      return;
    }
    if (e.ctrlKey && e.shiftKey && key.toLowerCase() === 's') {
      e.preventDefault();
      if (meta && !error) {
        setSaveAs(true);
      }
      return;
    }
    // Tab moves focus out of the editor into the action buttons (the editor
    // does not bind Tab, so its browser default is free for navigation).
    // Shift+Tab enters the row from the other end.
    if (key === 'Tab' && mountRef.current?.contains(e.target as Node)) {
      e.preventDefault();
      const row = confirmClose ? confirmRef.current : actionsRef.current;
      moveButtonFocus(row, e.shiftKey ? 'last' : 'first');
      return;
    }
    if (key === 'F3') {
      e.preventDefault();
      e.stopPropagation();
      const v = viewRef.current;
      if (v) {
        const q = getSearchQuery(v.state);
        if (q.valid) {
          findNext(v);
        } else {
          openSearchPanel(v);
        }
      }
      return;
    }
    if (key === 'F4') {
      e.preventDefault();
      toggleEdit();
      return;
    }
    if (key === 'F2' || (e.ctrlKey && key.toLowerCase() === 's')) {
      e.preventDefault();
      if (editable) {
        void save();
      }
      return;
    }
    if (e.altKey && key.toLowerCase() === 'w') {
      e.preventDefault();
      setWrap((w) => !w);
      return;
    }
    if ((e.ctrlKey && key.toLowerCase() === 'f') || key === 'F7') {
      if (!e.defaultPrevented) {
        e.preventDefault();
        if (viewRef.current) {
          openSearchPanel(viewRef.current);
        }
      }
    }
  };

  return (
    <div className="viewer" onKeyDown={onKeyDown} tabIndex={-1}>
      <header className="viewer-header">
        <div className="viewer-title">
          <span className="viewer-name">{state.name}</span>
          <span className="viewer-path" title={state.path}>
            {state.path}
          </span>
        </div>
        <div className="viewer-badges">
          {meta ? (
            <>
              <span className="badge">{formatSize(meta.size)}</span>
              {isImage || isPdf ? (
                <span className="badge">{meta.mime ?? t('viewer.badgeImage')}</span>
              ) : (
                <span className="badge">{meta.encoding}</span>
              )}
              {!isImage && meta.binary ? (
                <span className="badge badge-warn">
                  <FileWarning size={11} /> {t('viewer.badgeBinary')}
                </span>
              ) : null}
              {!isImage && meta.truncated ? (
                <span className="badge badge-warn">
                  <AlertTriangle size={11} /> {t('viewer.badgeTruncated')}
                </span>
              ) : null}
            </>
          ) : null}
          {virtualRO ? <span className="badge badge-accent">{t('viewer.badgeArchiveReadonly')}</span> : null}
        </div>
        <div
          className="viewer-actions"
          ref={actionsRef}
          role="toolbar"
          aria-label={t('viewer.actions')}
          onKeyDown={buttonRowKeys(actionsRef)}
        >
          {isImage || isPdf ? (
            <>
              <button
                className="icon-btn"
                onClick={() => setSaveAs(true)}
                disabled={!meta}
                title={state.virtual ? t('viewer.saveCopy') : t('viewer.saveAs')}
              >
                <Download size={14} />
              </button>
              <button
                className="icon-btn"
                onClick={openExternal}
                title={t('viewer.openExternal')}
              >
                <ExternalLink size={14} />
              </button>
            </>
          ) : (
            <>
              {isMarkdown ? (
                <button
                  className={`icon-btn ${mdPreview && !edit ? 'icon-btn-on' : ''}`}
                  onClick={() => setMdPreview((p) => !p)}
                  disabled={edit}
                  title={mdPreview ? t('viewer.source') : t('viewer.preview')}
                >
                  <Eye size={14} />
                </button>
              ) : null}
              <button
                className={`icon-btn ${edit ? 'icon-btn-on' : ''}`}
                onClick={toggleEdit}
                title={t('viewer.edit')}
              >
                <Pencil size={14} />
              </button>
              <button
                className={`icon-btn ${wrap ? 'icon-btn-on' : ''}`}
                onClick={() => setWrap((w) => !w)}
                title={t('viewer.wrap')}
              >
                <WrapText size={14} />
              </button>
              <button
                className="icon-btn"
                onClick={() => {
                  if (viewRef.current) {
                    openSearchPanel(viewRef.current);
                  }
                }}
                title={t('viewer.search')}
              >
                <Search size={14} />
              </button>
              <button
                className="icon-btn"
                onClick={() => void save()}
                disabled={!editable}
                title={t('viewer.save')}
              >
                <Save size={14} />
              </button>
              <button
                className="icon-btn"
                onClick={() => setSaveAs(true)}
                disabled={!meta}
                title={state.virtual ? t('viewer.saveCopy') : t('viewer.saveAs')}
              >
                <Download size={14} />
              </button>
            </>
          )}
          <button className="icon-btn" onClick={requestClose} title={t('viewer.close')}>
            <X size={15} />
          </button>
        </div>
      </header>

      {confirmClose ? (
        <div
          className="viewer-confirm"
          ref={confirmRef}
          role="group"
          aria-label={t('viewer.unsaved')}
          onKeyDown={buttonRowKeys(confirmRef)}
        >
          <span>{t('viewer.unsaved')}</span>
          <button
            className="btn btn-primary"
            onClick={() => {
              void save().then((ok) => {
                if (ok) {
                  onClose();
                }
              });
            }}
          >
            {t('viewer.saveAndClose')}
          </button>
          <button className="btn" onClick={onClose}>
            {t('viewer.closeWithoutSave')}
          </button>
          <button
            className="btn"
            onClick={() => {
              setConfirmClose(false);
              viewRef.current?.focus();
            }}
          >
            {t('common.cancel')}
          </button>
        </div>
      ) : null}

      <div className="viewer-body">
        {error ? <div className="viewer-error">{error}</div> : null}
        {!error && !meta ? <div className="viewer-loading">{t('viewer.loading')}</div> : null}
        {isPdf ? (
          meta && meta.content ? (
            <PdfView src={meta.content} alt={state.name} />
          ) : (
            <div className="viewer-image-toolarge">
              <p>{t('viewer.pdfTooLarge')}</p>
              <button className="btn" onClick={openExternal}>
                {t('viewer.openExternal')}
              </button>
            </div>
          )
        ) : isImage ? (
          meta && meta.content ? (
            <ImageView src={meta.content} alt={state.name} />
          ) : (
            <div className="viewer-image-toolarge">
              <p>{t('viewer.imageTooLarge')}</p>
              <button className="btn" onClick={openExternal}>
                {t('viewer.openExternal')}
              </button>
            </div>
          )
        ) : showPreview && meta ? (
          <div className="viewer-editor">
            <MarkdownView content={meta.content} path={state.path} />
          </div>
        ) : (
          <div className="viewer-editor" ref={mountRef} />
        )}
      </div>

      <footer className="viewer-footer">
        {isImage ? (
          <span className="viewer-hint">{t('viewer.imageHint')}</span>
        ) : isPdf ? (
          <span className="viewer-hint">{t('viewer.pdfHint')}</span>
        ) : showPreview ? (
          <span className="viewer-hint">{t('viewer.previewHint')}</span>
        ) : (
          <>
            <span>{t('viewer.lineCol', { line: status.line, col: status.col })}</span>
            <span>{tn('viewer.cursors', status.sel)}</span>
            {editable && dirty ? <span className="viewer-dirty">{t('viewer.modified')}</span> : null}
            <span className="viewer-hint">{t('viewer.hint')}</span>
          </>
        )}
      </footer>

      {saveAs ? (
        <SaveAsDialog
          title={state.virtual ? t('dialog.saveAs.copyTitle') : t('dialog.saveAs.title')}
          label={t('dialog.saveAs.label')}
          defaultPath={defaultSavePath}
          onSave={doSaveAs}
          onClose={() => setSaveAs(false)}
        />
      ) : null}
    </div>
  );
}
