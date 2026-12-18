// useBookmarks owns the bookmark list and its menu: adding and removing
// entries, bookmarking the active directory and the menu overlay state.
// Persistence happens elsewhere (useSessionPersistence saves the list).

import { useCallback, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { I18nValue } from '../i18n';
import type { Bookmark } from '../types';
import { baseName, uid } from '../utils';

export interface BookmarksOptions {
  addToast: (text: string, kind?: 'info' | 'error') => void;
  t: I18nValue['t'];
  currentPath: string;
}

export interface Bookmarks {
  bookmarks: Bookmark[];
  setBookmarks: Dispatch<SetStateAction<Bookmark[]>>;
  bookmarksOpen: boolean;
  setBookmarksOpen: Dispatch<SetStateAction<boolean>>;
  addBookmark: (b: Bookmark) => void;
  removeBookmark: (id: string) => void;
  addCurrent: () => void;
}

export function useBookmarks({
  addToast,
  t,
  currentPath,
}: BookmarksOptions): Bookmarks {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);

  const addBookmark = useCallback(
    (b: Bookmark) => {
      setBookmarks((prev) => [...prev, b]);
      addToast(t('toast.bookmarkAdded'), 'info');
    },
    [addToast, t],
  );

  const removeBookmark = useCallback((id: string) => {
    setBookmarks((prev) => prev.filter((b) => b.id !== id));
  }, []);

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
    setBookmarksOpen,
    addBookmark,
    removeBookmark,
    addCurrent,
  };
}
