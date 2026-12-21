// OpsQueue renders the operation queue: a docked panel listing every queued,
// running and finished operation with per-op progress, pause/resume/cancel
// controls, and the prompt modal (conflict or locked file) of the running
// operation. Only one operation runs at a time, so a single prompt slot is
// enough.

import React, { useState, useEffect } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eraser,
  FileArchive,
  Pause,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { handleModalKeyDown } from '../hooks/modalKeys';
import { useOpsStore } from '../store/opsStore';
import type { OpPrompt } from '../store/opsStore';
import type { QueuedOp } from '../types';
import { baseName, formatCount, formatDate, formatSize } from '../utils';

const KIND_ICON = {
  copy: Copy,
  move: ArrowRight,
  delete: Trash2,
  extract: FileArchive,
  archive: FileArchive,
  archiveEdit: FileArchive,
} as const;

function kindTitleKey(kind: QueuedOp['kind']):
  | 'op.copy.title'
  | 'op.move.title'
  | 'dialog.delete.title'
  | 'op.extract.title'
  | 'op.archive.title'
  | 'op.archiveEdit.title' {
  switch (kind) {
    case 'copy':
      return 'op.copy.title';
    case 'move':
      return 'op.move.title';
    case 'delete':
      return 'dialog.delete.title';
    case 'extract':
      return 'op.extract.title';
    case 'archive':
      return 'op.archive.title';
    default:
      return 'op.archiveEdit.title';
  }
}

function stateLabelKey(op: QueuedOp, paused: boolean):
  | 'ops.paused'
  | 'ops.running'
  | 'ops.queued'
  | 'ops.done'
  | 'ops.canceled'
  | 'ops.conflict'
  | 'ops.error' {
  if (op.state === 'running') {
    return paused ? 'ops.paused' : 'ops.running';
  }
  switch (op.state) {
    case 'queued':
      return 'ops.queued';
    case 'done':
      return 'ops.done';
    case 'canceled':
      return 'ops.canceled';
    case 'conflict':
      return 'ops.conflict';
    default:
      return 'ops.error';
  }
}

function OpRow({ op }: { op: QueuedOp }) {
  const { t, tn } = useI18n();
  const progress = useOpsStore((s) => s.progress[op.opId]);
  const Icon = KIND_ICON[op.kind] ?? Copy;
  const running = op.state === 'running';
  const paused = Boolean(running && progress?.paused);
  const pct = progress && progress.total > 0
    ? Math.min(100, (progress.done / progress.total) * 100)
    : 0;
  const showBar = running || paused;

  return (
    <div className={`op-card${op.state === 'error' ? ' op-card-error' : ''}`}>
      <div className="op-card-line">
        <Icon size={13} className="op-card-icon" />
        <span className="op-card-title">{t(kindTitleKey(op.kind))}</span>
        <span className="op-card-name">
          {op.count === 1 && op.source
            ? baseName(op.source)
            : tn('dialog.objects', op.count)}
        </span>
        {op.dest ? (
          <>
            <ArrowRight size={12} className="op-arrow" />
            <span className="op-card-name">{op.dest}</span>
          </>
        ) : null}
        <span className={`op-state op-state-${op.state}${paused ? ' op-state-paused' : ''}`}>
          {t(stateLabelKey(op, paused))}
        </span>
        <span className="op-card-actions">
          {running ? (
            <>
              <button
                className="icon-btn"
                title={paused ? t('ops.resume') : t('ops.pause')}
                onClick={() => {
                  void (paused ? api.resumeOp(op.opId) : api.pauseOp(op.opId));
                }}
              >
                {paused ? <Play size={13} /> : <Pause size={13} />}
              </button>
              <button
                className="icon-btn"
                title={t('common.cancel')}
                onClick={() => void api.cancelOp(op.opId)}
              >
                <X size={13} />
              </button>
            </>
          ) : op.state === 'queued' ? (
            <button
              className="icon-btn"
              title={t('common.cancel')}
              onClick={() => void api.cancelOp(op.opId)}
            >
              <X size={13} />
            </button>
          ) : op.state === 'conflict' ? (
            <>
              <button
                className="btn btn-primary op-card-btn"
                onClick={() => void api.retryOp(op.opId, 'overwrite')}
              >
                {t('dialog.overwrite')}
              </button>
              <button
                className="icon-btn"
                title={t('common.cancel')}
                onClick={() => void api.cancelOp(op.opId)}
              >
                <X size={13} />
              </button>
            </>
          ) : (
            <button
              className="icon-btn"
              title={t('ops.remove')}
              onClick={() => void api.removeOp(op.opId)}
            >
              <Check size={13} />
            </button>
          )}
        </span>
      </div>
      {showBar ? (
        <div className="op-card-progress">
          <div className={`progress-bar${paused ? ' progress-bar-paused' : ''}`}>
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="progress-meta">
            <span>
              {progress
                ? `${formatSize(progress.done)} / ${formatSize(progress.total)}`
                : '…'}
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
      {op.state === 'error' && op.result?.error ? (
        <div className="op-card-error-text">{op.result.error}</div>
      ) : null}
      {op.state === 'done' && op.result?.skipped?.length ? (
        <div className="op-card-error-text dim">
          {t('ops.skippedCount', { n: formatCount(op.result.skipped.length) })}
        </div>
      ) : null}
      {op.state === 'conflict' && op.result?.conflict ? (
        <div className="op-card-error-text">{op.result.conflict}</div>
      ) : null}
    </div>
  );
}

// OpPromptModal resolves the blocking prompt of the running operation. The
// backend parks the operation until one of the buttons answers it.
function OpPromptModal({ prompt, onDone }: { prompt: OpPrompt; onDone: () => void }) {
  const { t } = useI18n();
  const [applyAll, setApplyAll] = useState(false);
  const modalRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    const modal = modalRef.current;
    if (!modal) return;
    const list = Array.from(
      modal.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    const focusTarget = list.find((el) => el.tagName === 'BUTTON') ?? list[0];
    focusTarget?.focus();
    // Re-run for every prompt, not just when the op changes: consecutive errors
    // of the same delete/copy op share an opId but replace the modal's content.
  }, [prompt]);

  if (prompt.kind === 'conflict') {
    const e = prompt.event;
    const decide = (
      action: 'overwrite' | 'skip' | 'keepnewer' | 'rename' | 'cancel',
    ) => {
      let choice: Parameters<typeof api.resolveCopyConflict>[1] = action;
      if (applyAll) {
        if (action === 'overwrite') choice = 'overwriteall';
        else if (action === 'skip') choice = 'skipall';
        else if (action === 'keepnewer') choice = 'keepnewerall';
      }
      void api.resolveCopyConflict(e.opId, choice, '');
      onDone();
    };
    return (
      <div className="modal-backdrop">
        <div
          ref={modalRef}
          className="modal"
          onKeyDown={(ev) => handleModalKeyDown(ev, modalRef.current, { onClose: () => decide('cancel') })}
        >
          <header className="modal-header">
            <span>{t('dialog.fileExists')}</span>
          </header>
          <div className="modal-body">
            <div className="conflict-box">
              <AlertTriangle size={16} className="conflict-icon" />
              <div>
                <div className="conflict-path">{e.path}</div>
                <div className="conflict-path dim">
                  {t('dialog.conflictSource')}: {formatSize(e.sourceSize)}
                  {e.sourceModTime ? ` · ${formatDate(e.sourceModTime)}` : ''}
                </div>
                <div className="conflict-path dim">
                  {t('dialog.conflictDest')}: {formatSize(e.destSize)}
                  {e.destModTime ? ` · ${formatDate(e.destModTime)}` : ''}
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={applyAll}
                    onChange={(ev) => setApplyAll(ev.target.checked)}
                  />
                  <span>{t('dialog.applyAll')}</span>
                </label>
              </div>
            </div>
          </div>
          <footer className="modal-footer">
            <button className="btn btn-primary" onClick={() => decide('overwrite')}>
              {t('dialog.overwrite')}
            </button>
            <button className="btn" onClick={() => decide('keepnewer')}>
              {t('dialog.keepNewer')}
            </button>
            <button className="btn" onClick={() => decide('rename')}>
              {t('dialog.rename')}
            </button>
            <button className="btn" onClick={() => decide('skip')}>
              {t('dialog.skip')}
            </button>
            <button className="btn" onClick={() => decide('cancel')}>
              {t('common.cancel')}
            </button>
          </footer>
        </div>
      </div>
    );
  }

  const e = prompt.event;
  const isDelete = prompt.kind === 'deleteError';
  const decide = (choice: 'skip' | 'skipall' | 'cancel') => {
    void (isDelete ? api.resolveDeleteError(e.opId, choice) : api.resolveCopyError(e.opId, choice));
    onDone();
  };
  return (
    <div className="modal-backdrop">
      <div
        ref={modalRef}
        className="modal"
        onKeyDown={(ev) => handleModalKeyDown(ev, modalRef.current, { onClose: () => decide('cancel') })}
      >
        <header className="modal-header">
          <span>
            {isDelete
              ? t('dialog.deleteSkipPrompt')
              : prompt.kind === 'copyError' && prompt.event.op === 'move'
                ? t('dialog.moveSkipPrompt')
                : t('dialog.copySkipPrompt')}
          </span>
        </header>
        <div className="modal-body">
          <div className="conflict-box">
            <AlertTriangle size={16} className="conflict-icon" />
            <div>
              <div className="conflict-path">{e.path}</div>
              <div className="conflict-path dim">{e.error}</div>
            </div>
          </div>
        </div>
        <footer className="modal-footer">
          <button className="btn btn-primary" onClick={() => decide('skip')}>
            {t('dialog.skip')}
          </button>
          <button className="btn" onClick={() => decide('skipall')}>
            {t('dialog.skipAll')}
          </button>
          <button className="btn" onClick={() => decide('cancel')}>
            {t('common.cancel')}
          </button>
        </footer>
      </div>
    </div>
  );
}

export default function OpsQueue() {
  const { t } = useI18n();
  const ops = useOpsStore((s) => s.ops);
  const prompt = useOpsStore((s) => s.prompt);
  const setPrompt = useOpsStore((s) => s.setPrompt);
  const [collapsed, setCollapsed] = useState(false);
  if (ops.length === 0 && !prompt) {
    return null;
  }
  const finished = ops.filter((o) => o.state !== 'queued' && o.state !== 'running').length;

  return (
    <>
      {ops.length > 0 ? (
        <div className="ops-queue">
          <div className="ops-queue-head">
            <span className="ops-queue-title">
              {t('ops.title')}
              {finished > 0 ? ` · ${finished}` : ''}
            </span>
            {finished > 0 ? (
              <button
                className="icon-btn"
                title={t('ops.clear')}
                onClick={() => void api.clearFinishedOps()}
              >
                <Eraser size={13} />
              </button>
            ) : null}
            <button
              className="icon-btn"
              title={collapsed ? t('ops.expand') : t('ops.collapse')}
              onClick={() => setCollapsed((c) => !c)}
            >
              {collapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          </div>
          {!collapsed ? (
            <div className="ops-queue-list">
              {ops.map((op) => (
                <OpRow key={op.opId} op={op} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {prompt ? <OpPromptModal prompt={prompt} onDone={() => setPrompt(null)} /> : null}
    </>
  );
}
