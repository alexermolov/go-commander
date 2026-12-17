import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, Copy, FileArchive, Globe, Loader2, Plug, Trash2, X } from 'lucide-react';
import { api, copyText, onCopyConflict, onCopyError, onDeleteError, onProgress } from '../api';
import type { CopyConflictEvent, NetLocation, PathInfo, Progress } from '../types';
import { useI18n } from '../i18n';
import { handleModalKeyDown } from '../hooks/modalKeys';
import {
  baseName,
  formatCount,
  formatDate,
  formatSize,
  innerPathOf,
  isVirtualPath,
  joinPath,
  parentOf,
  uid,
} from '../utils';

// ---------------------------------------------------------------- Copy/Move

interface CopyMoveProps {
  op: 'copy' | 'move';
  sources: string[];
  initialDest: string;
  autoStart?: boolean;
  onClose: () => void;
  onDone: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

export function CopyMoveDialog({
  op,
  sources,
  initialDest,
  autoStart,
  onClose,
  onDone,
  onToast,
}: CopyMoveProps) {
  const { t, tn } = useI18n();
  const [dest, setDest] = useState(initialDest);
  const [phase, setPhase] = useState<'input' | 'running'>('input');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [conflict, setConflict] = useState<CopyConflictEvent | null>(null);
  const [applyAll, setApplyAll] = useState(false);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState<{ path: string; error: string } | null>(null);
  const opIdRef = useRef(uid());
  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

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

  // A locked file does not abort the operation; the user is asked whether to
  // skip it while the copy/move keeps running.
  useEffect(() => {
    return onCopyError((e) => {
      if (e.opId === opIdRef.current) {
        setFailed({ path: e.path, error: e.error });
      }
    });
  }, []);

  // Conflicts are resolved live while the operation keeps running, so already
  // copied files are never copied again.
  useEffect(() => {
    return onCopyConflict((e) => {
      if (e.opId === opIdRef.current) {
        setConflict(e);
      }
    });
  }, []);

  const decide = (choice: 'skip' | 'skipall' | 'cancel') => {
    setFailed(null);
    void api.resolveCopyError(opIdRef.current, choice);
  };

  const resolveConflict = (
    action: 'overwrite' | 'skip' | 'keepnewer' | 'rename' | 'cancel',
  ) => {
    setConflict(null);
    let choice: Parameters<typeof api.resolveCopyConflict>[1] = action;
    if (applyAll) {
      if (action === 'overwrite') choice = 'overwriteall';
      else if (action === 'skip') choice = 'skipall';
      else if (action === 'keepnewer') choice = 'keepnewerall';
    }
    void api.resolveCopyConflict(opIdRef.current, choice, '');
  };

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
    setFailed(null);
    if (res.ok) {
      if (res.skipped && res.skipped.length > 0) {
        onToast(t('toast.opDoneSkipped', { op: title, n: formatCount(res.skipped.length) }), 'info');
      } else {
        onToast(t('toast.opDone', { op: title }), 'info');
      }
      onDone();
      onClose();
      return;
    }
    setPhase('input');
    if (res.canceled) {
      setError(t('dialog.canceled'));
    } else {
      setError(res.error ?? res.conflict ?? t('dialog.unknownError'));
    }
  };

  // When opened for a direct action (clipboard paste), start immediately so the
  // user does not have to re-confirm a destination they already chose. Conflict
  // and error prompts are still shown live by the subscriptions above.
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (autoStart && !autoStartedRef.current) {
      autoStartedRef.current = true;
      void run('ask');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancel = () => {
    void api.cancel(opIdRef.current);
  };

  const pct = progress && progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : 0;

  return (
    <div className="modal-backdrop">
      <div
        ref={modalRef}
        className="modal"
        onKeyDown={(e) => handleModalKeyDown(e, modalRef.current, { onClose })}
      >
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
              {failed ? (
                <div className="conflict-box">
                  <AlertTriangle size={16} className="conflict-icon" />
                  <div>
                    <div>{t('dialog.copySkipPrompt')}</div>
                    <div className="conflict-path">{failed.path}</div>
                    <div className="conflict-path dim">{failed.error}</div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {conflict ? (
            <div className="conflict-box">
              <AlertTriangle size={16} className="conflict-icon" />
              <div>
                <div>{t('dialog.fileExists')}</div>
                <div className="conflict-path">{conflict.path}</div>
                <div className="conflict-path dim">
                  {t('dialog.conflictSource')}: {formatSize(conflict.sourceSize)}
                  {conflict.sourceModTime ? ` · ${formatDate(conflict.sourceModTime)}` : ''}
                </div>
                <div className="conflict-path dim">
                  {t('dialog.conflictDest')}: {formatSize(conflict.destSize)}
                  {conflict.destModTime ? ` · ${formatDate(conflict.destModTime)}` : ''}
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={applyAll}
                    onChange={(e) => setApplyAll(e.target.checked)}
                  />
                  <span>{t('dialog.applyAll')}</span>
                </label>
              </div>
            </div>
          ) : null}

          {error ? <div className="modal-error">{error}</div> : null}
        </div>
        <footer className="modal-footer">
          {failed ? (
            <>
              <button className="btn btn-primary" onClick={() => decide('skip')}>
                {t('dialog.skip')}
              </button>
              <button className="btn" onClick={() => decide('skipall')}>
                {t('dialog.skipAll')}
              </button>
              <button className="btn" onClick={() => decide('cancel')}>
                {t('common.cancel')}
              </button>
            </>
          ) : conflict ? (
            <>
              <button className="btn btn-primary" onClick={() => resolveConflict('overwrite')}>
                {t('dialog.overwrite')}
              </button>
              <button className="btn" onClick={() => resolveConflict('keepnewer')}>
                {t('dialog.keepNewer')}
              </button>
              <button className="btn" onClick={() => resolveConflict('rename')}>
                {t('dialog.rename')}
              </button>
              <button className="btn" onClick={() => resolveConflict('skip')}>
                {t('dialog.skip')}
              </button>
              <button className="btn" onClick={() => resolveConflict('cancel')}>
                {t('common.cancel')}
              </button>
            </>
          ) : phase === 'running' ? (
            <button className="btn" onClick={cancel}>
              {t('common.cancel')}
            </button>
          ) : (
            <>
              <button className="btn btn-primary" onClick={() => void run('ask')}>
                {verb}
              </button>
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

// ----------------------------------------------------------------- Archive

// ----------------------------------------------------------------- Extract

interface ExtractProps {
  sources: string[];
  initialDest: string;
  initialFolder: boolean;
  onClose: () => void;
  onDone: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

export function ExtractDialog({
  sources,
  initialDest,
  initialFolder,
  onClose,
  onDone,
  onToast,
}: ExtractProps) {
  const { t, tn } = useI18n();
  const [dest, setDest] = useState(initialDest);
  const [folder, setFolder] = useState(initialFolder);
  const [phase, setPhase] = useState<'input' | 'running'>('input');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [conflict, setConflict] = useState<CopyConflictEvent | null>(null);
  const [applyAll, setApplyAll] = useState(false);
  const [error, setError] = useState('');
  const opIdRef = useRef(uid());
  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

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

  const title = t('op.extract.title');
  const verb = t('op.extract.verb');

  // Conflicts are resolved live while the extraction keeps running.
  useEffect(() => {
    return onCopyConflict((e) => {
      if (e.opId === opIdRef.current) {
        setConflict(e);
      }
    });
  }, []);

  const resolveConflict = (
    action: 'overwrite' | 'skip' | 'keepnewer' | 'rename' | 'cancel',
  ) => {
    setConflict(null);
    let choice: Parameters<typeof api.resolveCopyConflict>[1] = action;
    if (applyAll) {
      if (action === 'overwrite') choice = 'overwriteall';
      else if (action === 'skip') choice = 'skipall';
      else if (action === 'keepnewer') choice = 'keepnewerall';
    }
    void api.resolveCopyConflict(opIdRef.current, choice, '');
  };

  const run = async (mode: 'ask' | 'overwrite' | 'skip') => {
    if (!dest.trim()) {
      setError(t('dialog.enterDest'));
      return;
    }
    setConflict(null);
    setError('');
    setProgress(null);
    setPhase('running');
    const res = await api.extract({
      opId: opIdRef.current,
      sources,
      destDir: dest.trim(),
      mode,
      folder,
    });
    if (res.ok) {
      onToast(t('toast.opDone', { op: title }), 'info');
      onDone();
      onClose();
      return;
    }
    setPhase('input');
    if (res.canceled) {
      setError(t('dialog.canceled'));
    } else {
      setError(res.error ?? res.conflict ?? t('dialog.unknownError'));
    }
  };

  const cancel = () => {
    void api.cancel(opIdRef.current);
  };

  const pct =
    progress && progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : 0;

  return (
    <div className="modal-backdrop">
      <div
        ref={modalRef}
        className="modal"
        onKeyDown={(e) =>
          handleModalKeyDown(e, modalRef.current, { onClose, canClose: phase !== 'running' })
        }
      >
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
                } else if (e.key === 'Escape' && phase !== 'running') {
                  e.stopPropagation();
                  onClose();
                }
              }}
              spellCheck={false}
            />
          </label>

          <label className="check">
            <input
              type="checkbox"
              checked={folder}
              onChange={(e) => setFolder(e.target.checked)}
            />
            <span>{t('dialog.extractFolder')}</span>
          </label>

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

          {conflict ? (
            <div className="conflict-box">
              <AlertTriangle size={16} className="conflict-icon" />
              <div>
                <div>{t('dialog.fileExists')}</div>
                <div className="conflict-path">{conflict.path}</div>
                <div className="conflict-path dim">
                  {t('dialog.conflictSource')}: {formatSize(conflict.sourceSize)}
                  {conflict.sourceModTime ? ` · ${formatDate(conflict.sourceModTime)}` : ''}
                </div>
                <div className="conflict-path dim">
                  {t('dialog.conflictDest')}: {formatSize(conflict.destSize)}
                  {conflict.destModTime ? ` · ${formatDate(conflict.destModTime)}` : ''}
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={applyAll}
                    onChange={(e) => setApplyAll(e.target.checked)}
                  />
                  <span>{t('dialog.applyAll')}</span>
                </label>
              </div>
            </div>
          ) : null}

          {error ? <div className="modal-error">{error}</div> : null}
        </div>
        <footer className="modal-footer">
          {conflict ? (
            <>
              <button className="btn btn-primary" onClick={() => resolveConflict('overwrite')}>
                {t('dialog.overwrite')}
              </button>
              <button className="btn" onClick={() => resolveConflict('keepnewer')}>
                {t('dialog.keepNewer')}
              </button>
              <button className="btn" onClick={() => resolveConflict('rename')}>
                {t('dialog.rename')}
              </button>
              <button className="btn" onClick={() => resolveConflict('skip')}>
                {t('dialog.skip')}
              </button>
              <button className="btn" onClick={() => resolveConflict('cancel')}>
                {t('common.cancel')}
              </button>
            </>
          ) : phase === 'running' ? (
            <button className="btn" onClick={cancel}>
              {t('common.cancel')}
            </button>
          ) : (
            <>
              <button className="btn btn-primary" onClick={() => void run('ask')}>
                {verb}
              </button>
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

interface ArchiveProps {
  sources: string[];
  initialPath: string;
  onClose: () => void;
  onDone: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

export function ArchiveDialog({ sources, initialPath, onClose, onDone, onToast }: ArchiveProps) {
  const { t, tn } = useI18n();
  const [dest, setDest] = useState(initialPath);
  const [phase, setPhase] = useState<'input' | 'running'>('input');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [error, setError] = useState('');
  const opIdRef = useRef(uid());
  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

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

  const run = async (mode: 'ask' | 'overwrite') => {
    if (!dest.trim()) {
      setError(t('dialog.enterArchiveName'));
      return;
    }
    setConflict(null);
    setError('');
    setProgress(null);
    setPhase('running');
    const res = await api.archive({
      opId: opIdRef.current,
      sources,
      destPath: dest.trim(),
      mode,
    });
    if (res.ok) {
      onToast(t('toast.opDone', { op: t('op.archive.title') }), 'info');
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
      <div
        ref={modalRef}
        className="modal"
        onKeyDown={(e) => handleModalKeyDown(e, modalRef.current, { onClose })}
      >
        <header className="modal-header">
          <span>{t('op.archive.title')}</span>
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
            <FileArchive size={16} className="op-arrow" />
          </div>
          <label className="field">
            <span>{t('dialog.archivePath')}</span>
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
                <button className="btn btn-danger" onClick={() => void run('overwrite')}>
                  {t('dialog.overwriteAll')}
                </button>
              ) : (
                <button className="btn btn-primary" onClick={() => void run('ask')}>
                  {t('op.archive.verb')}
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
  type?: string;
  submitLabel: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}

export function PromptDialog({ title, label, defaultValue = '', type, submitLabel, onSubmit, onClose }: PromptProps) {
  const { t } = useI18n();
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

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
      <div
        ref={modalRef}
        className="modal"
        onKeyDown={(e) => handleModalKeyDown(e, modalRef.current, { onClose })}
      >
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
              type={type ?? 'text'}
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

// ---------------------------------------------------------------- Save as

interface SaveAsProps {
  title: string;
  label: string;
  defaultPath: string;
  /** Performs the save; returns an error message or "" on success. */
  onSave: (dest: string) => Promise<string>;
  onClose: () => void;
}

// SaveAsDialog exports the current viewer content to a real file. It is used
// both for editing real files ("Save as") and for exporting archive entries
// ("Save copy"), which otherwise cannot be written back into the archive.
export function SaveAsDialog({ title, label, defaultPath, onSave, onClose }: SaveAsProps) {
  const { t } = useI18n();
  const [dest, setDest] = useState(defaultPath);
  const [error, setError] = useState('');
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    input.focus();
    // Select the file name without the extension, like QuickRename does.
    const dot = defaultPath.lastIndexOf('.');
    const sep = Math.max(defaultPath.lastIndexOf('/'), defaultPath.lastIndexOf('\\'));
    if (dot > sep) {
      input.setSelectionRange(sep + 1, dot);
    } else {
      input.select();
    }
  }, [defaultPath]);

  const validate = (trimmed: string): boolean => {
    if (!trimmed) {
      setError(t('dialog.saveAs.empty'));
      return false;
    }
    if (isVirtualPath(trimmed)) {
      setError(t('dialog.saveAs.virtualDest'));
      return false;
    }
    return true;
  };

  const save = async (trimmed: string) => {
    setBusy(true);
    setError('');
    const err = await onSave(trimmed);
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    onClose();
  };

  const submit = async () => {
    const trimmed = dest.trim();
    if (!validate(trimmed)) {
      return;
    }
    if (!confirmOverwrite && (await api.exists(trimmed))) {
      setError('');
      setConfirmOverwrite(true);
      return;
    }
    await save(trimmed);
  };

  return (
    <div className="modal-backdrop">
      <div
        ref={modalRef}
        className="modal"
        onKeyDown={(e) => handleModalKeyDown(e, modalRef.current, { onClose })}
      >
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
              value={dest}
              onChange={(e) => {
                setDest(e.target.value);
                setConfirmOverwrite(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void submit();
                } else if (e.key === 'Escape') {
                  e.stopPropagation();
                  onClose();
                }
              }}
              spellCheck={false}
            />
          </label>
          {error ? <div className="modal-error">{error}</div> : null}
          {confirmOverwrite ? (
            <div className="conflict-box">
              <AlertTriangle size={16} className="conflict-icon" />
              <div>
                <div>{t('dialog.saveAs.overwrite')}</div>
                <div className="conflict-path">{dest.trim()}</div>
              </div>
            </div>
          ) : null}
        </div>
        <footer className="modal-footer">
          {confirmOverwrite ? (
            <button className="btn btn-primary" onClick={() => void save(dest.trim())} disabled={busy}>
              {t('dialog.overwrite')}
            </button>
          ) : (
            <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
              {t('common.save')}
            </button>
          )}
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
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState<{ path: string; error: string } | null>(null);
  const opIdRef = useRef(uid());
  const confirmRef = useRef<HTMLButtonElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Move focus into the dialog so keyboard navigation starts here rather
    // than on the panel behind the modal.
    confirmRef.current?.focus();
  }, []);

  useEffect(() => {
    return onProgress((p) => {
      if (p.opId === opIdRef.current) {
        setProgress(p);
      }
    });
  }, []);

  useEffect(() => {
    return onDeleteError((e) => {
      if (e.opId === opIdRef.current) {
        setFailed({ path: e.path, error: e.error });
      }
    });
  }, []);

  const decide = async (choice: 'skip' | 'skipall' | 'cancel') => {
    setFailed(null);
    await api.resolveDeleteError(opIdRef.current, choice);
  };

  const doDelete = async (useRecycle: boolean) => {
    setRunning(true);
    setError('');
    setFailed(null);
    setProgress(null);
    const res = await api.deletePaths({ opId: opIdRef.current, paths: targets, recycle: useRecycle });
    setRunning(false);
    setFailed(null);
    // Always resync the panels: a failed delete may still have removed
    // some items (e.g. a locked file stops the operation midway), so the
    // listing must reflect what actually remains.
    onDone();
    if (res.ok) {
      if (res.skipped && res.skipped.length > 0) {
        onToast(t('toast.deletedSkipped', { n: formatCount(res.skipped.length) }), 'info');
      } else {
        onToast(t('toast.deleted'), 'info');
      }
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

  const pct = (() => {
    if (!progress) {
      return 0;
    }
    if (progress.total > 0) {
      return Math.min(100, (progress.done / progress.total) * 100);
    }
    if (progress.totalFiles > 0) {
      return Math.min(100, (progress.files / progress.totalFiles) * 100);
    }
    return 0;
  })();

  return (
    <div className="modal-backdrop">
      <div
        ref={modalRef}
        className="modal"
        onKeyDown={(e) =>
          handleModalKeyDown(e, modalRef.current, { onClose, canClose: !running })
        }
      >
        <header className="modal-header">
          <span>{t('dialog.delete.title')}</span>
          <button className="icon-btn" onClick={onClose} disabled={running} title={t('common.close')}>
            <X size={15} />
          </button>
        </header>
        <div className="modal-body">
          {running ? (
            <div className="progress-box">
              <div className="progress-line">
                <Loader2 size={14} className="spin" />
                <span>{t('dialog.deleting')}</span>
              </div>
              <div className="progress-bar">
                <div className="progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <div className="progress-meta">
                <span>
                  {progress
                    ? t('dialog.filesProgress', {
                        done: formatCount(progress.files),
                        total: formatCount(progress.totalFiles),
                      })
                    : '…'}
                </span>
                <span>{progress?.total ? formatSize(progress.done) + ' / ' + formatSize(progress.total) : ''}</span>
              </div>
              {progress?.file ? <div className="progress-file">{progress.file}</div> : null}
              {failed ? (
                <div className="conflict-box">
                  <AlertTriangle size={16} className="conflict-icon" />
                  <div>
                    <div>{t('dialog.deleteSkipPrompt')}</div>
                    <div className="conflict-path">{failed.path}</div>
                    <div className="conflict-path dim">{failed.error}</div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            <>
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
                />
                <span>{t('dialog.toRecycle')}</span>
              </label>
              {!recycle ? <div className="danger-hint">{t('dialog.permanentHint')}</div> : null}
            </>
          )}
          {error ? <div className="modal-error">{error}</div> : null}
        </div>
        <footer className="modal-footer">
          {failed ? (
            <>
              <button className="btn btn-primary" onClick={() => void decide('skip')}>
                {t('dialog.skip')}
              </button>
              <button className="btn" onClick={() => void decide('skipall')}>
                {t('dialog.skipAll')}
              </button>
              <button className="btn" onClick={() => void decide('cancel')}>
                {t('common.cancel')}
              </button>
            </>
          ) : (
            <>
              <button
                ref={confirmRef}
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
            </>
          )}
        </footer>
      </div>
    </div>
  );
}

// -------------------------------------------------------- Delete from archive

interface ArchiveDeleteProps {
  /** Real path of the archive the entries are deleted from. */
  archive: string;
  /** Full virtual paths of the entries to delete. */
  targets: string[];
  onClose: () => void;
  onDone: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

// ArchiveDeleteDialog removes entries from an editable archive. The whole
// archive is rewritten; 7z/rar hosts are rejected by the backend as read-only.
export function ArchiveDeleteDialog({ archive, targets, onClose, onDone, onToast }: ArchiveDeleteProps) {
  const { t } = useI18n();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState('');
  const opIdRef = useRef(uid());
  const confirmRef = useRef<HTMLButtonElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    confirmRef.current?.focus();
  }, []);

  useEffect(() => {
    return onProgress((p) => {
      if (p.opId === opIdRef.current) {
        setProgress(p);
      }
    });
  }, []);

  const doDelete = async () => {
    setRunning(true);
    setError('');
    setProgress(null);
    const res = await api.archiveEdit({
      opId: opIdRef.current,
      archive,
      deletes: targets.map(innerPathOf),
      renames: [],
      newDirs: [],
      adds: [],
      mode: 'ask',
    });
    setRunning(false);
    // Always resync the panels: the archive may have been rewritten before
    // an error aborted the operation.
    onDone();
    if (res.ok) {
      onToast(t('toast.opDone', { op: t('op.archiveEdit.title') }), 'info');
      onClose();
      return;
    }
    setError(res.error ?? t('dialog.deleteFailed'));
  };

  const pct = (() => {
    if (!progress) {
      return 0;
    }
    if (progress.total > 0) {
      return Math.min(100, (progress.done / progress.total) * 100);
    }
    if (progress.totalFiles > 0) {
      return Math.min(100, (progress.files / progress.totalFiles) * 100);
    }
    return 0;
  })();

  const names = targets.map((p) => baseName(p));

  return (
    <div className="modal-backdrop">
      <div
        ref={modalRef}
        className="modal"
        onKeyDown={(e) =>
          handleModalKeyDown(e, modalRef.current, { onClose, canClose: !running })
        }
      >
        <header className="modal-header">
          <span>{t('dialog.archiveDelete.title')}</span>
          <button className="icon-btn" onClick={onClose} disabled={running} title={t('common.close')}>
            <X size={15} />
          </button>
        </header>
        <div className="modal-body">
          {running ? (
            <div className="progress-box">
              <div className="progress-line">
                <Loader2 size={14} className="spin" />
                <span>{t('dialog.deleting')}</span>
              </div>
              <div className="progress-bar">
                <div className="progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <div className="progress-meta">
                <span>
                  {progress
                    ? t('dialog.filesProgress', {
                        done: formatCount(progress.files),
                        total: formatCount(progress.totalFiles),
                      })
                    : '…'}
                </span>
                <span>{progress?.total ? formatSize(progress.done) + ' / ' + formatSize(progress.total) : ''}</span>
              </div>
              {progress?.file ? <div className="progress-file">{progress.file}</div> : null}
            </div>
          ) : (
            <>
              <div className="delete-list">
                {names.slice(0, 8).map((n) => (
                  <div key={n} className="delete-item">
                    {n}
                  </div>
                ))}
                {names.length > 8 ? (
                  <div className="delete-item dim">{t('dialog.andMore', { n: formatCount(names.length - 8) })}</div>
                ) : null}
              </div>
              <div className="danger-hint">{t('dialog.archiveDelete.hint', { name: baseName(archive) })}</div>
            </>
          )}
          {error ? <div className="modal-error">{error}</div> : null}
        </div>
        <footer className="modal-footer">
          <button
            ref={confirmRef}
            className="btn btn-danger"
            disabled={running}
            onClick={() => void doDelete()}
          >
            {running ? t('dialog.deleting') : t('dialog.archiveDelete.confirm')}
          </button>
          <button className="btn" onClick={onClose} disabled={running}>
            {t('common.cancel')}
          </button>
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------- Add into archive

interface ArchiveAddProps {
  op: 'copy' | 'move';
  /** Real path of the archive the sources are added to. */
  archive: string;
  /** Inner directory the sources are added under ("" is the archive root). */
  destDir: string;
  /** Full (possibly virtual) paths of the sources, for display and planning. */
  sources: string[];
  /** Cleanup after a successful move: removes the originals. */
  afterMove?: () => Promise<void>;
  onClose: () => void;
  onDone: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

// ArchiveAddDialog copies (or moves, with afterMove cleanup) sources into a
// directory inside an editable archive. Conflicts on existing entries are
// resolved like archive creation: overwrite, skip or cancel.
export function ArchiveAddDialog({
  op,
  archive,
  destDir,
  sources,
  afterMove,
  onClose,
  onDone,
  onToast,
}: ArchiveAddProps) {
  const { t, tn } = useI18n();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [error, setError] = useState('');
  const opIdRef = useRef(uid());
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return onProgress((p) => {
      if (p.opId === opIdRef.current) {
        setProgress(p);
      }
    });
  }, []);

  const run = async (mode: 'ask' | 'overwrite' | 'skip') => {
    setRunning(true);
    setError('');
    setConflict(null);
    setProgress(null);
    const res = await api.archiveEdit({
      opId: opIdRef.current,
      archive,
      deletes: [],
      renames: [],
      newDirs: [],
      adds: sources.map((source) => ({ source, destDir })),
      mode,
    });
    setRunning(false);
    if (res.ok) {
      if (op === 'move' && afterMove) {
        await afterMove();
      }
      onToast(
        t('toast.opDone', { op: op === 'move' ? t('op.move.title') : t('op.copy.title') }),
        'info',
      );
      onDone();
      onClose();
      return;
    }
    if (res.conflict) {
      setConflict(res.conflict);
      return;
    }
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
  const title = op === 'copy' ? t('op.copy.title') : t('op.move.title');
  const verb = op === 'copy' ? t('op.copy.verb') : t('op.move.verb');

  return (
    <div className="modal-backdrop">
      <div
        ref={modalRef}
        className="modal"
        onKeyDown={(e) => handleModalKeyDown(e, modalRef.current, { onClose, canClose: !running })}
      >
        <header className="modal-header">
          <span>{title}</span>
          <button className="icon-btn" onClick={onClose} disabled={running} title={t('common.close')}>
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
            <FileArchive size={16} className="op-arrow" />
          </div>
          <label className="field">
            <span>{t('dialog.archiveAdd.dest')}</span>
            <input
              value={destDir ? `${archive}\\${destDir.replace(/\//g, '\\')}` : archive}
              readOnly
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

          {running ? (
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
          {running ? (
            <button className="btn" onClick={cancel}>
              {t('common.cancel')}
            </button>
          ) : (
            <>
              {conflict ? (
                <button className="btn btn-primary" onClick={() => void run('overwrite')}>
                  {t('dialog.overwrite')}
                </button>
              ) : (
                <button className="btn btn-primary" onClick={() => void run('ask')}>
                  {verb}
                </button>
              )}
              {conflict ? (
                <button className="btn" onClick={() => void run('skip')}>
                  {t('dialog.skip')}
                </button>
              ) : null}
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

// --------------------------------------------------------------- Password

interface PasswordProps {
  /** Archive file name to show in the prompt. */
  name: string;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}

// PasswordDialog answers an archive password prompt (7z/rar): the blocked
// backend operation resumes once a password is submitted or is cancelled.
export function PasswordDialog({ name, onSubmit, onCancel }: PasswordProps) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = () => {
    if (!value) {
      return; // an empty answer means cancel
    }
    onSubmit(value);
  };

  return (
    <div className="modal-backdrop">
      <div
        ref={modalRef}
        className="modal"
        onKeyDown={(e) => handleModalKeyDown(e, modalRef.current, { onClose: onCancel })}
      >
        <header className="modal-header">
          <span>{t('dialog.password.title')}</span>
        </header>
        <div className="modal-body">
          <label className="field">
            <span>{t('dialog.password.label', { name })}</span>
            <input
              ref={inputRef}
              type="password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submit();
                } else if (e.key === 'Escape') {
                  e.stopPropagation();
                  onCancel();
                }
              }}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
        </div>
        <footer className="modal-footer">
          <button className="btn btn-primary" onClick={submit} disabled={!value}>
            {t('common.ok')}
          </button>
          <button className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        </footer>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- Bulk rename

export interface BulkRenameEntry {
  name: string;
  path: string;
}

interface BulkRenameProps {
  entries: BulkRenameEntry[];
  onClose: () => void;
  onDone: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

// splitName breaks "report.tar.gz" into base "report.tar" and ext "gz" so a
// mask that omits {ext} does not silently drop a compound extension's tail.
function splitName(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) {
    return { base: name, ext: '' };
  }
  return { base: name.slice(0, dot), ext: name.slice(dot + 1) };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// applyReplace performs a literal (non-regex) find/replace. The replacement is
// inserted verbatim, so "$" and "\\" in it are not treated specially.
function applyReplace(name: string, search: string, repl: string, caseSensitive: boolean): string {
  if (!search) {
    return name;
  }
  const re = new RegExp(escapeRegExp(search), caseSensitive ? 'g' : 'gi');
  return name.replace(re, () => repl);
}

interface NameOptions {
  search: string;
  repl: string;
  caseSensitive: boolean;
  mask: string;
  start: number;
  digits: number;
}

function makeName(original: string, index: number, o: NameOptions): string {
  const { base, ext } = splitName(original);
  if (o.mask.trim()) {
    const counter = String(o.start + index).padStart(Math.max(0, o.digits), '0');
    return o.mask
      .replace(/\{name\}/gi, base)
      .replace(/\{ext\}/gi, ext)
      .replace(/\{n\}/gi, counter);
  }
  return applyReplace(original, o.search, o.repl, o.caseSensitive);
}

export function BulkRenameDialog({ entries, onClose, onDone, onToast }: BulkRenameProps) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [repl, setRepl] = useState('');
  const [mask, setMask] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [start, setStart] = useState(1);
  const [digits, setDigits] = useState(2);
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);

  const dir = parentOf(entries[0]?.path ?? '') ?? '';

  const opts: NameOptions = { search, repl, caseSensitive, mask, start, digits };
  const rows = entries.map((entry, i) => ({ entry, newName: makeName(entry.name, i, opts) }));

  // A name is invalid when it is empty, contains a path separator, or is
  // produced by more than one entry (a duplicate would make the batch fail).
  const counts = new Map<string, number>();
  for (const r of rows) {
    const key = r.newName.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const invalid = new Set<string>();
  for (const r of rows) {
    const key = r.newName.toLowerCase();
    if (!r.newName.trim() || /[\\/]/.test(r.newName) || (counts.get(key) ?? 0) > 1) {
      invalid.add(key);
    }
  }

  const changed = rows.filter((r) => r.newName !== r.entry.name);
  const canApply = changed.length > 0 && invalid.size === 0 && !running;

  const apply = async () => {
    if (!canApply) {
      return;
    }
    setRunning(true);
    setError('');
    const pairs = changed.map((r) => ({ old: r.entry.path, new: joinPath(dir, r.newName) }));
    const res = await api.renameBatch(pairs);
    setRunning(false);
    if (!res.ok) {
      setError(res.error ?? t('toast.renameFailed'));
      return;
    }
    onToast(t('toast.renamed', { n: formatCount(pairs.length) }), 'info');
    onDone();
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void apply();
    }
  };

  return (
    <div className="modal-backdrop">
      <div
        ref={modalRef}
        className="modal modal-wide"
        onKeyDown={(e) =>
          handleModalKeyDown(e, modalRef.current, { onClose, canClose: !running })
        }
      >
        <header className="modal-header">
          <span>{t('dialog.bulkRename.title')}</span>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <X size={15} />
          </button>
        </header>
        <div className="modal-body" onKeyDown={onKeyDown}>
          <div className="rename-grid">
            <label className="field">
              <span>{t('dialog.bulkRename.find')}</span>
              <input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} spellCheck={false} />
            </label>
            <label className="field">
              <span>{t('dialog.bulkRename.replace')}</span>
              <input value={repl} onChange={(e) => setRepl(e.target.value)} spellCheck={false} />
            </label>
          </div>

          <label className="field">
            <span>{t('dialog.bulkRename.mask')}</span>
            <input
              value={mask}
              onChange={(e) => setMask(e.target.value)}
              placeholder="{name}_{n}.{ext}"
              spellCheck={false}
            />
          </label>
          <div className="rename-mask-hint">{t('dialog.bulkRename.maskHint')}</div>

          <div className="rename-options">
            <label className="check">
              <input
                type="checkbox"
                checked={caseSensitive}
                onChange={(e) => setCaseSensitive(e.target.checked)}
              />
              <span>{t('dialog.bulkRename.caseSensitive')}</span>
            </label>
            <label className="field field-inline">
              <span>{t('dialog.bulkRename.start')}</span>
              <input
                type="number"
                min={0}
                value={start}
                onChange={(e) => setStart(Math.max(0, Number(e.target.value) || 0))}
              />
            </label>
            <label className="field field-inline">
              <span>{t('dialog.bulkRename.digits')}</span>
              <input
                type="number"
                min={0}
                max={8}
                value={digits}
                onChange={(e) => setDigits(Math.min(8, Math.max(0, Number(e.target.value) || 0)))}
              />
            </label>
          </div>

          <div className="rename-list">
            {changed.length === 0 ? (
              <div className="rename-empty">{t('dialog.bulkRename.noChanges')}</div>
            ) : (
              changed.slice(0, 300).map((r) => {
                const bad = invalid.has(r.newName.toLowerCase());
                return (
                  <div key={r.entry.path} className={`rename-row${bad ? ' rename-row-bad' : ''}`}>
                    <span className="rename-old" title={r.entry.name}>
                      {r.entry.name}
                    </span>
                    <ArrowRight size={12} className="rename-arrow" />
                    <span className="rename-new" title={r.newName}>
                      {r.newName}
                    </span>
                  </div>
                );
              })
            )}
            {changed.length > 300 ? (
              <div className="rename-empty">{t('dialog.andMore', { n: formatCount(changed.length - 300) })}</div>
            ) : null}
          </div>

          {invalid.size > 0 ? <div className="modal-error">{t('dialog.bulkRename.invalid')}</div> : null}
          {error ? <div className="modal-error">{error}</div> : null}
        </div>
        <footer className="modal-footer">
          <button className="btn btn-primary" onClick={() => void apply()} disabled={!canApply}>
            {running ? t('dialog.running') : t('dialog.bulkRename.apply', { n: formatCount(changed.length) })}
          </button>
          <button className="btn" onClick={onClose} disabled={running}>
            {t('common.cancel')}
          </button>
        </footer>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Properties

interface PropertiesProps {
  path: string;
  onClose: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

export function PropertiesDialog({ path, onClose, onToast }: PropertiesProps) {
  const { t, tn } = useI18n();
  const [info, setInfo] = useState<PathInfo | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setInfo(null);
    setError('');
    api
      .stat(path)
      .then((res) => {
        if (!alive) {
          return;
        }
        setInfo(res);
        if (res.error) {
          setError(res.error);
        }
      })
      .catch((e: unknown) => {
        if (alive) {
          setError(String(e));
        }
      });
    return () => {
      alive = false;
    };
  }, [path]);

  const copyPath = async () => {
    const ok = await copyText(path);
    onToast(
      ok ? t('toast.copied', { n: formatCount(1) }) : t('toast.copyFailed'),
      ok ? 'info' : 'error',
    );
  };

  const type = info
    ? info.isDir
      ? t('props.typeFolder')
      : info.isArchive
        ? t('props.typeArchive')
        : t('props.typeFile')
    : '';

  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = modalRef.current?.querySelector<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    el?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) =>
    handleModalKeyDown(e, modalRef.current, { onClose });

  return (
    <div className="modal-backdrop">
      <div ref={modalRef} className="modal modal-wide" onKeyDown={handleKeyDown}>
        <header className="modal-header">
          <span>{t('dialog.properties.title')}</span>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <X size={15} />
          </button>
        </header>
        <div className="modal-body">
          {error ? <div className="modal-error">{error}</div> : null}
          {!info && !error ? (
            <div className="props-loading">
              <Loader2 size={14} className="spin" />
              <span>{t('props.calculating')}</span>
            </div>
          ) : null}
          {info ? (
            <div className="props-grid">
              <span className="props-key">{t('props.type')}</span>
              <span className="props-val">{type}</span>

              <span className="props-key">{t('props.path')}</span>
              <span className="props-val props-path" title={info.path}>
                {info.path}
              </span>

              <span className="props-key">{t('props.size')}</span>
              <span className="props-val">{formatSize(info.size)}</span>

              {info.isDir ? (
                <>
                  <span className="props-key">{t('props.contents')}</span>
                  <span className="props-val">
                    {t('props.contentsValue', {
                      folders: tn('panel.folders', info.folders),
                      files: tn('panel.files', info.files),
                    })}
                  </span>
                </>
              ) : null}

              {info.modTime ? (
                <>
                  <span className="props-key">{t('props.modified')}</span>
                  <span className="props-val">{formatDate(info.modTime)}</span>
                </>
              ) : null}

              {info.attributes ? (
                <>
                  <span className="props-key">{t('props.attributes')}</span>
                  <span className="props-val">{info.attributes}</span>
                </>
              ) : info.mode ? (
                <>
                  <span className="props-key">{t('props.permissions')}</span>
                  <span className="props-val">{info.mode}</span>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
        <footer className="modal-footer">
          <button className="btn" onClick={() => void copyPath()}>
            <Copy size={13} />
            {t('cmd.copyPath')}
          </button>
          <button className="btn btn-primary" onClick={onClose}>
            {t('common.close')}
          </button>
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Network locations

interface NetworkProps {
  locations: NetLocation[];
  onClose: () => void;
  /** Persisted after the backend was told about the new set. */
  onSave: (locations: NetLocation[]) => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

const NET_KINDS: NetLocation['kind'][] = ['sftp', 'ftp', 'webdav', 'smb'];

const DEFAULT_PORTS: Record<NetLocation['kind'], number> = {
  sftp: 22,
  ftp: 21,
  webdav: 80,
  smb: 445,
  mtp: 0,
};

function emptyLocation(): NetLocation {
  return { id: uid(), name: '', kind: 'sftp', host: '', port: 0, user: '', secret: '', keyPath: '', path: '', secure: false };
}

// NetworkDialog manages the saved network locations (SFTP/FTP/WebDAV/SMB):
// add, edit, delete, test. Locations carry the credentials; paths like
// "sftp://host/dir" resolve against them by scheme and host.
export function NetworkDialog({ locations, onClose, onSave, onToast }: NetworkProps) {
  const { t } = useI18n();
  const [items, setItems] = useState<NetLocation[]>(() => locations.map((l) => ({ ...l })));
  const [selectedId, setSelectedId] = useState<string | null>(locations[0]?.id ?? null);
  const [testing, setTesting] = useState(false);
  const [testOk, setTestOk] = useState(false);
  const [error, setError] = useState('');
  const modalRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = modalRef.current?.querySelector<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    el?.focus();
  }, []);

  const selected = items.find((l) => l.id === selectedId) ?? null;

  const patch = (patchObj: Partial<NetLocation>) => {
    setTestOk(false);
    setError('');
    if (!selected) {
      return;
    }
    setItems((prev) => prev.map((l) => (l.id === selected.id ? { ...l, ...patchObj } : l)));
  };

  const add = () => {
    const loc = emptyLocation();
    setItems((prev) => [...prev, loc]);
    setSelectedId(loc.id);
    setTestOk(false);
    setError('');
  };

  const remove = () => {
    if (!selected) {
      return;
    }
    setItems((prev) => prev.filter((l) => l.id !== selected.id));
    setSelectedId((prevId) => {
      if (prevId !== selected.id) {
        return prevId;
      }
      const rest = items.filter((l) => l.id !== selected.id);
      return rest[0]?.id ?? null;
    });
    setTestOk(false);
    setError('');
  };

  const test = async () => {
    if (!selected) {
      return;
    }
    setTesting(true);
    setTestOk(false);
    setError('');
    const err = await api.netTest(selected);
    setTesting(false);
    if (err) {
      setError(err);
    } else {
      setTestOk(true);
    }
  };

  const save = () => {
    const clean = items
      .filter((l) => l.host.trim())
      .map((l) => ({
        ...l,
        name: l.name.trim() || l.host.trim(),
        host: l.host.trim(),
        port: l.port || 0,
        path: (l.path ?? '').trim(),
        user: (l.user ?? '').trim(),
        secret: l.secret ?? '',
        keyPath: (l.keyPath ?? '').trim(),
        secure: l.secure ?? false,
      }));
    const dup = clean.some((l, i) =>
      clean.some(
        (o, j) =>
          j !== i &&
          o.kind === l.kind &&
          o.host.toLowerCase() === l.host.toLowerCase() &&
          (o.port || DEFAULT_PORTS[o.kind]) === (l.port || DEFAULT_PORTS[l.kind]),
      ),
    );
    if (dup) {
      setError(t('net.duplicate'));
      return;
    }
    onSave(clean);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) =>
    handleModalKeyDown(e, modalRef.current, { onClose });

  return (
    <div className="modal-backdrop">
      <div ref={modalRef} className="modal modal-wide" onKeyDown={handleKeyDown}>
        <header className="modal-header">
          <span>
            <Globe size={14} /> {t('net.title')}
          </span>
          <button className="icon-btn" onClick={onClose} title={t('common.close')}>
            <X size={15} />
          </button>
        </header>
        <div className="modal-body net-body">
          <div className="net-list" ref={listRef}>
            {items.length === 0 ? <div className="popup-empty">{t('net.empty')}</div> : null}
            {items.map((l) => (
              <div
                key={l.id}
                className={`popup-item${l.id === selectedId ? ' popup-item-active' : ''}`}
                onClick={() => {
                  setSelectedId(l.id);
                  setTestOk(false);
                  setError('');
                }}
              >
                <span className="popup-item-label">{l.name || l.host || t('net.newLocation')}</span>
                <span className="popup-item-path">
                  {l.kind}://{l.host || '…'}
                </span>
                <button
                  className="icon-btn popup-remove"
                  title={t('net.remove')}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedId((prevId) => {
                      if (prevId !== l.id) {
                        return prevId;
                      }
                      const rest = items.filter((o) => o.id !== l.id);
                      return rest[0]?.id ?? null;
                    });
                    setItems((prev) => prev.filter((o) => o.id !== l.id));
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
            <button className="btn net-add" onClick={add}>
              {t('net.add')}
            </button>
          </div>

          {selected ? (
            <div className="net-form">
              <label className="field">
                <span>{t('net.kind')}</span>
                <select value={selected.kind} onChange={(e) => patch({ kind: e.target.value as NetLocation['kind'] })}>
                  {NET_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{t('net.name')}</span>
                <input value={selected.name} onChange={(e) => patch({ name: e.target.value })} spellCheck={false} />
              </label>
              <label className="field">
                <span>{t('net.host')}</span>
                <input
                  value={selected.host}
                  onChange={(e) => patch({ host: e.target.value })}
                  placeholder="nas.lan"
                  spellCheck={false}
                />
              </label>
              <label className="field">
                <span>{t('net.port')}</span>
                <input
                  type="number"
                  min={0}
                  max={65535}
                  value={selected.port || ''}
                  placeholder={String(DEFAULT_PORTS[selected.kind])}
                  onChange={(e) => patch({ port: parseInt(e.target.value, 10) || 0 })}
                />
              </label>
              <label className="field">
                <span>{t('net.user')}</span>
                <input value={selected.user ?? ''} onChange={(e) => patch({ user: e.target.value })} spellCheck={false} />
              </label>
              <label className="field">
                <span>{t('net.secret')}</span>
                <input
                  type="password"
                  value={selected.secret ?? ''}
                  onChange={(e) => patch({ secret: e.target.value })}
                  spellCheck={false}
                />
              </label>
              {selected.kind === 'sftp' ? (
                <label className="field">
                  <span>{t('net.keyPath')}</span>
                  <input
                    value={selected.keyPath ?? ''}
                    onChange={(e) => patch({ keyPath: e.target.value })}
                    placeholder="C:\Users\me\.ssh\id_rsa"
                    spellCheck={false}
                  />
                </label>
              ) : null}
              <label className="field">
                <span>{t('net.path')}</span>
                <input
                  value={selected.path ?? ''}
                  onChange={(e) => patch({ path: e.target.value })}
                  placeholder={selected.kind === 'smb' ? '/share/folder' : '/home/user'}
                  spellCheck={false}
                />
              </label>
              {selected.kind === 'ftp' || selected.kind === 'webdav' ? (
                <label className="field-check">
                  <input
                    type="checkbox"
                    checked={selected.secure ?? false}
                    onChange={(e) => patch({ secure: e.target.checked })}
                  />
                  <span>{selected.kind === 'ftp' ? t('net.secureFtp') : t('net.secureDav')}</span>
                </label>
              ) : null}
              {error ? <div className="modal-error">{error}</div> : null}
              {testOk ? <div className="net-test-ok">{t('net.testOk')}</div> : null}
            </div>
          ) : (
            <div className="net-form">
              <div className="popup-empty">{t('net.selectOrAdd')}</div>
            </div>
          )}
        </div>
        <footer className="modal-footer">
          <button className="btn" disabled={!selected || testing} onClick={() => void test()}>
            {testing ? <Loader2 size={13} className="spin" /> : <Plug size={13} />}
            {t('net.test')}
          </button>
          <button className="btn btn-primary" onClick={save}>
            {t('common.save')}
          </button>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </footer>
      </div>
    </div>
  );
}
