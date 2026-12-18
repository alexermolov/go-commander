// User preferences that persist across launches: the theme, the "new items"
// highlight toggle and its window in hours. Values initialize from
// localStorage and are written back as they change, so no component has to run
// a persistence effect of its own.
//
// The theme is applied to <html> as soon as it changes; the first paint is
// already themed by theme.ts at module load.

import { create } from 'zustand';
import { applyTheme, detectTheme, persistTheme } from '../theme';
import type { Theme } from '../theme';

const HIGHLIGHT_KEY = 'gc.highlightNew';
const NEW_ITEM_HOURS_KEY = 'gc.newItemHours';
const DEFAULT_NEW_ITEM_HOURS = 24;

function loadHighlightNew(): boolean {
  try {
    return localStorage.getItem(HIGHLIGHT_KEY) !== 'false';
  } catch {
    return true;
  }
}

function loadNewItemHours(): number {
  try {
    const raw = localStorage.getItem(NEW_ITEM_HOURS_KEY);
    const hours = raw ? parseInt(raw, 10) : NaN;
    return Number.isNaN(hours) ? DEFAULT_NEW_ITEM_HOURS : hours;
  } catch {
    return DEFAULT_NEW_ITEM_HOURS;
  }
}

function persist(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore persistence failures
  }
}

interface SettingsState {
  theme: Theme;
  highlightNew: boolean;
  newItemHours: number;
  setTheme: (theme: Theme) => void;
  toggleHighlightNew: () => void;
  setNewItemHours: (hours: number) => void;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  theme: detectTheme(),
  highlightNew: loadHighlightNew(),
  newItemHours: loadNewItemHours(),

  setTheme: (theme) => {
    applyTheme(theme);
    persistTheme(theme);
    set({ theme });
  },

  toggleHighlightNew: () => {
    const highlightNew = !get().highlightNew;
    persist(HIGHLIGHT_KEY, String(highlightNew));
    set({ highlightNew });
  },

  setNewItemHours: (hours) => {
    persist(NEW_ITEM_HOURS_KEY, String(hours));
    set({ newItemHours: hours });
  },
}));
