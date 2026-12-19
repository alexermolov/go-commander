import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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

// A diff line is a single fixed-height row: .diff-line uses font-size 12px and
// unitless line-height 1.6 with white-space: pre (no wrapping), so every row is
// exactly 12 * 1.6 px tall regardless of the font metrics. Windowing relies on
// this to map a scroll offset to a row index.
const ROW_HEIGHT = 19.2;
// .diff-body has `padding: 8px 0`, so the first row starts 8px below the top.
const BODY_PAD = 8;
const OVERSCAN = 12;

export default function DiffViewer({ state, onClose }: Props) {
  const { t } = useI18n();
  const [lines, setLines] = useState<DiffLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const bodyRef = useRef<HTMLDivElement>(null);

  // Windowing: render only the rows intersecting the viewport (plus overscan),
  // so a diff of tens of thousands of lines does not create that many DOM nodes.
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const rafRef = useRef(0);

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

  // Reset the scroll position whenever a new result is shown, so switching
  // diffs never leaves a stale offset over a shorter list.
  useEffect(() => {
    const body = bodyRef.current;
    if (body) {
      body.scrollTop = 0;
    }
    setScrollTop(0);
  }, [lines]);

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

  const onScroll = useCallback(() => {
    const body = bodyRef.current;
    if (!body || rafRef.current) {
      return;
    }
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      setScrollTop(body.scrollTop);
    });
  }, []);

  useEffect(
    () => () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
      }
    },
    [],
  );

  const total = lines?.length ?? 0;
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

  // Counts for the footer, computed in one pass instead of three filters.
  const stats = useMemo(() => {
    if (!lines) {
      return null;
    }
    let removed = 0;
    let added = 0;
    let unchanged = 0;
    for (const line of lines) {
      if (line.type === 'removed') removed++;
      else if (line.type === 'added') added++;
      else unchanged++;
    }
    return { removed, added, unchanged };
  }, [lines]);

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

      <div className="viewer-body diff-body" ref={bodyRef} onScroll={onScroll}>
        {error ? <div className="viewer-error">{error}</div> : null}
        {loading ? <div className="viewer-loading">{t('viewer.loading')}</div> : null}
        {!loading && !error && lines ? (
          <div className="diff-content">
            {topSpacer > 0 ? <div style={{ height: topSpacer }} aria-hidden /> : null}
            {lines.slice(first, last).map((line, i) => {
              const index = first + i;
              return (
                <div
                  key={index}
                  className={`diff-line diff-${line.type}`}
                  style={{ height: ROW_HEIGHT }}
                >
                  <span className="diff-marker">
                    {line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ' '}
                  </span>
                  <span className="diff-text">{line.text || ' '}</span>
                </div>
              );
            })}
            {bottomSpacer > 0 ? <div style={{ height: bottomSpacer }} aria-hidden /> : null}
          </div>
        ) : null}
      </div>

      <footer className="viewer-footer">
        {stats ? (
          <span className="viewer-hint">
            {stats.removed} removed, {stats.added} added, {stats.unchanged} unchanged
          </span>
        ) : null}
      </footer>
    </div>
  );
}
