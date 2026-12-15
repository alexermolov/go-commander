import React, { useCallback, useEffect, useRef, useState } from 'react';
import { EditorView } from '@codemirror/view';
import { Compartment, EditorState } from '@codemirror/state';
import { basicSetup } from 'codemirror';
import { oneDark } from '@codemirror/theme-one-dark';
import { openSearchPanel } from '@codemirror/search';
import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import {
  AlertTriangle,
  FileWarning,
  Pencil,
  Save,
  Search,
  WrapText,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { TextResult, ViewerState } from '../types';
import { useI18n } from '../i18n';
import { formatSize } from '../utils';

interface Props {
  state: ViewerState;
  onClose: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

export default function Viewer({ state, onClose, onToast }: Props) {
  const { t, tn } = useI18n();
  const mountRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const readOnlyComp = useRef(new Compartment());
  const wrapComp = useRef(new Compartment());
  const langComp = useRef(new Compartment());

  const [meta, setMeta] = useState<TextResult | null>(null);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState(state.edit);
  const [wrap, setWrap] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [status, setStatus] = useState({ line: 1, col: 1, sel: 1 });

  const editable = edit && !state.virtual && !meta?.binary;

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
    if (!parent || !meta) {
      return;
    }
    viewRef.current?.destroy();
    const view = new EditorView({
      parent,
      doc: meta.content,
      extensions: [
        basicSetup,
        oneDark,
        EditorView.theme({
          '&': { height: '100%' },
          '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono)' },
        }),
        readOnlyComp.current.of(EditorState.readOnly.of(!(edit && !state.virtual && !meta.binary))),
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
  }, [meta, state.name, state.path]);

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
        if (confirmClose) {
          setConfirmClose(false);
        } else {
          requestClose();
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [confirmClose, requestClose]);

  const toggleEdit = useCallback(() => {
    if (state.virtual) {
      onToast(t('toast.editArchiveDisabled'), 'error');
      return;
    }
    if (meta?.binary) {
      onToast(t('toast.binaryEditDisabled'), 'error');
      return;
    }
    setEdit((e) => !e);
    viewRef.current?.focus();
  }, [meta?.binary, onToast, state.virtual, t]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const key = e.key;
    if (key === 'F3') {
      e.preventDefault();
      e.stopPropagation();
      requestClose();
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
              <span className="badge">{meta.encoding}</span>
              {meta.binary ? (
                <span className="badge badge-warn">
                  <FileWarning size={11} /> {t('viewer.badgeBinary')}
                </span>
              ) : null}
              {meta.truncated ? (
                <span className="badge badge-warn">
                  <AlertTriangle size={11} /> {t('viewer.badgeTruncated')}
                </span>
              ) : null}
            </>
          ) : null}
          {state.virtual ? <span className="badge badge-accent">{t('viewer.badgeArchiveReadonly')}</span> : null}
        </div>
        <div className="viewer-actions">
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
          <button className="icon-btn" onClick={requestClose} title={t('viewer.close')}>
            <X size={15} />
          </button>
        </div>
      </header>

      {confirmClose ? (
        <div className="viewer-confirm">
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
          <button className="btn" onClick={() => setConfirmClose(false)}>
            {t('common.cancel')}
          </button>
        </div>
      ) : null}

      <div className="viewer-body">
        {error ? <div className="viewer-error">{error}</div> : null}
        {!error && !meta ? <div className="viewer-loading">{t('viewer.loading')}</div> : null}
        <div className="viewer-editor" ref={mountRef} />
      </div>

      <footer className="viewer-footer">
        <span>
          {t('viewer.lineCol', { line: status.line, col: status.col })}
        </span>
        <span>{tn('viewer.cursors', status.sel)}</span>
        {editable && dirty ? <span className="viewer-dirty">{t('viewer.modified')}</span> : null}
        <span className="viewer-hint">{t('viewer.hint')}</span>
      </footer>
    </div>
  );
}
