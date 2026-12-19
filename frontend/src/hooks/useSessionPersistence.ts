// useSessionPersistence saves the config (bookmarks, network locations and the
// dual-panel session) to the backend. Writes are debounced while the app runs,
// and a best-effort flush on window close makes sure anything within the
// debounce window is not lost.
//
// The workspace (bookmarks, locations, boot flag) and the session both come
// from stores. The session is observed through a store subscription rather than
// a selector so that cursor moves and other session updates schedule a save
// without re-rendering App.

import { useCallback, useEffect, useRef } from 'react';
import { api, isWails } from '../api';
import { useSessionStore } from '../store/sessionStore';
import { useWorkspaceStore } from '../store/workspaceStore';
import { buildSession } from '../lib/panelState';

const SAVE_DEBOUNCE_MS = 700;

export function useSessionPersistence(): void {
  const bookmarks = useWorkspaceStore((s) => s.bookmarks);
  const locations = useWorkspaceStore((s) => s.locations);
  const booted = useWorkspaceStore((s) => s.booted);
  const saveTimer = useRef<number | undefined>(undefined);

  const scheduleSave = useCallback(() => {
    if (!isWails() || !useWorkspaceStore.getState().booted) {
      return;
    }
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      const ws = useWorkspaceStore.getState();
      void api
        .saveConfig({
          bookmarks: ws.bookmarks,
          locations: ws.locations,
          session: buildSession(useSessionStore.getState().panels),
        })
        .catch(() => undefined);
    }, SAVE_DEBOUNCE_MS);
  }, []);

  // Workspace changes (bookmarks, locations, boot) re-render this hook and
  // reschedule the save.
  useEffect(() => {
    if (booted) {
      scheduleSave();
    }
  }, [bookmarks, locations, booted, scheduleSave]);

  // Session changes are observed without a selector subscription, so they never
  // re-render App; only the debounced save runs.
  useEffect(
    () =>
      useSessionStore.subscribe((state, prev) => {
        if (state.panels !== prev.panels) {
          scheduleSave();
        }
      }),
    [scheduleSave],
  );

  // Best-effort flush when the window closes.
  useEffect(() => {
    if (!isWails()) {
      return;
    }
    const flush = () => {
      const ws = useWorkspaceStore.getState();
      if (!ws.booted) {
        return;
      }
      window.clearTimeout(saveTimer.current);
      void api
        .saveConfig({
          bookmarks: ws.bookmarks,
          locations: ws.locations,
          session: buildSession(useSessionStore.getState().panels),
        })
        .catch(() => undefined);
    };
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, []);
}
