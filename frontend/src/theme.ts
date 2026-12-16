// Theme registry. Each theme is a CSS variable palette defined in style.css
// under `:root[data-theme="<id>"]`. The active theme id lives on
// <html data-theme="..."> and is persisted to localStorage.

export type Theme = 'slate' | 'totalcmd' | 'midnight';

export interface ThemeOption {
  id: Theme;
  /** i18n message key used for the palette label. */
  labelKey: 'theme.slate' | 'theme.totalcmd' | 'theme.midnight';
}

export const THEMES: ThemeOption[] = [
  { id: 'slate', labelKey: 'theme.slate' },
  { id: 'totalcmd', labelKey: 'theme.totalcmd' },
  { id: 'midnight', labelKey: 'theme.midnight' },
];

const STORAGE_KEY = 'go-commander.theme';

export function detectTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'slate' || saved === 'totalcmd' || saved === 'midnight') {
      return saved;
    }
  } catch {
    // localStorage may be unavailable in restricted contexts
  }
  return 'slate';
}

export function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme);
}

export function persistTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // ignore persistence failures
  }
}

// Apply the saved theme as early as possible so the first paint already uses
// the right palette (the effect in App keeps it in sync afterwards).
applyTheme(detectTheme());
