import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, isWails } from './api';
import { useI18n } from './i18n';
import { THEMES, applyTheme, detectTheme, persistTheme } from './theme';
import type { Theme } from './theme';
import Panel from './components/Panel';
import TerminalPanel from './components/TerminalPanel';
import Viewer from './components/Viewer';
import Finder from './components/Finder';
import { BulkRenameDialog, CopyMoveDialog, ArchiveDialog, DeleteDialog, PromptDialog } from './components/dialogs';
import type { BulkRenameEntry } from './components/dialogs';
import { BookmarksMenu, DrivesMenu, Toasts, useToastState } from './components/menus';
import { CommandPalette } from './components/CommandPalette';
import type { Command as PaletteCommand } from './components/CommandPalette';
import {
  ArrowLeftRight,
  ArrowUp,
  ArrowUpDown,
  Bookmark as BookmarkIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Command as CommandIcon,
  Copy,
  Eye,
  FileArchive,
  FilePlus,
  FolderPlus,
  HardDrive,
  Languages,
  Menu,
  Palette as PaletteIcon,
  Pencil,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  Star,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import type { Row } from './components/FileTable';
import type {
  AppConfig,
  Bookmark,
  Drive,
  FoundEntry,
  PanelState,
  Session,
  Side,
  SortKey,
  SessionTab,
  TabState,
  ViewerState,
} from './types';
import {
  archiveFileOf,
  baseName,
  hostDirOf,
  innerPathOf,
  isVirtualPath,
  joinPath,
  parentOf,
  sortEntries,
  uid,
} from './utils';

// ---------------------------------------------------------------- helpers

function makeTab(path: string): TabState {
  return {
    id: uid(),
    path,
    history: [path],
    histIndex: 0,
    cursor: 0,
    cursorMem: {},
    selected: [],
    filter: '',
    sort: { key: 'name', dir: 1 },
    entries: [],
    error: '',
    loading: true,
  };
}

function makePanel(path: string): PanelState {
  return { tabs: [makeTab(path)], active: 0 };
}

// tabFromSession rebuilds a tab from persisted state. The cursor is an index
// into the (sorted) rows, seeded into cursorMem so load() restores it once the
// directory listing arrives.
function tabFromSession(st: SessionTab, fallbackPath: string): TabState {
  const path = st.path || fallbackPath;
  const tab = makeTab(path);
  if (st.sort) {
    tab.sort = st.sort;
  }
  if (typeof st.cursor === 'number' && st.cursor > 0) {
    tab.cursor = st.cursor;
    tab.cursorMem[path] = st.cursor;
  }
  return tab;
}

function buildPanel(sessTabs: SessionTab[], fallbackPath: string): PanelState {
  const valid = sessTabs.filter((t) => t.path);
  const tabs = (valid.length > 0 ? valid : [{ path: fallbackPath }]).map((t) =>
    tabFromSession(t, fallbackPath),
  );
  return { tabs, active: 0 };
}

function buildSession(panels: Record<Side, PanelState>): Session {
  const tabToSession = (t: TabState): SessionTab => ({
    path: t.path,
    sort: t.sort,
    cursor: t.cursor,
  });
  return {
    left: panels.left.tabs.map(tabToSession),
    right: panels.right.tabs.map(tabToSession),
    activeLeft: panels.left.active,
    activeRight: panels.right.active,
  };
}

function updateTabIn(prev: PanelState, tabId: string, fn: (t: TabState) => TabState): PanelState {
  return {
    ...prev,
    tabs: prev.tabs.map((t) => (t.id === tabId ? fn(t) : t)),
  };
}

function rowsFor(panel: PanelState | undefined): Row[] {
  if (!panel) {
    return [];
  }
  const tab = panel.tabs[panel.active];
  if (!tab) {
    return [];
  }
  const lower = tab.filter.toLowerCase();
  const filtered = lower ? tab.entries.filter((e) => e.name.toLowerCase().includes(lower)) : tab.entries;
  const sorted = sortEntries(filtered, tab.sort.key, tab.sort.dir);
  const rows: Row[] = sorted.map((entry) => ({ entry, parent: false }));
  if (parentOf(tab.path)) {
    rows.unshift({ entry: null, parent: true });
  }
  return rows;
}

function activeTabOf(panel: PanelState | undefined): TabState | undefined {
  return panel?.tabs[panel.active];
}

// cursorRowClientPoint returns the physical-pixel client coordinates of the
// active row, used to anchor the native context menu when invoked by keyboard.
function cursorRowClientPoint(side: Side, cursor: number): { x: number; y: number } {
  const dpr = window.devicePixelRatio || 1;
  const panelEl = document.querySelector(`.panel[data-side="${side}"]`);
  const rowEl = panelEl?.querySelector<HTMLElement>(`[data-row-index="${cursor}"]`);
  if (rowEl) {
    const r = rowEl.getBoundingClientRect();
    return {
      x: Math.round((r.left + 24) * dpr),
      y: Math.round((r.top + r.height / 2) * dpr),
    };
  }
  return { x: -1, y: -1 };
}

type Dialog =
  | { kind: 'copymove'; op: 'copy' | 'move'; sources: string[]; dest: string }
  | { kind: 'archive'; sources: string[]; dest: string }
  | { kind: 'mkdir'; base: string }
  | { kind: 'newfile'; base: string }
  | { kind: 'rename'; base: string; source: string }
  | { kind: 'bulkrename'; entries: BulkRenameEntry[] }
  | { kind: 'delete'; targets: string[]; names: string[] };

// --------------------------------------------------------------------- app

export default function App() {
  const [panels, setPanels] = useState<Record<Side, PanelState>>({
    left: makePanel('C:\\'),
    right: makePanel('C:\\'),
  });
  const [side, setSide] = useState<Side>('left');
  const [drives, setDrives] = useState<Drive[]>([]);
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [drivesMenu, setDrivesMenu] = useState<Side | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [finderOpen, setFinderOpen] = useState(false);
  const [finderFocus, setFinderFocus] = useState(0);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalTick, setTerminalTick] = useState(0);
  const [booted, setBooted] = useState(false);
  const [pathEditTick, setPathEditTick] = useState(0);
  const [toasts, addToast] = useToastState();
  const { t, lang, setLang } = useI18n();
  const [theme, setTheme] = useState<Theme>(() => detectTheme());

  const leftFilterRef = useRef<HTMLInputElement>(null);
  const rightFilterRef = useRef<HTMLInputElement>(null);
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  const saveTimer = useRef<number | undefined>(undefined);

  // Apply the theme to <html> and persist it whenever it changes.
  useEffect(() => {
    applyTheme(theme);
    persistTheme(theme);
  }, [theme]);

  // ------------------------------------------------------------ loading

  const load = useCallback(
    async (
      s: Side,
      tabId: string,
      path: string,
      opts: { push?: boolean; histIndex?: number } = {},
    ) => {
      const pushing = opts.push !== false;
      setPanels((prev) => ({
        ...prev,
        [s]: updateTabIn(prev[s], tabId, (t) => ({
          ...t,
          path,
          loading: true,
          error: '',
          filter: '',
          selected: [],
          cursorMem: { ...t.cursorMem, [t.path]: t.cursor },
          history: pushing ? [...t.history.slice(0, t.histIndex + 1), path] : t.history,
          histIndex: pushing
            ? t.history.slice(0, t.histIndex + 1).length
            : opts.histIndex ?? t.histIndex,
        })),
      }));
      try {
        const res = await api.list(path);
        setPanels((prev) => ({
          ...prev,
          [s]: updateTabIn(prev[s], tabId, (t) => {
            if (t.path !== path) {
              return t;
            }
            const entries = res.entries ?? [];
            const parentRow = parentOf(path) ? 1 : 0;
            const count = parentRow + entries.length;
            const remembered = t.cursorMem[path];
            const nextCursor =
              remembered !== undefined
                ? Math.max(parentRow, Math.min(remembered, Math.max(parentRow, count - 1)))
                : parentRow;
            return {
              ...t,
              entries,
              error: res.error ?? '',
              loading: false,
              cursor: nextCursor,
            };
          }),
        }));
      } catch (err) {
        setPanels((prev) => ({
          ...prev,
          [s]: updateTabIn(prev[s], tabId, (t) => ({
            ...t,
            loading: false,
            error: String(err),
          })),
        }));
      }
    },
    [],
  );

  // Bootstrap: config, drives, initial directories.
  useEffect(() => {
    (async () => {
      let home = 'C:\\';
      let cfg: AppConfig = { bookmarks: [] };
      try {
        if (isWails()) {
          home = await api.homeDir();
          cfg = await api.loadConfig();
          setDrives(await api.drives());
        }
      } catch {
        // standalone browser mode: keep defaults
      }
      setBookmarks(cfg.bookmarks ?? []);

      const sess: Session | undefined = cfg.session;
      const leftSess = sess?.left ?? [];
      const rightSess = sess?.right ?? [];
      const leftPath = leftSess.find((t) => t.path)?.path ?? home;
      const rightPath = rightSess.find((t) => t.path)?.path ?? leftPath;

      const left = buildPanel(leftSess, leftPath);
      const right = buildPanel(rightSess, rightPath);
      left.active = Math.min(sess?.activeLeft ?? 0, left.tabs.length - 1);
      right.active = Math.min(sess?.activeRight ?? 0, right.tabs.length - 1);

      setPanels({ left, right });
      setBooted(true);
      for (const t of left.tabs) {
        void load('left', t.id, t.path, { push: false });
      }
      for (const t of right.tabs) {
        void load('right', t.id, t.path, { push: false });
      }
    })();
  }, [load]);

  // Persist config (bookmarks + session: paths, sorts and cursor positions),
  // debounced.
  useEffect(() => {
    if (!booted || !isWails()) {
      return;
    }
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void api
        .saveConfig({ bookmarks, session: buildSession(panels) })
        .catch(() => undefined);
    }, 700);
  }, [bookmarks, panels, booted]);

  // Keep the latest state reachable for a best-effort flush when the window
  // closes, so anything within the debounce window is not lost.
  const sessionRef = useRef({ bookmarks, panels, booted });
  sessionRef.current = { bookmarks, panels, booted };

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
        .saveConfig({ bookmarks: latest.bookmarks, session: buildSession(latest.panels) })
        .catch(() => undefined);
    };
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, []);

  // --------------------------------------------------------- panel helpers

  const tab = activeTabOf(panels[side])!;
  const otherSide: Side = side === 'left' ? 'right' : 'left';
  const otherTab = activeTabOf(panels[otherSide]);

  const mutate = useCallback((s: Side, fn: (t: TabState) => TabState) => {
    setPanels((prev) => ({
      ...prev,
      [s]: updateTabIn(prev[s], prev[s].tabs[prev[s].active].id, fn),
    }));
  }, []);

  const setCursor = useCallback(
    (s: Side, index: number) => mutate(s, (t) => ({ ...t, cursor: index })),
    [mutate],
  );

  const moveCursor = useCallback(
    (s: Side, delta: number) => {
      const rows = rowsFor(panels[s]);
      if (rows.length === 0) {
        return;
      }
      const current = activeTabOf(panels[s])!.cursor;
      const next = Math.max(0, Math.min(rows.length - 1, current + delta));
      mutate(s, (t) => ({ ...t, cursor: next }));
    },
    [mutate, panels],
  );

  const goTo = useCallback(
    (s: Side, path: string) => {
      const t = activeTabOf(panels[s]);
      if (t) {
        void load(s, t.id, path);
      }
    },
    [load, panels],
  );

  // revealFile navigates the active panel to the file's folder and puts the
  // cursor on the file (used by the finder).
  const revealFile = useCallback(
    async (filePath: string) => {
      const dir = parentOf(filePath) ?? filePath;
      const t = activeTabOf(panels[side]);
      if (!t) {
        return;
      }
      const tabId = t.id;
      await load(side, tabId, dir);
      setPanels((prev) => ({
        ...prev,
        [side]: updateTabIn(prev[side], tabId, (tab) => {
          if (tab.path !== dir) {
            return tab;
          }
          const parentRow = parentOf(dir) ? 1 : 0;
          const sorted = sortEntries(tab.entries, tab.sort.key, tab.sort.dir);
          const name = baseName(filePath);
          const idx = sorted.findIndex((e) => e.name === name);
          return {
            ...tab,
            cursor: idx >= 0 ? idx + parentRow : tab.cursor,
            selected: idx >= 0 ? [name] : tab.selected,
          };
        }),
      }));
    },
    [load, panels, side],
  );

  // openFoundFile shows a search hit in the viewer without closing the finder
  // (F3 to view, F4 to edit), mirroring Total Commander.
  const openFoundFile = useCallback(
    (entry: FoundEntry, edit: boolean) => {
      if (entry.isDir) {
        return;
      }
      const virtual = isVirtualPath(entry.path);
      if (edit && virtual) {
        addToast(t('toast.editArchiveDisabled'), 'error');
        return;
      }
      setViewer({ path: entry.path, name: entry.name, edit, virtual });
    },
    [addToast, t],
  );

  const openFound = useCallback(
    (entry: FoundEntry) => {
      setFinderOpen(false);
      if (entry.isDir) {
        goTo(side, entry.path);
        return;
      }
      void revealFile(entry.path);
    },
    [goTo, revealFile, side],
  );

  const goUp = useCallback(
    (s: Side) => {
      const t = activeTabOf(panels[s]);
      const p = t ? parentOf(t.path) : null;
      if (t && p) {
        void load(s, t.id, p);
      }
    },
    [load, panels],
  );

  const refresh = useCallback(
    (s: Side) => {
      const t = activeTabOf(panels[s]);
      if (t) {
        void load(s, t.id, t.path, { push: false });
      }
    },
    [load, panels],
  );

  const refreshBoth = useCallback(() => {
    refresh('left');
    refresh('right');
  }, [refresh]);

  const historyGo = useCallback(
    (s: Side, delta: number) => {
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      const ni = t.histIndex + delta;
      if (ni < 0 || ni >= t.history.length) {
        return;
      }
      void load(s, t.id, t.history[ni], { push: false, histIndex: ni });
    },
    [load, panels],
  );

  // -------------------------------------------------------------- actions

  const activateRow = useCallback(
    (s: Side, row: Row) => {
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      if (row.parent) {
        const p = parentOf(t.path);
        if (p) {
          void load(s, t.id, p);
        }
        return;
      }
      const entry = row.entry!;
      const full = joinPath(t.path, entry.name);
      if (entry.isDir) {
        void load(s, t.id, full);
        return;
      }
      if (entry.isArchive) {
        void load(s, t.id, full + '\\');
        return;
      }
      void api.openWith(full).then((err) => {
        if (err) {
          addToast(err, 'error');
        }
      });
    },
    [addToast, load, panels],
  );

  const cursorEntry = useCallback((): { name: string; path: string; isDir: boolean } | null => {
    const t = activeTabOf(panels[side]);
    if (!t) {
      return null;
    }
    const rows = rowsFor(panels[side]);
    const row = rows[t.cursor];
    if (!row || row.parent || !row.entry) {
      return null;
    }
    const isDir = row.entry.isDir;
    return { name: row.entry.name, path: joinPath(t.path, row.entry.name), isDir };
  }, [panels, side]);

  const selectedPaths = useCallback((): string[] => {
    if (tab.selected.length > 0) {
      return tab.selected.map((n) => joinPath(tab.path, n));
    }
    const cur = cursorEntry();
    return cur ? [cur.path] : [];
  }, [cursorEntry, tab]);

  const openViewer = useCallback(
    (edit: boolean) => {
      const cur = cursorEntry();
      if (!cur) {
        return;
      }
      if (cur.isDir) {
        addToast(t('toast.thisIsFolder'), 'error');
        return;
      }
      const virtual = isVirtualPath(cur.path);
      if (edit && virtual) {
        addToast(t('toast.editArchiveDisabled'), 'error');
        return;
      }
      setViewer({ path: cur.path, name: baseName(cur.path), edit, virtual });
    },
    [addToast, cursorEntry, t],
  );

  // invokeContextMenu opens the native system context menu at client
  // coordinates (physical pixels) for the given path.
  const invokeContextMenu = useCallback(
    async (path: string, x: number, y: number) => {
      if (!isWails()) {
        return;
      }
      const err = await api.contextMenu(path, x, y);
      if (err) {
        addToast(err, 'error');
      }
    },
    [addToast],
  );

  // openRowContextMenu handles a right-click on a file row.
  const openRowContextMenu = useCallback(
    (s: Side, row: Row, e: React.MouseEvent) => {
      const entry = row.entry;
      const t = activeTabOf(panels[s]);
      if (!entry || !t) {
        return;
      }
      const path = joinPath(t.path, entry.name);
      const dpr = window.devicePixelRatio || 1;
      void invokeContextMenu(
        path,
        Math.round(e.clientX * dpr),
        Math.round(e.clientY * dpr),
      );
    },
    [invokeContextMenu, panels],
  );

  // openCursorContextMenu opens the context menu for the focused row (keyboard).
  const openCursorContextMenu = useCallback(() => {
    const cur = cursorEntry();
    if (!cur) {
      return;
    }
    const point = cursorRowClientPoint(side, tab.cursor);
    void invokeContextMenu(cur.path, point.x, point.y);
  }, [cursorEntry, invokeContextMenu, side, tab.cursor]);

  const startCopyMove = useCallback(
    (op: 'copy' | 'move', cursorOnly: boolean) => {
      let sources: string[];
      if (cursorOnly) {
        const cur = cursorEntry();
        if (!cur) {
          return;
        }
        sources = [cur.path];
      } else {
        sources = selectedPaths();
      }
      if (sources.length === 0) {
        return;
      }
      if (op === 'move' && sources.some((p) => isVirtualPath(p))) {
        addToast(t('toast.moveFromArchive'), 'error');
        return;
      }
      let dest = '';
      if (otherTab) {
        dest = isVirtualPath(otherTab.path) ? hostDirOf(otherTab.path) ?? '' : otherTab.path;
      }
      setDialog({ kind: 'copymove', op, sources, dest });
    },
    [addToast, cursorEntry, otherTab, selectedPaths, t],
  );

  const startArchive = useCallback(() => {
    const sources = selectedPaths();
    if (sources.length === 0) {
      return;
    }
    if (isVirtualPath(tab.path)) {
      addToast(t('toast.cannotCreateArchiveInArchive'), 'error');
      return;
    }
    const rawBase = sources.length === 1 ? baseName(sources[0]) : baseName(tab.path);
    const stem =
      rawBase.replace(/\.[^.]+$/, '') && !/^[A-Za-z]:$/.test(rawBase)
        ? rawBase.replace(/\.[^.]+$/, '')
        : 'archive';
    const dest = joinPath(tab.path, `${stem}.zip`);
    setDialog({ kind: 'archive', sources, dest });
  }, [addToast, selectedPaths, tab.path, t]);

  const startMkdir = useCallback(() => {
    if (isVirtualPath(tab.path)) {
      addToast(t('toast.cannotCreateFolderInArchive'), 'error');
      return;
    }
    setDialog({ kind: 'mkdir', base: t('dialog.defaultNewFolder') });
  }, [addToast, tab.path, t]);

  const startNewFile = useCallback(() => {
    if (isVirtualPath(tab.path)) {
      addToast(t('toast.cannotCreateFileInArchive'), 'error');
      return;
    }
    setDialog({ kind: 'newfile', base: t('dialog.defaultNewFile') });
  }, [addToast, tab.path, t]);

  const startDelete = useCallback(() => {
    const paths = selectedPaths();
    if (paths.length === 0) {
      return;
    }
    if (paths.some((p) => isVirtualPath(p))) {
      addToast(t('toast.cannotDeleteInArchive'), 'error');
      return;
    }
    setDialog({ kind: 'delete', targets: paths, names: paths.map((p) => baseName(p)) });
  }, [addToast, selectedPaths, t]);

  const startRename = useCallback(() => {
    const cur = cursorEntry();
    if (!cur) {
      return;
    }
    if (isVirtualPath(cur.path)) {
      addToast(t('toast.cannotRenameInArchive'), 'error');
      return;
    }
    setDialog({ kind: 'rename', base: cur.name, source: cur.path });
  }, [addToast, cursorEntry, t]);

  const startBulkRename = useCallback(() => {
    const paths = selectedPaths();
    if (paths.length === 0) {
      return;
    }
    if (paths.some((p) => isVirtualPath(p))) {
      addToast(t('toast.cannotRenameInArchive'), 'error');
      return;
    }
    setDialog({ kind: 'bulkrename', entries: paths.map((p) => ({ name: baseName(p), path: p })) });
  }, [addToast, selectedPaths, t]);

  const toggleSelect = useCallback(
    (s: Side, name: string) =>
      mutate(s, (t) => ({
        ...t,
        selected: t.selected.includes(name)
          ? t.selected.filter((n) => n !== name)
          : [...t.selected, name],
      })),
    [mutate],
  );

  const toggleSelectAtCursor = useCallback(
    (s: Side) => {
      const rows = rowsFor(panels[s]);
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      const row = rows[t.cursor];
      if (row?.entry) {
        toggleSelect(s, row.entry.name);
        moveCursor(s, 1);
      }
    },
    [moveCursor, panels, toggleSelect],
  );

  const selectAll = useCallback(
    (s: Side) => mutate(s, (t) => ({ ...t, selected: t.entries.map((e) => e.name) })),
    [mutate],
  );

  const clearSelection = useCallback(
    (s: Side) => mutate(s, (t) => ({ ...t, selected: [], filter: '' })),
    [mutate],
  );

  const sortBy = useCallback(
    (s: Side, key: SortKey) =>
      mutate(s, (t) => ({
        ...t,
        sort: t.sort.key === key ? { key, dir: t.sort.dir === 1 ? -1 : 1 } : { key, dir: 1 },
        cursor: 0,
      })),
    [mutate],
  );

  const setFilter = useCallback(
    (s: Side, value: string) =>
      mutate(s, (t) => ({ ...t, filter: value, cursor: parentOf(t.path) ? 1 : 0 })),
    [mutate],
  );

  const newTab = useCallback(
    (s: Side) => {
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      const nt = makeTab(t.path);
      setPanels((prev) => ({
        ...prev,
        [s]: { tabs: [...prev[s].tabs, nt], active: prev[s].tabs.length },
      }));
      void load(s, nt.id, nt.path, { push: false });
    },
    [load, panels],
  );

  const closeTab = useCallback(
    (s: Side) => {
      setPanels((prev) => {
        const panel = prev[s];
        if (panel.tabs.length <= 1) {
          return prev;
        }
        const idx = panel.active;
        const remaining = panel.tabs.filter((_, i) => i !== idx);
        return {
          ...prev,
          [s]: { tabs: remaining, active: Math.min(idx, remaining.length - 1) },
        };
      });
    },
    [],
  );

  const selectTab = useCallback((s: Side, index: number) => {
    setPanels((prev) => ({ ...prev, [s]: { ...prev[s], active: index } }));
  }, []);

  const cycleTab = useCallback((s: Side, delta: number) => {
    setPanels((prev) => {
      const p = prev[s];
      const next = (p.active + delta + p.tabs.length) % p.tabs.length;
      return { ...prev, [s]: { ...p, active: next } };
    });
  }, []);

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

  const bmCurrent = useCallback(() => {
    addBookmark({ id: uid(), label: baseName(tab.path) || tab.path, path: tab.path });
  }, [addBookmark, tab.path]);

  // -------------------------------------------------------------- terminal

  // cursorDir is the real directory the terminal should start in: the folder
  // under the cursor, or the current folder for files and inside archives.
  const cursorDir = useCallback(
    (s: Side) => {
      const panel = panels[s];
      const current = activeTabOf(panel);
      if (!current) {
        return '';
      }
      const host = hostDirOf(current.path);
      if (host) {
        return host;
      }
      const entry = rowsFor(panel)[current.cursor]?.entry;
      if (entry?.isDir) {
        return joinPath(current.path, entry.name);
      }
      return current.path;
    },
    [panels],
  );

  const focusActivePanel = useCallback((s: Side) => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`.panel[data-side="${s}"] .panel-body`)?.focus();
    });
  }, []);

  const closeTerminal = useCallback(() => {
    setTerminalOpen(false);
    focusActivePanel(side);
  }, [focusActivePanel, side]);

  const toggleTerminal = useCallback(() => {
    if (terminalOpen) {
      closeTerminal();
    } else {
      setTerminalOpen(true);
    }
  }, [closeTerminal, terminalOpen]);

  const terminalHere = useCallback(() => {
    setTerminalTick((x) => x + 1);
    setTerminalOpen(true);
  }, []);

  // -------------------------------------------------------- keyboard core

  const onKeyDown = (e: KeyboardEvent) => {
    if (viewer || dialog || bookmarksOpen || drivesMenu || commandOpen || finderOpen) {
      return; // overlays own their keys
    }
    // Ctrl+` toggles the embedded terminal. The backtick key is also matched by
    // its physical code and by the Russian "ё" so any layout works.
    if (
      (e.ctrlKey || e.metaKey) &&
      (e.code === 'Backquote' || e.key === '`' || e.key === '~' || e.key === 'ё' || e.key === 'Ё')
    ) {
      e.preventDefault();
      toggleTerminal();
      return;
    }
    // While the terminal is focused it owns every other key: the shell handles
    // typing, Escape, function keys and so on.
    if (terminalOpen && (e.target as HTMLElement | null)?.closest('.terminal-panel')) {
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target?.dataset.pathInput === 'true') {
      return; // the path field owns its keys (copy/paste, Enter to open)
    }
    const inInput =
      target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || Boolean(target?.isContentEditable);
    const isFunctionKey = /^F\d{1,2}$/.test(e.key);
    const hasMod = e.ctrlKey || e.altKey || e.metaKey;

    if (inInput && !isFunctionKey && !hasMod) {
      return; // let the filter input handle typing
    }

    const rows = rowsFor(panels[side]);
    const ctrl = e.ctrlKey;

    if (ctrl && (e.key === 'p' || e.key === 'P')) {
      e.preventDefault();
      setCommandOpen(true);
      return;
    }
    if (ctrl && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      setPathEditTick((x) => x + 1);
      return;
    }
    if (e.key === 'Tab' && !ctrl) {
      e.preventDefault();
      setSide(otherSide);
      return;
    }
    if (ctrl && (e.key === 'Tab' || e.key === 'PageDown' || e.key === 'PageUp')) {
      e.preventDefault();
      cycleTab(side, e.key === 'PageUp' || e.shiftKey ? -1 : 1);
      return;
    }
    if (ctrl && !e.shiftKey && (e.key === 't' || e.key === 'T')) {
      e.preventDefault();
      newTab(side);
      return;
    }
    if (ctrl && !e.shiftKey && (e.key === 'w' || e.key === 'W')) {
      e.preventDefault();
      closeTab(side);
      return;
    }
    if (ctrl && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      if (e.shiftKey) {
        bmCurrent();
      } else {
        setBookmarksOpen(true);
      }
      return;
    }
    if (ctrl && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault();
      if (e.shiftKey) {
        clearSelection(side);
      } else {
        selectAll(side);
      }
      return;
    }
    if (ctrl && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      refresh(side);
      return;
    }
    if (ctrl && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      // Navigate the active panel to the other panel's path (TC style).
      const src = activeTabOf(panels[e.key === 'ArrowLeft' ? 'left' : 'right']);
      if (src) {
        goTo(side, src.path);
      }
      return;
    }
    if (e.altKey && !ctrl && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      historyGo(side, e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (e.altKey && (e.key === 'F1' || e.key === 'F2')) {
      e.preventDefault();
      setDrivesMenu(e.key === 'F1' ? 'left' : 'right');
      return;
    }
    if (e.altKey && e.key === 'F7') {
      e.preventDefault();
      setFinderOpen(true);
      return;
    }
    if (e.altKey && e.key === 'F5') {
      e.preventDefault();
      startArchive();
      return;
    }
    // Shift+F10 and the dedicated Menu key open the native context menu.
    if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
      e.preventDefault();
      openCursorContextMenu();
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        moveCursor(side, 1);
        return;
      case 'ArrowUp':
        e.preventDefault();
        moveCursor(side, -1);
        return;
      case 'PageDown':
        e.preventDefault();
        moveCursor(side, 15);
        return;
      case 'PageUp':
        e.preventDefault();
        moveCursor(side, -15);
        return;
      case 'Home':
        e.preventDefault();
        setCursor(side, 0);
        return;
      case 'End':
        e.preventDefault();
        setCursor(side, rows.length - 1);
        return;
      case 'Enter': {
        e.preventDefault();
        const row = rows[tab.cursor];
        if (row) {
          activateRow(side, row);
        }
        return;
      }
      case 'Backspace':
        e.preventDefault();
        goUp(side);
        return;
      case 'Insert':
      case ' ': {
        e.preventDefault();
        toggleSelectAtCursor(side);
        return;
      }
      case 'Escape':
        e.preventDefault();
        clearSelection(side);
        return;
      case 'F2':
        e.preventDefault();
        refresh(side);
        return;
      case 'F3':
        e.preventDefault();
        openViewer(false);
        return;
      case 'F4':
        e.preventDefault();
        if (e.shiftKey) {
          startNewFile();
        } else {
          openViewer(true);
        }
        return;
      case 'F5':
        e.preventDefault();
        startCopyMove('copy', e.shiftKey);
        return;
      case 'F6':
        e.preventDefault();
        if (e.shiftKey) {
          if (tab.selected.length >= 2) {
            startBulkRename();
          } else {
            startRename();
          }
        } else {
          startCopyMove('move', false);
        }
        return;
      case 'F7':
        e.preventDefault();
        startMkdir();
        return;
      case 'F8':
      case 'Delete':
        e.preventDefault();
        startDelete();
        return;
      default:
        break;
    }

    // Quick search: a printable character focuses the filter input.
    if (!hasMod && e.key.length === 1 && e.key.charCodeAt(0) >= 32) {
      const ref = side === 'left' ? leftFilterRef : rightFilterRef;
      ref.current?.focus();
      setFilter(side, e.key);
      e.preventDefault();
    }
  };

  keyHandlerRef.current = onKeyDown;
  useEffect(() => {
    const handler = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // ------------------------------------------------------------- dialogs

  const onMkdirSubmit = async (value: string) => {
    const target = joinPath(tab.path, value);
    const res = await api.mkdir(target);
    if (!res.ok) {
      addToast(res.error ?? t('toast.mkdirFailed'), 'error');
    }
    setDialog(null);
    refresh(side);
  };

  const onNewFileSubmit = async (value: string) => {
    const target = joinPath(tab.path, value);
    if (await api.exists(target)) {
      addToast(t('toast.fileExists'), 'error');
      return;
    }
    const err = await api.write(target, '');
    if (err) {
      addToast(err, 'error');
      return;
    }
    setDialog(null);
    refresh(side);
    setViewer({ path: target, name: baseName(target), edit: true, virtual: false });
  };

  const onRenameSubmit = async (value: string) => {
    if (!dialog || dialog.kind !== 'rename') {
      return;
    }
    const target = joinPath(tab.path, value);
    if (target === dialog.source) {
      setDialog(null);
      return;
    }
    const res = await api.rename(dialog.source, target);
    if (!res.ok) {
      addToast(res.error ?? t('toast.renameFailed'), 'error');
      return;
    }
    setDialog(null);
    refresh(side);
  };

  // ------------------------------------------------------------- rendering

  const leftRows = useMemo(() => rowsFor(panels.left), [panels.left]);
  const rightRows = useMemo(() => rowsFor(panels.right), [panels.right]);

  const renderPanel = (s: Side) => {
    const panel = panels[s];
    const t = activeTabOf(panel)!;
    const virtual = isVirtualPath(t.path);
    const archivePath = virtual ? archiveFileOf(t.path) ?? '' : t.path;
    return (
      <Panel
        key={s}
        side={s}
        panel={panel}
        active={side === s}
        drives={drives}
        rows={s === 'left' ? leftRows : rightRows}
        virtual={virtual}
        realPath={archivePath}
        innerPath={virtual ? innerPathOf(t.path) : ''}
        onFocus={() => setSide(s)}
        onNavigate={(path) => void load(s, t.id, path)}
        onCursor={(index) => setCursor(s, index)}
        onActivateRow={(row) => activateRow(s, row)}
        onToggleSelect={(name) => toggleSelect(s, name)}
        onContextMenuRow={(row, e) => openRowContextMenu(s, row, e)}
        onSort={(key) => sortBy(s, key)}
        onFilter={(value) => setFilter(s, value)}
        onNewTab={() => newTab(s)}
        onCloseTab={() => closeTab(s)}
        onSelectTab={(index) => selectTab(s, index)}
        filterRef={s === 'left' ? leftFilterRef : rightFilterRef}
        pathEditTick={pathEditTick}
      />
    );
  };

  // Command palette actions. Built fresh each render so the entries always
  // close over the current handlers, active side and language.
  const commands: PaletteCommand[] = [
    {
      id: 'go-up',
      group: t('palette.group.navigation'),
      label: t('cmd.goUp'),
      shortcut: 'Backspace',
      icon: <ArrowUp size={14} />,
      action: () => goUp(side),
    },
    {
      id: 'go-to-path',
      group: t('palette.group.navigation'),
      label: t('cmd.editPath'),
      shortcut: 'Ctrl+L',
      icon: <Pencil size={14} />,
      action: () => setPathEditTick((x) => x + 1),
    },
    {
      id: 'switch-panel',
      group: t('palette.group.navigation'),
      label: t('cmd.switchPanel'),
      shortcut: 'Tab',
      icon: <ArrowLeftRight size={14} />,
      action: () => setSide(otherSide),
    },
    {
      id: 'focus-left',
      group: t('palette.group.navigation'),
      label: t('cmd.focusLeft'),
      icon: <ChevronLeft size={14} />,
      action: () => setSide('left'),
    },
    {
      id: 'focus-right',
      group: t('palette.group.navigation'),
      label: t('cmd.focusRight'),
      icon: <ChevronRight size={14} />,
      action: () => setSide('right'),
    },
    {
      id: 'refresh',
      group: t('palette.group.navigation'),
      label: t('cmd.refresh'),
      shortcut: 'F2',
      icon: <RefreshCw size={14} />,
      action: () => refresh(side),
    },
    {
      id: 'refresh-both',
      group: t('palette.group.navigation'),
      label: t('cmd.refreshBoth'),
      icon: <RefreshCw size={14} />,
      action: refreshBoth,
    },
    {
      id: 'find',
      group: t('palette.group.navigation'),
      label: t('cmd.find'),
      shortcut: 'Alt+F7',
      icon: <Search size={14} />,
      action: () => setFinderOpen(true),
    },
    {
      id: 'drives-left',
      group: t('palette.group.navigation'),
      label: t('cmd.drivesLeft'),
      shortcut: 'Alt+F1',
      icon: <HardDrive size={14} />,
      action: () => setDrivesMenu('left'),
    },
    {
      id: 'drives-right',
      group: t('palette.group.navigation'),
      label: t('cmd.drivesRight'),
      shortcut: 'Alt+F2',
      icon: <HardDrive size={14} />,
      action: () => setDrivesMenu('right'),
    },
    {
      id: 'new-tab',
      group: t('palette.group.tabs'),
      label: t('cmd.newTab'),
      shortcut: 'Ctrl+T',
      icon: <Plus size={14} />,
      action: () => newTab(side),
    },
    {
      id: 'close-tab',
      group: t('palette.group.tabs'),
      label: t('cmd.closeTab'),
      shortcut: 'Ctrl+W',
      icon: <X size={14} />,
      action: () => closeTab(side),
    },
    {
      id: 'next-tab',
      group: t('palette.group.tabs'),
      label: t('cmd.nextTab'),
      shortcut: 'Ctrl+Tab',
      icon: <ChevronRight size={14} />,
      action: () => cycleTab(side, 1),
    },
    {
      id: 'prev-tab',
      group: t('palette.group.tabs'),
      label: t('cmd.prevTab'),
      shortcut: 'Ctrl+Shift+Tab',
      icon: <ChevronLeft size={14} />,
      action: () => cycleTab(side, -1),
    },
    {
      id: 'view',
      group: t('palette.group.view'),
      label: t('cmd.view'),
      shortcut: 'F3',
      icon: <Eye size={14} />,
      action: () => openViewer(false),
    },
    {
      id: 'edit',
      group: t('palette.group.view'),
      label: t('cmd.edit'),
      shortcut: 'F4',
      icon: <Pencil size={14} />,
      action: () => openViewer(true),
    },
    {
      id: 'copy',
      group: t('palette.group.files'),
      label: t('cmd.copy'),
      shortcut: 'F5',
      icon: <Copy size={14} />,
      action: () => startCopyMove('copy', false),
    },
    {
      id: 'move',
      group: t('palette.group.files'),
      label: t('cmd.move'),
      shortcut: 'F6',
      icon: <Scissors size={14} />,
      action: () => startCopyMove('move', false),
    },
    {
      id: 'archive',
      group: t('palette.group.files'),
      label: t('cmd.archive'),
      shortcut: 'Alt+F5',
      icon: <FileArchive size={14} />,
      action: () => startArchive(),
    },
    {
      id: 'new-folder',
      group: t('palette.group.files'),
      label: t('cmd.newFolder'),
      shortcut: 'F7',
      icon: <FolderPlus size={14} />,
      action: startMkdir,
    },
    {
      id: 'new-file',
      group: t('palette.group.files'),
      label: t('cmd.newFile'),
      shortcut: 'Shift+F4',
      icon: <FilePlus size={14} />,
      action: startNewFile,
    },
    {
      id: 'rename',
      group: t('palette.group.files'),
      label: t('cmd.rename'),
      shortcut: 'Shift+F6',
      icon: <Pencil size={14} />,
      action: startRename,
    },
    {
      id: 'bulk-rename',
      group: t('palette.group.files'),
      label: t('cmd.bulkRename'),
      icon: <Pencil size={14} />,
      action: startBulkRename,
    },
    {
      id: 'delete',
      group: t('palette.group.files'),
      label: t('cmd.delete'),
      shortcut: 'F8 / Del',
      icon: <Trash2 size={14} />,
      action: startDelete,
    },
    {
      id: 'context-menu',
      group: t('palette.group.view'),
      label: t('cmd.contextMenu'),
      shortcut: 'Shift+F10',
      icon: <Menu size={14} />,
      action: openCursorContextMenu,
    },
    {
      id: 'toggle-terminal',
      group: t('palette.group.view'),
      label: t('cmd.toggleTerminal'),
      shortcut: 'Ctrl+`',
      icon: <TerminalIcon size={14} />,
      hint: terminalOpen ? t('palette.current') : undefined,
      action: toggleTerminal,
    },
    {
      id: 'terminal-here',
      group: t('palette.group.view'),
      label: t('cmd.terminalHere'),
      icon: <TerminalIcon size={14} />,
      action: terminalHere,
    },
    {
      id: 'select-all',
      group: t('palette.group.files'),
      label: t('cmd.selectAll'),
      shortcut: 'Ctrl+A',
      icon: <Check size={14} />,
      action: () => selectAll(side),
    },
    {
      id: 'clear-selection',
      group: t('palette.group.files'),
      label: t('cmd.clearSelection'),
      shortcut: 'Esc',
      icon: <X size={14} />,
      action: () => clearSelection(side),
    },
    {
      id: 'sort-name',
      group: t('palette.group.files'),
      label: t('cmd.sortName'),
      icon: <ArrowUpDown size={14} />,
      action: () => sortBy(side, 'name'),
    },
    {
      id: 'sort-ext',
      group: t('palette.group.files'),
      label: t('cmd.sortExt'),
      icon: <ArrowUpDown size={14} />,
      action: () => sortBy(side, 'ext'),
    },
    {
      id: 'sort-size',
      group: t('palette.group.files'),
      label: t('cmd.sortSize'),
      icon: <ArrowUpDown size={14} />,
      action: () => sortBy(side, 'size'),
    },
    {
      id: 'sort-date',
      group: t('palette.group.files'),
      label: t('cmd.sortDate'),
      icon: <ArrowUpDown size={14} />,
      action: () => sortBy(side, 'date'),
    },
    {
      id: 'show-bookmarks',
      group: t('palette.group.bookmarks'),
      label: t('cmd.showBookmarks'),
      shortcut: 'Ctrl+D',
      icon: <BookmarkIcon size={14} />,
      action: () => setBookmarksOpen(true),
    },
    {
      id: 'add-bookmark',
      group: t('palette.group.bookmarks'),
      label: t('cmd.addBookmark'),
      shortcut: 'Ctrl+Shift+D',
      icon: <Star size={14} />,
      action: bmCurrent,
    },
    {
      id: 'lang-ru',
      group: t('palette.group.lang'),
      label: t('cmd.langRu'),
      hint: lang === 'ru' ? t('palette.current') : undefined,
      icon: <Languages size={14} />,
      action: () => setLang('ru'),
    },
    {
      id: 'lang-en',
      group: t('palette.group.lang'),
      label: t('cmd.langEn'),
      hint: lang === 'en' ? t('palette.current') : undefined,
      icon: <Languages size={14} />,
      action: () => setLang('en'),
    },
    ...THEMES.map((opt): PaletteCommand => ({
      id: `theme-${opt.id}`,
      group: t('palette.group.theme'),
      label: t(opt.labelKey),
      hint: theme === opt.id ? t('palette.current') : undefined,
      icon: <PaletteIcon size={14} />,
      action: () => setTheme(opt.id),
    })),
  ];

  return (
    <div className="app">
      <main className="panels">
        {renderPanel('left')}
        {renderPanel('right')}
      </main>

      <TerminalPanel
        open={terminalOpen}
        cwd={cursorDir(side)}
        restartTick={terminalTick}
        onClose={closeTerminal}
        onToast={addToast}
      />

      <footer className="hotkey-bar">
        <span>
          <kbd>F3</kbd> {t('hotkey.view')}
        </span>
        <span>
          <kbd>F4</kbd> {t('hotkey.edit')}
        </span>
        <span>
          <kbd>F5</kbd> {t('hotkey.copy')}
        </span>
        <span>
          <kbd>F6</kbd> {t('hotkey.move')}
        </span>
        <span>
          <kbd>F7</kbd> {t('hotkey.mkdir')}
        </span>
        <span>
          <kbd>F8</kbd> <kbd>Del</kbd> {t('hotkey.delete')}
        </span>
        <span>
          <kbd>Shift+F10</kbd> {t('hotkey.contextMenu')}
        </span>
        <span>
          <kbd>Ctrl+D</kbd> {t('hotkey.bookmarks')}
        </span>
        <span>
          <kbd>Ctrl+T</kbd> {t('hotkey.tab')}
        </span>
        <span>
          <kbd>Ctrl+`</kbd> {t('hotkey.terminal')}
        </span>
        <span className="hotkey-spacer" />
        <span className="hotkey-note">{t('hotkey.note')}</span>
        <button
          className="cmdk-btn"
          onClick={() => setCommandOpen(true)}
          title={t('app.commands')}
        >
          <CommandIcon size={12} />
          <span>{t('app.commands')}</span>
          <kbd>Ctrl+P</kbd>
        </button>
      </footer>

      {viewer ? (
        <Viewer
          state={viewer}
          onClose={() => {
            setViewer(null);
            refreshBoth();
            if (finderOpen) {
              setFinderFocus((n) => n + 1);
            }
          }}
          onToast={addToast}
        />
      ) : null}

      {dialog?.kind === 'copymove' ? (
        <CopyMoveDialog
          op={dialog.op}
          sources={dialog.sources}
          initialDest={dialog.dest}
          onClose={() => setDialog(null)}
          onDone={refreshBoth}
          onToast={addToast}
        />
      ) : null}

      {dialog?.kind === 'archive' ? (
        <ArchiveDialog
          sources={dialog.sources}
          initialPath={dialog.dest}
          onClose={() => setDialog(null)}
          onDone={() => refresh(side)}
          onToast={addToast}
        />
      ) : null}

      {dialog?.kind === 'mkdir' ? (
        <PromptDialog
          title={t('dialog.newFolder.title')}
          label={t('dialog.newFolder.label')}
          defaultValue={dialog.base}
          submitLabel={t('common.create')}
          onSubmit={(v) => void onMkdirSubmit(v)}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === 'newfile' ? (
        <PromptDialog
          title={t('dialog.newFile.title')}
          label={t('dialog.newFile.label')}
          defaultValue={dialog.base}
          submitLabel={t('common.create')}
          onSubmit={(v) => void onNewFileSubmit(v)}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === 'rename' ? (
        <PromptDialog
          title={t('dialog.rename.title')}
          label={t('dialog.rename.label')}
          defaultValue={dialog.base}
          submitLabel={t('common.rename')}
          onSubmit={(v) => void onRenameSubmit(v)}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {dialog?.kind === 'bulkrename' ? (
        <BulkRenameDialog
          entries={dialog.entries}
          onClose={() => setDialog(null)}
          onDone={() => refresh(side)}
          onToast={addToast}
        />
      ) : null}

      {dialog?.kind === 'delete' ? (
        <DeleteDialog
          targets={dialog.targets}
          names={dialog.names}
          onClose={() => setDialog(null)}
          onDone={refreshBoth}
          onToast={addToast}
        />
      ) : null}

      {bookmarksOpen ? (
        <BookmarksMenu
          bookmarks={bookmarks}
          currentPath={tab.path}
          onGo={(p) => {
            setBookmarksOpen(false);
            goTo(side, p);
          }}
          onAdd={addBookmark}
          onRemove={removeBookmark}
          onClose={() => setBookmarksOpen(false)}
        />
      ) : null}

      {drivesMenu ? (
        <DrivesMenu
          drives={drives}
          onPick={(p) => {
            const target = drivesMenu;
            setDrivesMenu(null);
            goTo(target, p);
          }}
          onClose={() => setDrivesMenu(null)}
        />
      ) : null}

      {commandOpen ? (
        <CommandPalette commands={commands} onClose={() => setCommandOpen(false)} />
      ) : null}

      {finderOpen ? (
        <Finder
          initialRoot={tab.path}
          onClose={() => setFinderOpen(false)}
          onOpen={openFound}
          onOpenFile={openFoundFile}
          focusSignal={finderFocus}
        />
      ) : null}

      <Toasts items={toasts} />
    </div>
  );
}
