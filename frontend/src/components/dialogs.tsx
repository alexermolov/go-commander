import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, Loader2, X } from 'lucide-react';
import { api, onProgress } from '../api';
import type { Progress } from '../types';
import { useI18n } from '../i18n';
import { baseName, formatCount, formatSize, uid } from '../utils';

// ---------------------------------------------------------------- Copy/Move

interface CopyMoveProps {
  op: 'copy' | 'move';
  sources: string[];
  initialDest: string;
  onClose: () => void;
  onDone: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

export function CopyMoveDialog({ op, sources, initialDest, onClose, onDone, onToast }: CopyMoveProps) {
  const { t, tn } = useI18n();
  const [dest, setDest] = useState(initialDest);
  const [phase, setPhase] = useState<'input' | 'running'>('input');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [error, setError] = useState('');
  const opIdRef = useRef(uid());
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    return onProgress((p) => {
      if (p.opId === opIdRef.current) {
        setProgress(p);
      }
    });
  }, []);

  const title = op === 'copy' ? t('op.copy.title') : t('op.move.title');
  const verb = op === 'copy' ? t('op.copy.verb') : t('op.move.verb');

  const run = async (mode: 'ask' | 'overwrite' | 'skip') => {
    if (!dest.trim()) {
      setError(t('dialog.enterDest'));
      return;
    }
    setConflict(null);
    setError('');
    setProgress(null);
    setPhase('running');
    const res = await api.run({
      opId: opIdRef.current,
      op,
      sources,
      destDir: dest.trim(),
      mode,
    });
    if (res.ok) {
      onToast(t('toast.opDone', { op: title }), 'info');
      onDone();
      onClose();
      return;
    }
    if (res.conflict) {
      setConflict(res.conflict);
      setPhase('input');
      return;
    }
    setPhase('input');
    if (res.canceled) {
      setError(t('dialog.canceled'));
    } else {
      setError(res.error ?? t('dialog.unknownError'));
    }
  };

  const cancel = () => {
    void api.cancel(opIdRef.current);
  };

  const pct = progress && progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : 0;

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <header className="modal-header">
          <span>{title}</span>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <X size={15} />
          </button>
        </header>
        <div className="modal-body">
          <div className="op-summary">
            {sources.length === 1 ? (
              <span className="op-source-name">{baseName(sources[0])}</span>
            ) : (
              <span className="op-source-name">{tn('dialog.objects', sources.length)}</span>
            )}
            <ArrowRight size={14} className="op-arrow" />
          </div>
          <label className="field">
            <span>{t('dialog.destFolder')}</span>
            <input
              ref={inputRef}
              value={dest}
              onChange={(e) => setDest(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void run('ask');
                } else if (e.key === 'Escape') {
                  e.stopPropagation();
                  onClose();
                }
              }}
              spellCheck={false}
            />
          </label>

          {conflict ? (
            <div className="conflict-box">
              <AlertTriangle size={16} className="conflict-icon" />
              <div>
                <div>{t('dialog.fileExists')}</div>
                <div className="conflict-path">{conflict}</div>
              </div>
            </div>
          ) : null}

          {phase === 'running' ? (
            <div className="progress-box">
              <div className="progress-line">
                <Loader2 size={14} className="spin" />
                <span>{t('dialog.running')}</span>
              </div>
              <div className="progress-bar">
                <div className="progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <div className="progress-meta">
                <span>
                  {progress ? `${formatSize(progress.done)} / ${formatSize(progress.total)}` : '…'}
                </span>
                <span>
                  {progress
                    ? t('dialog.filesProgress', {
                        done: formatCount(progress.files),
                        total: formatCount(progress.totalFiles),
                      })
                    : ''}
                </span>
              </div>
              {progress?.file ? <div className="progress-file">{progress.file}</div> : null}
            </div>
          ) : null}

          {error ? <div className="modal-error">{error}</div> : null}
        </div>
        <footer className="modal-footer">
          {phase === 'running' ? (
            <button className="btn" onClick={cancel}>
              {t('common.cancel')}
            </button>
          ) : (
            <>
              {conflict ? (
                <>
                  <button className="btn btn-danger" onClick={() => void run('overwrite')}>
                    {t('dialog.overwriteAll')}
                  </button>
                  <button className="btn" onClick={() => void run('skip')}>
                    {t('dialog.skipAll')}
                  </button>
                </>
              ) : (
                <button className="btn btn-primary" onClick={() => void run('ask')}>
                  {verb}
                </button>
              )}
              <button className="btn" onClick={onClose}>
                {t('common.cancel')}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}

// -------------------------------------------------------------------- Prompt

interface PromptProps {
  title: string;
  label: string;
  defaultValue?: string;
  submitLabel: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}

export function PromptDialog({ title, label, defaultValue = '', submitLabel, onSubmit, onClose }: PromptProps) {
  const { t } = useI18n();
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    input.focus();
    // Select the name without the extension, like Total Commander does.
    const dot = defaultValue.lastIndexOf('.');
    if (dot > 0) {
      input.setSelectionRange(0, dot);
    } else {
      input.select();
    }
  }, [defaultValue]);

  const submit = () => {
    const trimmed = value.trim();
    if (trimmed) {
      onSubmit(trimmed);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <header className="modal-header">
          <span>{title}</span>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <X size={15} />
          </button>
        </header>
        <div className="modal-body">
          <label className="field">
            <span>{label}</span>
            <input
              ref={inputRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submit();
                } else if (e.key === 'Escape') {
                  e.stopPropagation();
                  onClose();
                }
              }}
              spellCheck={false}
            />
          </label>
        </div>
        <footer className="modal-footer">
          <button className="btn btn-primary" onClick={submit}>
            {submitLabel}
          </button>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </footer>
      </div>
    </div>
  );
}

// -------------------------------------------------------------------- Delete

interface DeleteProps {
  targets: string[];
  names: string[];
  onClose: () => void;
  onDone: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

export function DeleteDialog({ targets, names, onClose, onDone, onToast }: DeleteProps) {
  const { t } = useI18n();
  const [recycle, setRecycle] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const opIdRef = useRef(uid());

  const doDelete = async (useRecycle: boolean) => {
    setRunning(true);
    setError('');
    const res = await api.deletePaths({ opId: opIdRef.current, paths: targets, recycle: useRecycle });
    setRunning(false);
    if (res.ok) {
      onToast(t('toast.deleted'), 'info');
      onDone();
      onClose();
      return;
    }
    if (useRecycle && res.error) {
      setRecycle(false);
      setError(t('dialog.recycleUnavailable', { error: res.error }));
      return;
    }
    setError(res.error ?? t('dialog.deleteFailed'));
  };

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <header className="modal-header">
          <span>{t('dialog.delete.title')}</span>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <X size={15} />
          </button>
        </header>
        <div className="modal-body">
          <div className="delete-list">
            {names.slice(0, 8).map((n) => (
              <div key={n} className="delete-item">
                {n}
              </div>
            ))}
            {names.length > 8 ? <div className="delete-item dim">{t('dialog.andMore', { n: formatCount(names.length - 8) })}</div> : null}
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={recycle}
              onChange={(e) => setRecycle(e.target.checked)}
              disabled={running}
            />
            <span>{t('dialog.toRecycle')}</span>
          </label>
          {!recycle ? <div className="danger-hint">{t('dialog.permanentHint')}</div> : null}
          {error ? <div className="modal-error">{error}</div> : null}
        </div>
        <footer className="modal-footer">
          <button
            className="btn btn-danger"
            disabled={running}
            onClick={() => void doDelete(recycle)}
          >
            {running
              ? t('dialog.deleting')
              : recycle
                ? t('dialog.deleteToRecycle')
                : t('dialog.deletePermanently')}
          </button>
          <button className="btn" onClick={onClose} disabled={running}>
            {t('common.cancel')}
          </button>
        </footer>
      </div>
    </div>
  );
}
