// useBookmarks composes the workspace store's bookmark list with the toast and
// the active-directory shortcut: adding and removing entries, bookmarking the
// active directory and the menu overlay state. The list itself and its
// persistence live in the workspace store and useSessionPersistence.

import { useCallback } from 'react';
import type { I18nValue } from '../i18n';
import type { Bookmark } from '../types';
import { useUiStore } from '../store/uiStore';
import { useWorkspaceStore } from '../store/workspaceStore';
import { baseName, uid } from '../utils';

export interface BookmarksOptions {
  addToast: (text: string, kind?: 'info' | 'error') => void;
  t: I18nValue['t'];
  currentPath: string;
}

export interface Bookmarks {
  bookmarks: Bookmark[];
  setBookmarks: (bookmarks: Bookmark[]) => void;
  bookmarksOpen: boolean;
  openBookmarks: () => void;
  closeBookmarks: () => void;
  addBookmark: (b: Bookmark) => void;
  removeBookmark: (id: string) => void;
  addCurrent: () => void;
}

export function useBookmarks({
  addToast,
  t,
  currentPath,
}: BookmarksOptions): Bookmarks {
  const bookmarks = useWorkspaceStore((s) => s.bookmarks);
  const setBookmarks = useWorkspaceStore((s) => s.setBookmarks);
  const addBookmarkEntry = useWorkspaceStore((s) => s.addBookmark);
  const removeBookmark = useWorkspaceStore((s) => s.removeBookmark);
  // The menu's open state lives in the ui store so the palette and keyboard
  // handlers can open it without App threading the setter down.
  const bookmarksOpen = useUiStore((s) => s.bookmarksOpen);
  const openBookmarks = useUiStore((s) => s.openBookmarks);
  const closeBookmarks = useUiStore((s) => s.closeBookmarks);

  const addBookmark = useCallback(
    (b: Bookmark) => {
      addBookmarkEntry(b);
      addToast(t('toast.bookmarkAdded'), 'info');
    },
    [addBookmarkEntry, addToast, t],
  );

  const addCurrent = useCallback(() => {
    addBookmark({
      id: uid(),
      label: baseName(currentPath) || currentPath,
      path: currentPath,
    });
  }, [addBookmark, currentPath]);

  return {
    bookmarks,
    setBookmarks,
    bookmarksOpen,
    openBookmarks,
    closeBookmarks,
    addBookmark,
    removeBookmark,
    addCurrent,
  };
}
