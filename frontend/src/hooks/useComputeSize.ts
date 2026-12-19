// useComputeSize calculates the total size of the active tab's selection (or of
// the cursor entry) on the backend and stores the result on the tab. The tab
// shows a spinner while the calculation runs; errors surface as toasts.

import { useCallback } from 'react';
import { api } from '../api';
import { useSessionStore } from '../store/sessionStore';
import type { Side, TabState } from '../types';
import { activeTabOf, rowsFor } from '../lib/panelState';
import { joinPath } from '../utils';

export type PanelMutator = (side: Side, fn: (tab: TabState) => TabState) => void;

export interface ComputeSizeOptions {
  addToast: (text: string, kind?: 'info' | 'error') => void;
}

export interface SizeCalculator {
  computeSize: (side: Side, allSelected: boolean) => void;
}

export function useComputeSize({ addToast }: ComputeSizeOptions): SizeCalculator {
  const mutate = useSessionStore((s) => s.mutate);
  const computeSize = useCallback(
    (s: Side, allSelected: boolean) => {
      // Read the panels imperatively so this hook does not re-render App when
      // the session changes.
      const panels = useSessionStore.getState().panels;
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      const paths =
        allSelected && t.selected.length > 0
          ? t.selected.map((n) => joinPath(t.path, n))
          : (() => {
              const row = rowsFor(panels[s])[t.cursor];
              return row?.entry ? [joinPath(t.path, row.entry.name)] : [];
            })();
      if (paths.length === 0) {
        return;
      }
      mutate(s, (tab) => ({ ...tab, computing: true, sizeInfo: null }));
      api
        .size(paths)
        .then((res) => {
          mutate(s, (tab) =>
            tab.id === t.id
              ? { ...tab, computing: false, sizeInfo: res.error ? null : res }
              : tab,
          );
          if (res.error) {
            addToast(res.error, 'error');
          }
        })
        .catch((e: unknown) => {
          mutate(s, (tab) =>
            tab.id === t.id ? { ...tab, computing: false } : tab,
          );
          addToast(String(e), 'error');
        });
    },
    [mutate, addToast],
  );

  return { computeSize };
}
