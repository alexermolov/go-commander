// The dual-panel session as a global Zustand store: the two panels (each a set
// of tabs) and the active side, plus the navigation primitives shared across
// the app — loading a directory into a tab, moving the cursor, history, tabs,
// filters and revealing a file. Ported from the former usePanelNavigation hook
// so navigation state lives in a store instead of App's component state.
//
// Actions read the current state through get() rather than closing over a
// render snapshot, so they stay correct when called from plain callbacks.

import { create } from 'zustand';
import type { Dispatch, SetStateAction } from 'react';
import { api } from '../api';
import type { PanelState, Side, SortKey, TabState } from '../types';
import { baseName, parentOf, sortEntries } from '../utils';
import { makePanel, makeTab, rowsFor, updateTabIn } from '../lib/panelState';

export interface LoadOptions {
  push?: boolean;
  histIndex?: number;
  showHidden?: boolean;
  focusName?: string;
}

interface SessionState {
  panels: Record<Side, PanelState>;
  side: Side;
  setPanels: Dispatch<SetStateAction<Record<Side, PanelState>>>;
  setSide: Dispatch<SetStateAction<Side>>;
  mutate: (s: Side, fn: (t: TabState) => TabState) => void;
  setCursor: (s: Side, index: number) => void;
  moveCursor: (s: Side, delta: number) => void;
  load: (s: Side, tabId: string, path: string, opts?: LoadOptions) => Promise<void>;
  goTo: (s: Side, path: string) => void;
  goUp: (s: Side) => void;
  refresh: (s: Side, focusName?: string) => Promise<void>;
  refreshBoth: () => Promise<void>;
  historyGo: (s: Side, delta: number) => void;
  revealFile: (filePath: string) => Promise<void>;
  toggleHidden: (s: Side) => void;
  newTab: (s: Side) => void;
  closeTab: (s: Side) => void;
  selectTab: (s: Side, index: number) => void;
  cycleTab: (s: Side, delta: number) => void;
  sortBy: (s: Side, key: SortKey) => void;
  setFilter: (s: Side, value: string) => void;
}

// resolve applies a value-or-updater input against the current value, matching
// the Dispatch<SetStateAction<T>> contract used by the old hook's setters.
function resolve<T>(next: SetStateAction<T>, cur: T): T {
  return typeof next === 'function' ? (next as (c: T) => T)(cur) : next;
}

export const useSessionStore = create<SessionState>((set, get) => ({
  panels: {
    left: makePanel('C:\\'),
    right: makePanel('C:\\'),
  },
  side: 'left',

  setPanels: (next) => set((s) => ({ panels: resolve(next, s.panels) })),
  setSide: (next) => set((s) => ({ side: resolve(next, s.side) })),

  mutate: (s, fn) =>
    set((prev) => ({
      panels: {
        ...prev.panels,
        [s]: updateTabIn(
          prev.panels[s],
          prev.panels[s].tabs[prev.panels[s].active].id,
          fn,
        ),
      },
    })),

  setCursor: (s, index) =>
    get().mutate(s, (t) => ({ ...t, cursor: index })),

  moveCursor: (s, delta) => {
    const rows = rowsFor(get().panels[s]);
    if (rows.length === 0) {
      return;
    }
    const current = get().panels[s].tabs[get().panels[s].active].cursor;
    const next = Math.max(0, Math.min(rows.length - 1, current + delta));
    get().mutate(s, (t) => ({ ...t, cursor: next }));
  },

  load: async (s, tabId, path, opts = {}) => {
    const pushing = opts.push !== false;
    const sh =
      opts.showHidden ??
      get().panels[s].tabs.find((t) => t.id === tabId)?.showHidden ??
      false;
    set((prev) => ({
      panels: {
        ...prev.panels,
        [s]: updateTabIn(prev.panels[s], tabId, (t) => ({
          ...t,
          path,
          loading: true,
          error: '',
          filter: '',
          selected: [],
          computing: false,
          sizeInfo: null,
          cursorMem: { ...t.cursorMem, [t.path]: t.cursor },
          history: pushing ? [...t.history.slice(0, t.histIndex + 1), path] : t.history,
          histIndex: pushing
            ? t.history.slice(0, t.histIndex + 1).length
            : opts.histIndex ?? t.histIndex,
        })),
      },
    }));
    try {
      const res = await api.list(path, sh);
      set((prev) => ({
        panels: {
          ...prev.panels,
          [s]: updateTabIn(prev.panels[s], tabId, (t) => {
            if (t.path !== path) {
              return t;
            }
            const entries = res.entries ?? [];
            const parentRow = parentOf(path) ? 1 : 0;
            const count = parentRow + entries.length;
            // A remembered cursor position is only restored when reloading the
            // same location (refresh, history, session boot). Fresh navigation
            // into a folder (push) always starts on the first row.
            const remembered = pushing ? undefined : t.cursorMem[path];
            const maxIndex = Math.max(0, count - 1);
            let nextCursor =
              remembered !== undefined
                ? Math.max(0, Math.min(remembered, maxIndex))
                : Math.min(parentRow, maxIndex);
            if (opts.focusName) {
              const sorted = sortEntries(entries, t.sort.key, t.sort.dir);
              const idx = sorted.findIndex((e) => e.name === opts.focusName);
              if (idx >= 0) {
                nextCursor = idx + parentRow;
              }
            }
            return {
              ...t,
              entries,
              error: res.error ?? '',
              loading: false,
              cursor: nextCursor,
            };
          }),
        },
      }));
    } catch (err) {
      set((prev) => ({
        panels: {
          ...prev.panels,
          [s]: updateTabIn(prev.panels[s], tabId, (t) => ({
            ...t,
            loading: false,
            computing: false,
            error: String(err),
          })),
        },
      }));
    }
  },

  goTo: (s, path) => {
    const t = get().panels[s].tabs[get().panels[s].active];
    if (t) {
      void get().load(s, t.id, path);
    }
  },

  goUp: (s) => {
    const t = get().panels[s].tabs[get().panels[s].active];
    const p = t ? parentOf(t.path) : null;
    if (t && p) {
      void get().load(s, t.id, p);
    }
  },

  refresh: (s, focusName) => {
    const t = get().panels[s].tabs[get().panels[s].active];
    if (t) {
      return get().load(s, t.id, t.path, { push: false, focusName });
    }
    return Promise.resolve();
  },

  refreshBoth: async () => {
    await get().refresh('left');
    await get().refresh('right');
  },

  historyGo: (s, delta) => {
    const t = get().panels[s].tabs[get().panels[s].active];
    if (!t) {
      return;
    }
    const ni = t.histIndex + delta;
    if (ni < 0 || ni >= t.history.length) {
      return;
    }
    void get().load(s, t.id, t.history[ni], { push: false, histIndex: ni });
  },

  revealFile: async (filePath) => {
    const dir = parentOf(filePath) ?? filePath;
    const side = get().side;
    const t = get().panels[side].tabs[get().panels[side].active];
    if (!t) {
      return;
    }
    const tabId = t.id;
    await get().load(side, tabId, dir);
    set((prev) => ({
      panels: {
        ...prev.panels,
        [side]: updateTabIn(prev.panels[side], tabId, (tab) => {
          if (tab.path !== dir) {
            return tab;
          }
          const parentRow = parentOf(dir) ? 1 : 0;
          const sorted = sortEntries(tab.entries, tab.sort.key, tab.sort.dir);
          const name = baseName(filePath);
          const idx = sorted.findIndex((e) => e.name === name);
          return {
            ...tab,
            cursor: idx >= 0 ? idx + parentRow : tab.cursor,
            selected: idx >= 0 ? [name] : tab.selected,
          };
        }),
      },
    }));
  },

  toggleHidden: (s) => {
    const t = get().panels[s].tabs[get().panels[s].active];
    if (!t) {
      return;
    }
    const next = !t.showHidden;
    set((prev) => ({
      panels: {
        ...prev.panels,
        [s]: updateTabIn(prev.panels[s], t.id, (tab) => ({ ...tab, showHidden: next })),
      },
    }));
    void get().load(s, t.id, t.path, { push: false, showHidden: next });
  },

  newTab: (s) => {
    const t = get().panels[s].tabs[get().panels[s].active];
    if (!t) {
      return;
    }
    const nt = makeTab(t.path);
    set((prev) => ({
      panels: {
        ...prev.panels,
        [s]: { tabs: [...prev.panels[s].tabs, nt], active: prev.panels[s].tabs.length },
      },
    }));
    void get().load(s, nt.id, nt.path, { push: false });
  },

  closeTab: (s) =>
    set((prev) => {
      const panel = prev.panels[s];
      if (panel.tabs.length <= 1) {
        return prev;
      }
      const idx = panel.active;
      const remaining = panel.tabs.filter((_, i) => i !== idx);
      return {
        panels: {
          ...prev.panels,
          [s]: { tabs: remaining, active: Math.min(idx, remaining.length - 1) },
        },
      };
    }),

  selectTab: (s, index) =>
    set((prev) => ({
      panels: { ...prev.panels, [s]: { ...prev.panels[s], active: index } },
    })),

  cycleTab: (s, delta) =>
    set((prev) => {
      const p = prev.panels[s];
      const next = (p.active + delta + p.tabs.length) % p.tabs.length;
      return { panels: { ...prev.panels, [s]: { ...p, active: next } } };
    }),

  sortBy: (s, key) =>
    get().mutate(s, (t) => ({
      ...t,
      sort: t.sort.key === key ? { key, dir: t.sort.dir === 1 ? -1 : 1 } : { key, dir: 1 },
      cursor: 0,
    })),

  setFilter: (s, value) =>
    get().mutate(s, (t) => ({ ...t, filter: value, cursor: parentOf(t.path) ? 1 : 0 })),
}));
