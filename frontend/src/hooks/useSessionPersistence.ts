// useSessionPersistence saves the config (bookmarks, network locations and the
// dual-panel session) to the backend. Writes are debounced while the app runs,
// and a best-effort flush on window close makes sure anything within the
// debounce window is not lost.
//
// The workspace (bookmarks, locations, boot flag) and the session both come
// from stores, so the hook no longer needs the caller to pass them in.

import { useEffect, useRef } from 'react';
import { api, isWails } from '../api';
import { useSessionStore } from '../store/sessionStore';
import { useWorkspaceStore } from '../store/workspaceStore';
import { buildSession } from '../lib/panelState';

const SAVE_DEBOUNCE_MS = 700;

export function useSessionPersistence(): void {
  const panels = useSessionStore((s) => s.panels);
  const bookmarks = useWorkspaceStore((s) => s.bookmarks);
  const locations = useWorkspaceStore((s) => s.locations);
  const booted = useWorkspaceStore((s) => s.booted);
  const saveTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!booted || !isWails()) {
      return;
    }
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void api
        .saveConfig({ bookmarks, locations, session: buildSession(panels) })
        .catch(() => undefined);
    }, SAVE_DEBOUNCE_MS);
  }, [bookmarks, locations, panels, booted]);

  // Keep the latest state reachable for the flush on close.
  const latestRef = useRef({ bookmarks, locations, panels, booted });
  latestRef.current = { bookmarks, locations, panels, booted };

  useEffect(() => {
    if (!isWails()) {
      return;
    }
    const flush = () => {
      const latest = latestRef.current;
      if (!latest.booted) {
        return;
      }
      window.clearTimeout(saveTimer.current);
      void api
        .saveConfig({
          bookmarks: latest.bookmarks,
          locations: latest.locations,
          session: buildSession(latest.panels),
        })
        .catch(() => undefined);
    };
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, []);
}
