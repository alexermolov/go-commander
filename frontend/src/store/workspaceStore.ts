// The persisted workspace: bookmarks, saved network locations, the drive list
// (local disks, saved locations and MTP devices as pseudo-drives) and the boot
// flag that gates config saves. Keeping this in a store lets the dialogs,
// persistence and startup share one source of truth instead of threading the
// lists through App as props.
//
// Bookmark toasts are a UI concern and stay at the call sites; this store only
// owns the data and the backend calls that keep locations and drives in sync.

import { create } from 'zustand';
import { api, isWails } from '../api';
import type { Bookmark, Drive, NetLocation } from '../types';

interface WorkspaceState {
  bookmarks: Bookmark[];
  locations: NetLocation[];
  drives: Drive[];
  booted: boolean;

  setBookmarks: (bookmarks: Bookmark[]) => void;
  addBookmark: (bookmark: Bookmark) => void;
  removeBookmark: (id: string) => void;
  setLocations: (locations: NetLocation[]) => void;
  setDrives: (drives: Drive[]) => void;
  setBooted: () => void;

  // applyLocations persists new network locations and refreshes the drive list,
  // which follows the saved locations as pseudo-drives. Removing or changing an
  // entry drops its backend connection.
  applyLocations: (locations: NetLocation[]) => void;
  // refreshDrives reloads the drive list so devices plugged in or removed after
  // launch show up without restarting the app.
  refreshDrives: () => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  bookmarks: [],
  locations: [],
  drives: [],
  booted: false,

  setBookmarks: (bookmarks) => set({ bookmarks }),
  addBookmark: (bookmark) => set((s) => ({ bookmarks: [...s.bookmarks, bookmark] })),
  removeBookmark: (id) => set((s) => ({ bookmarks: s.bookmarks.filter((b) => b.id !== id) })),
  setLocations: (locations) => set({ locations }),
  setDrives: (drives) => set({ drives }),
  setBooted: () => set({ booted: true }),

  applyLocations: (locations) => {
    set({ locations });
    if (!isWails()) {
      return;
    }
    void api
      .netSetLocations(locations)
      .then(() => api.drives())
      .then((drives) => set({ drives }))
      .catch(() => undefined);
  },

  refreshDrives: () => {
    if (!isWails()) {
      return;
    }
    void api
      .drives()
      .then((drives) => set({ drives }))
      .catch(() => undefined);
  },
}));
