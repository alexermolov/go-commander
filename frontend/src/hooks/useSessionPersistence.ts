// useSessionPersistence saves the config (bookmarks, network locations and the
// dual-panel session) to the backend. Writes are debounced while the app runs,
// and a best-effort flush on window close makes sure anything within the
// debounce window is not lost.

import { useEffect, useRef } from 'react';
import { api, isWails } from '../api';
import { useSessionStore } from '../store/sessionStore';
import { buildSession } from '../lib/panelState';
import type { Bookmark, NetLocation } from '../types';

const SAVE_DEBOUNCE_MS = 700;

export interface SessionPersistenceState {
  bookmarks: Bookmark[];
  locations: NetLocation[];
  booted: boolean;
}

export function useSessionPersistence({
  bookmarks,
  locations,
  booted,
}: SessionPersistenceState): void {
  const panels = useSessionStore((s) => s.panels);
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
  const sessionRef = useRef({ bookmarks, locations, panels, booted });
  sessionRef.current = { bookmarks, locations, panels, booted };

  useEffect(() => {
    if (!isWails()) {
      return;
    }
    const flush = () => {
      const latest = sessionRef.current;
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
