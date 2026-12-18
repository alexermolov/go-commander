// useFsWatch keeps the backend directory watcher pointed at the two panels'
// current directories so any change on disk — a completed, cancelled or partial
// copy/move/delete, an archive edit, a terminal command or an external edit —
// refreshes the affected panel without a manual F2. The backend debounces
// bursts of events, so a large copy refreshes once it settles.

import { useEffect, useRef } from 'react';
import { api, isWails, onFsChanged } from '../api';
import type { Side } from '../types';
import { pathKey } from '../utils';

export interface FsWatchDirs {
  left: string;
  right: string;
}

export function useFsWatch(
  dirs: FsWatchDirs,
  refresh: (s: Side) => Promise<unknown> | void,
): void {
  const watchDirsRef = useRef(dirs);
  watchDirsRef.current = dirs;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (!isWails()) {
      return;
    }
    void api.watch([dirs.left, dirs.right].filter(Boolean));
  }, [dirs.left, dirs.right]);

  useEffect(() => {
    if (!isWails()) {
      return;
    }
    return onFsChanged((dir) => {
      const key = pathKey(dir);
      const current = watchDirsRef.current;
      if (key === pathKey(current.left)) {
        void refreshRef.current('left');
      }
      if (key === pathKey(current.right)) {
        void refreshRef.current('right');
      }
    });
  }, []);
}
