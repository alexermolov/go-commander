// useFsWatch keeps the backend directory watcher pointed at the two panels'
// current directories so any change on disk — a completed, cancelled or partial
// copy/move/delete, an archive edit, a terminal command or an external edit —
// refreshes the affected panel without a manual F2. The backend debounces
// bursts of events, so a large copy refreshes once it settles.
//
// It reads the panels and the refresh action from the session store, so App no
// longer has to derive the watched directories or pass the refresh handler in.

import { useEffect } from 'react';
import { api, isWails, onFsChanged } from '../api';
import { useSessionStore } from '../store/sessionStore';
import { activeTabOf } from '../lib/panelState';
import { pathKey } from '../utils';

export function useFsWatch(): void {
  // Subscribe to just the two paths (strings) instead of the whole panels
  // object, so cursor/selection changes do not re-render App.
  const left = useSessionStore((s) => activeTabOf(s.panels.left)?.path ?? '');
  const right = useSessionStore((s) => activeTabOf(s.panels.right)?.path ?? '');

  useEffect(() => {
    if (!isWails()) {
      return;
    }
    void api.watch([left, right].filter(Boolean));
  }, [left, right]);

  useEffect(() => {
    if (!isWails()) {
      return;
    }
    return onFsChanged((dir) => {
      const st = useSessionStore.getState();
      const l = activeTabOf(st.panels.left)?.path ?? '';
      const r = activeTabOf(st.panels.right)?.path ?? '';
      const key = pathKey(dir);
      if (key === pathKey(l)) {
        void st.refresh('left');
      }
      if (key === pathKey(r)) {
        void st.refresh('right');
      }
    });
  }, []);
}
