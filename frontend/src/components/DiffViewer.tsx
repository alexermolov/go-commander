import { useEffect, useRef, useState } from 'react';
import { X, FileDiff } from 'lucide-react';
import { diffLines } from 'diff';
import type { DiffState } from '../types';
import { useI18n } from '../i18n';
import { api } from '../api';

interface Props {
  state: DiffState;
  onClose: () => void;
}

interface DiffLine {
  text: string;
  type: 'added' | 'removed' | 'unchanged';
}

export default function DiffViewer({ state, onClose }: Props) {
  const { t } = useI18n();
  const [lines, setLines] = useState<DiffLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [leftRes, rightRes] = await Promise.all([
          api.read(state.left.path, 8 << 20),
          api.read(state.right.path, 8 << 20),
        ]);
        if (cancelled) return;
        if (leftRes.kind !== 'text' || rightRes.kind !== 'text') {
          setError(t('toast.diffBinary'));
          setLoading(false);
          return;
        }
        const changes = diffLines(leftRes.content, rightRes.content);
        const result: DiffLine[] = [];
        changes.forEach((part) => {
          const type = part.added ? 'added' : part.removed ? 'removed' : 'unchanged';
          const partLines = part.value.split('\n');
          partLines.forEach((line, idx) => {
            if (idx === partLines.length - 1 && line === '') return;
            result.push({ text: line, type });
          });
        });
        setLines(result);
        setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setError((e as Error).message);
          setLoading(false);
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [state, t]);

  const viewerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    viewerRef.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div ref={viewerRef} className="viewer" onKeyDown={handleKeyDown} tabIndex={-1}>
      <header className="viewer-header">
        <div className="viewer-title">
          <span className="viewer-name">
            <FileDiff size={14} style={{ marginRight: 6, verticalAlign: 'middle', opacity: 0.8 }} />
            {state.left.name} ↔ {state.right.name}
          </span>
          <span className="viewer-path" title={`${state.left.path} ↔ ${state.right.path}`}>
            {state.left.path} ↔ {state.right.path}
          </span>
        </div>
        <div className="viewer-actions">
          <button className="icon-btn" onClick={onClose} title={t('viewer.close')}>
            <X size={15} />
          </button>
        </div>
      </header>

      <div className="viewer-body diff-body" ref={bodyRef}>
        {error ? <div className="viewer-error">{error}</div> : null}
        {loading ? <div className="viewer-loading">{t('viewer.loading')}</div> : null}
        {!loading && !error && lines ? (
          <div className="diff-content">
            {lines.map((line, i) => (
              <div key={i} className={`diff-line diff-${line.type}`}>
                <span className="diff-marker">
                  {line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ' '}
                </span>
                <span className="diff-text">{line.text || ' '}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <footer className="viewer-footer">
        {!loading && !error && lines ? (
          <span className="viewer-hint">
            {lines.filter((l) => l.type === 'removed').length} removed,{' '}
            {lines.filter((l) => l.type === 'added').length} added,{' '}
            {lines.filter((l) => l.type === 'unchanged').length} unchanged
          </span>
        ) : null}
      </footer>
    </div>
  );
}
