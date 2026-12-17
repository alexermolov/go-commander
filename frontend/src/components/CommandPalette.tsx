import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Command as CommandIcon, Search } from 'lucide-react';
import { useI18n } from '../i18n';

// The palette is a generic list of actions. App builds the concrete command list
// (it owns the handlers and i18n labels) and hands it over here; this component
// only deals with filtering, keyboard navigation and styling.

export interface Command {
  id: string;
  label: string;
  /** Optional secondary text shown dimmed after the label. */
  hint?: string;
  /** Optional shortcut badge, e.g. "F7" or "Ctrl+T". */
  shortcut?: string;
  icon?: React.ReactNode;
  /** Group heading; commands are shown under the first of their contiguous run. */
  group?: string;
  /** Extra words that should match the query but are not displayed. */
  keywords?: string;
  action: () => void;
}

interface CommandPaletteProps {
  commands: Command[];
  onClose: () => void;
}

// A command matches when every whitespace-separated query token appears
// somewhere in its searchable text. This keeps matching predictable while still
// allowing multi-word queries like "copy file".
function matchesCommand(cmd: Command, tokens: string[]): boolean {
  if (tokens.length === 0) {
    return true;
  }
  const haystack = `${cmd.label} ${cmd.hint ?? ''} ${cmd.group ?? ''} ${cmd.keywords ?? ''}`.toLowerCase();
  return tokens.every((tok) => haystack.includes(tok));
}

const RUNS_STORAGE_KEY = 'command-palette-runs';

function loadRuns(): Record<string, number> {
  try {
    const raw = localStorage.getItem(RUNS_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return {};
}

function saveRuns(runs: Record<string, number>) {
  try {
    localStorage.setItem(RUNS_STORAGE_KEY, JSON.stringify(runs));
  } catch {}
}

export function CommandPalette({ commands, onClose }: CommandPaletteProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const runsRef = useRef<Record<string, number>>(loadRuns());

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matched = commands.filter((c) => matchesCommand(c, tokens));
    if (tokens.length === 0) {
      const runs = runsRef.current;
      return [...matched].sort((a, b) => (runs[b.id] ?? 0) - (runs[a.id] ?? 0));
    }
    return matched;
  }, [commands, query]);

  // Focus the search box on mount and reset the highlight whenever the query
  // changes so the top result is always the one Enter will run.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setActive(0);
  }, [query]);

  // Keep the highlighted row visible as the user moves through the list.
  useEffect(() => {
    const row = listRef.current?.querySelectorAll<HTMLElement>('.palette-item')[active];
    row?.scrollIntoView({ block: 'nearest' });
  }, [active, filtered.length]);

  const run = (cmd: Command) => {
    runsRef.current[cmd.id] = (runsRef.current[cmd.id] ?? 0) + 1;
    saveRuns(runsRef.current);
    onClose();
    cmd.action();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, filtered.length - 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
      return;
    }
    if (e.key === 'Home') {
      e.preventDefault();
      setActive(0);
      return;
    }
    if (e.key === 'End') {
      e.preventDefault();
      setActive(Math.max(filtered.length - 1, 0));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const cmd = filtered[active];
      if (cmd) {
        run(cmd);
      }
    }
  };

  return (
    <div
      className="modal-backdrop palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="palette" role="dialog" aria-modal="true">
        <div className="palette-search">
          <Search size={15} className="palette-search-icon" />
          <input
            ref={inputRef}
            className="palette-input"
            value={query}
            placeholder={t('palette.placeholder')}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <div className="palette-list" ref={listRef}>
          {filtered.length === 0 ? <div className="popup-empty">{t('palette.empty')}</div> : null}
          {filtered.map((cmd, i) => {
            const prev = filtered[i - 1];
            const showGroup = Boolean(cmd.group) && (!prev || prev.group !== cmd.group);
            return (
              <React.Fragment key={cmd.id}>
                {showGroup ? <div className="palette-group">{cmd.group}</div> : null}
                <div
                  className={`palette-item${i === active ? ' palette-item-active' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    run(cmd);
                  }}
                  title={cmd.hint}
                >
                  <span className="palette-item-icon">{cmd.icon ?? <CommandIcon size={14} />}</span>
                  <span className="palette-item-label">{cmd.label}</span>
                  {cmd.hint ? <span className="palette-item-hint">{cmd.hint}</span> : null}
                  {cmd.shortcut ? <kbd className="palette-item-kbd">{cmd.shortcut}</kbd> : null}
                </div>
              </React.Fragment>
            );
          })}
        </div>
        <footer className="palette-footer">
          <span className="popup-hint">{t('palette.hint')}</span>
        </footer>
      </div>
    </div>
  );
}
