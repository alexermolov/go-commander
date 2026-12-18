// usePanelNavigation owns the dual-panel session state and the navigation
// primitives shared across the app: loading a directory into a tab, moving the
// cursor, history, tabs, filters and revealing a file in the active panel.

import { useCallback, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { api } from '../api';
import type { PanelState, Side, SortKey, TabState } from '../types';
import { baseName, parentOf, sortEntries } from '../utils';
import { activeTabOf, makePanel, makeTab, rowsFor, updateTabIn } from '../lib/panelState';

export interface LoadOptions {
  push?: boolean;
  histIndex?: number;
  showHidden?: boolean;
  focusName?: string;
}

export interface PanelNavigation {
  panels: Record<Side, PanelState>;
  setPanels: Dispatch<SetStateAction<Record<Side, PanelState>>>;
  side: Side;
  setSide: Dispatch<SetStateAction<Side>>;
  tab: TabState;
  otherSide: Side;
  otherTab: TabState | undefined;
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

export function usePanelNavigation(): PanelNavigation {
  const [panels, setPanels] = useState<Record<Side, PanelState>>({
    left: makePanel('C:\\'),
    right: makePanel('C:\\'),
  });
  const [side, setSide] = useState<Side>('left');

  const panelsRef = useRef(panels);
  panelsRef.current = panels;

  const load = useCallback(
    async (
      s: Side,
      tabId: string,
      path: string,
      opts: LoadOptions = {},
    ): Promise<void> => {
      const pushing = opts.push !== false;
      const sh =
        opts.showHidden ??
        panelsRef.current[s].tabs.find((t) => t.id === tabId)?.showHidden ??
        false;
      setPanels((prev) => ({
        ...prev,
        [s]: updateTabIn(prev[s], tabId, (t) => ({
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
      }));
      try {
        const res = await api.list(path, sh);
        setPanels((prev) => ({
          ...prev,
          [s]: updateTabIn(prev[s], tabId, (t) => {
            if (t.path !== path) {
              return t;
            }
            const entries = res.entries ?? [];
            const parentRow = parentOf(path) ? 1 : 0;
            const count = parentRow + entries.length;
            const remembered = t.cursorMem[path];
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
        }));
      } catch (err) {
        setPanels((prev) => ({
          ...prev,
          [s]: updateTabIn(prev[s], tabId, (t) => ({
            ...t,
            loading: false,
            computing: false,
            error: String(err),
          })),
        }));
      }
    },
    [],
  );

  const tab = activeTabOf(panels[side])!;
  const otherSide: Side = side === 'left' ? 'right' : 'left';
  const otherTab = activeTabOf(panels[otherSide]);

  const mutate = useCallback((s: Side, fn: (t: TabState) => TabState) => {
    setPanels((prev) => ({
      ...prev,
      [s]: updateTabIn(prev[s], prev[s].tabs[prev[s].active].id, fn),
    }));
  }, []);

  const setCursor = useCallback(
    (s: Side, index: number) => mutate(s, (t) => ({ ...t, cursor: index })),
    [mutate],
  );

  const moveCursor = useCallback(
    (s: Side, delta: number) => {
      const rows = rowsFor(panels[s]);
      if (rows.length === 0) {
        return;
      }
      const current = activeTabOf(panels[s])!.cursor;
      const next = Math.max(0, Math.min(rows.length - 1, current + delta));
      mutate(s, (t) => ({ ...t, cursor: next }));
    },
    [mutate, panels],
  );

  const goTo = useCallback(
    (s: Side, path: string) => {
      const t = activeTabOf(panels[s]);
      if (t) {
        void load(s, t.id, path);
      }
    },
    [load, panels],
  );

  // revealFile navigates the active panel to the file's folder and puts the
  // cursor on the file (used by the finder).
  const revealFile = useCallback(
    async (filePath: string) => {
      const dir = parentOf(filePath) ?? filePath;
      const t = activeTabOf(panels[side]);
      if (!t) {
        return;
      }
      const tabId = t.id;
      await load(side, tabId, dir);
      setPanels((prev) => ({
        ...prev,
        [side]: updateTabIn(prev[side], tabId, (tab) => {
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
      }));
    },
    [load, panels, side],
  );

  const goUp = useCallback(
    (s: Side) => {
      const t = activeTabOf(panels[s]);
      const p = t ? parentOf(t.path) : null;
      if (t && p) {
        void load(s, t.id, p);
      }
    },
    [load, panels],
  );

  const refresh = useCallback(
    (s: Side, focusName?: string): Promise<void> => {
      const t = activeTabOf(panels[s]);
      if (t) {
        return load(s, t.id, t.path, { push: false, focusName });
      }
      return Promise.resolve();
    },
    [load, panels],
  );

  const refreshBoth = useCallback(async () => {
    await refresh('left');
    await refresh('right');
  }, [refresh]);

  const historyGo = useCallback(
    (s: Side, delta: number) => {
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      const ni = t.histIndex + delta;
      if (ni < 0 || ni >= t.history.length) {
        return;
      }
      void load(s, t.id, t.history[ni], { push: false, histIndex: ni });
    },
    [load, panels],
  );

  const toggleHidden = useCallback(
    (s: Side) => {
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      const next = !t.showHidden;
      setPanels((prev) => ({
        ...prev,
        [s]: updateTabIn(prev[s], t.id, (tab) => ({ ...tab, showHidden: next })),
      }));
      void load(s, t.id, t.path, { push: false, showHidden: next });
    },
    [load, panels],
  );

  const newTab = useCallback(
    (s: Side) => {
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      const nt = makeTab(t.path);
      setPanels((prev) => ({
        ...prev,
        [s]: { tabs: [...prev[s].tabs, nt], active: prev[s].tabs.length },
      }));
      void load(s, nt.id, nt.path, { push: false });
    },
    [load, panels],
  );

  const closeTab = useCallback((s: Side) => {
    setPanels((prev) => {
      const panel = prev[s];
      if (panel.tabs.length <= 1) {
        return prev;
      }
      const idx = panel.active;
      const remaining = panel.tabs.filter((_, i) => i !== idx);
      return {
        ...prev,
        [s]: { tabs: remaining, active: Math.min(idx, remaining.length - 1) },
      };
    });
  }, []);

  const selectTab = useCallback((s: Side, index: number) => {
    setPanels((prev) => ({ ...prev, [s]: { ...prev[s], active: index } }));
  }, []);

  const cycleTab = useCallback((s: Side, delta: number) => {
    setPanels((prev) => {
      const p = prev[s];
      const next = (p.active + delta + p.tabs.length) % p.tabs.length;
      return { ...prev, [s]: { ...p, active: next } };
    });
  }, []);

  const sortBy = useCallback(
    (s: Side, key: SortKey) =>
      mutate(s, (t) => ({
        ...t,
        sort: t.sort.key === key ? { key, dir: t.sort.dir === 1 ? -1 : 1 } : { key, dir: 1 },
        cursor: 0,
      })),
    [mutate],
  );

  const setFilter = useCallback(
    (s: Side, value: string) =>
      mutate(s, (t) => ({ ...t, filter: value, cursor: parentOf(t.path) ? 1 : 0 })),
    [mutate],
  );

  return {
    panels,
    setPanels,
    side,
    setSide,
    tab,
    otherSide,
    otherTab,
    mutate,
    setCursor,
    moveCursor,
    load,
    goTo,
    goUp,
    refresh,
    refreshBoth,
    historyGo,
    revealFile,
    toggleHidden,
    newTab,
    closeTab,
    selectTab,
    cycleTab,
    sortBy,
    setFilter,
  };
}
