import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, copyText, isWails, onFileDrop, onPasswordRequest } from './api';
import { useI18n } from './i18n';
import { applyTheme, detectTheme, persistTheme } from './theme';
import type { Theme } from './theme';
import Panel from './components/Panel';
import TerminalPanel from './components/TerminalPanel';
import Viewer from './components/Viewer';
import DiffViewer from './components/DiffViewer';
import Finder from './components/Finder';
import DialogHost from './components/DialogHost';
import type { Dialog } from './components/DialogHost';
import HotkeyBar from './components/HotkeyBar';
import { BookmarksMenu, DrivesMenu, Toasts, useToastState } from './components/menus';
import { CommandPalette } from './components/CommandPalette';
import { PasswordDialog } from './components/dialogs';
import OpsQueue from './components/OpsQueue';
import { useOpQueue } from './hooks/useOpQueue';
import { COMMANDER_MIME, type Row } from './components/FileTable';
import type {
  AppConfig,
  Bookmark,
  Drive,
  FoundEntry,
  NetLocation,
  OpResult,
  PanelState,
  PasswordPromptEvent,
  QueuedOp,
  Session,
  SessionTab,
  Side,
  SortKey,
  TabState,
  ViewerState,
  DiffState,
} from './types';
import {
  archiveFileOf,
  baseName,
  driveRootOf,
  formatCount,
  formatSize,
  hostDirOf,
  innerPathOf,
  isEditableArchiveDir,
  isEditableArchiveVirtualPath,
  isRemotePath,
  isVirtualPath,
  joinPath,
  parentOf,
  computeDirDiff,
  sortEntries,
  uid,
} from './utils';
import {
  activeTabOf,
  buildPanel,
  buildSession,
  makePanel,
  makeTab,
  rowsFor,
  updateTabIn,
} from './lib/panelState';
import { cursorRowClientPoint, focusPanelBody } from './lib/dom';
import { buildCommands } from './lib/commands';
import type { CommandActions } from './lib/commands';
import { useGlobalKeys } from './hooks/useGlobalKeys';

// pickDefaultDrive chooses a sensible fallback location when a saved path can
// no longer be reached: a fixed drive first, then any listed drive.
function pickDefaultDrive(drives: Drive[]): string | null {
  const fixed = drives.find((d) => d.kind === 'fixed');
  if (fixed) {
    return fixed.path;
  }
  return drives.length > 0 ? drives[0].path : null;
}

// resolveStartPath returns a usable start directory for a saved session path:
// the path itself while it still exists, otherwise the root of its drive when
// that drive is available, otherwise the default drive.
async function resolveStartPath(path: string, drives: Drive[], fallback: string): Promise<string> {
  if (!isWails() || !path) {
    return path || fallback;
  }
  try {
    if (await api.exists(path)) {
      return path;
    }
  } catch {
    // ignore and fall back to drive resolution
  }
  const root = driveRootOf(path);
  if (root && drives.some((d) => d.path.toLowerCase() === root.toLowerCase())) {
    return root;
  }
  return fallback;
}

// --------------------------------------------------------------------- app

export default function App() {
  const [panels, setPanels] = useState<Record<Side, PanelState>>({
    left: makePanel('C:\\'),
    right: makePanel('C:\\'),
  });
  const [side, setSide] = useState<Side>('left');
  const [drives, setDrives] = useState<Drive[]>([]);
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const [diff, setDiff] = useState<DiffState | null>(null);
  const [compareFile, setCompareFile] = useState<{ path: string; name: string } | null>(null);
  const [dirCompare, setDirCompare] = useState(false);
  const [highlightNew, setHighlightNew] = useState(() => localStorage.getItem('gc.highlightNew') !== 'false');
  const [newItemHours, setNewItemHours] = useState(() => {
    const v = localStorage.getItem('gc.newItemHours');
    return v ? parseInt(v, 10) : 24;
  });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPromptEvent | null>(null);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [locations, setLocations] = useState<NetLocation[]>([]);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [drivesMenu, setDrivesMenu] = useState<Side | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [finderOpen, setFinderOpen] = useState(false);
  const [finderFocus, setFinderFocus] = useState(0);
  const [terminalOpen, setTerminalOpen] = useState<Record<Side, boolean>>({
    left: false,
    right: false,
  });
  const [terminalTick, setTerminalTick] = useState<Record<Side, number>>({
    left: 0,
    right: 0,
  });
  const [booted, setBooted] = useState(false);
  const [pathEditTick, setPathEditTick] = useState(0);
  const [toasts, addToast] = useToastState();
  const { t, lang, setLang } = useI18n();
  const [theme, setTheme] = useState<Theme>(() => detectTheme());
  const [fileClipboard, setFileClipboard] = useState<{ paths: string[]; op: 'copy' | 'move' } | null>(null);

  useEffect(() => {
    localStorage.setItem('gc.highlightNew', String(highlightNew));
  }, [highlightNew]);

  useEffect(() => {
    localStorage.setItem('gc.newItemHours', String(newItemHours));
  }, [newItemHours]);

  const leftFilterRef = useRef<HTMLInputElement>(null);
  const rightFilterRef = useRef<HTMLInputElement>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const panelsRef = useRef(panels);
  const sideRef = useRef<Side>(side);
  panelsRef.current = panels;
  sideRef.current = side;

  // Apply the theme to <html> and persist it whenever it changes.
  useEffect(() => {
    applyTheme(theme);
    persistTheme(theme);
  }, [theme]);

  // Archive password prompts (7z/rar) arrive while a read operation is
  // blocked; they are answered through a modal rendered above everything
  // else, without disturbing any dialog that is already open.
  useEffect(() => {
    if (!isWails()) {
      return;
    }
    return onPasswordRequest((e) => setPasswordPrompt(e));
  }, []);

  // ------------------------------------------------------------ loading

  const load = useCallback(
    async (
      s: Side,
      tabId: string,
      path: string,
      opts: { push?: boolean; histIndex?: number; showHidden?: boolean; focusName?: string } = {},
    ) => {
      const pushing = opts.push !== false;
      const sh =
        opts.showHidden ??
        panelsRef.current[s].tabs.find((t) => t.id === tabId)?.showHidden ??
        false;
      setPanels((prev) => ({
        ...prev,
        [s]: updateTabIn(prev[s], tabId, (t) => ({
          ...t,
          path,
          loading: true,
          error: '',
          filter: '',
          selected: [],
          computing: false,
          sizeInfo: null,
          cursorMem: { ...t.cursorMem, [t.path]: t.cursor },
          history: pushing ? [...t.history.slice(0, t.histIndex + 1), path] : t.history,
          histIndex: pushing
            ? t.history.slice(0, t.histIndex + 1).length
            : opts.histIndex ?? t.histIndex,
        })),
      }));
      try {
        const res = await api.list(path, sh);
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
            const maxIndex = Math.max(0, count - 1);
            let nextCursor =
              remembered !== undefined
                ? Math.max(0, Math.min(remembered, maxIndex))
                : Math.min(parentRow, maxIndex);
            if (opts.focusName) {
              const sorted = sortEntries(entries, t.sort.key, t.sort.dir);
              const idx = sorted.findIndex((e) => e.name === opts.focusName);
              if (idx >= 0) {
                nextCursor = idx + parentRow;
              }
            }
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
            computing: false,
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
      let drives: Drive[] = [];
      let cfg: AppConfig = { bookmarks: [] };
      try {
        if (isWails()) {
          home = await api.homeDir();
          cfg = await api.loadConfig();
          // Locations carry network credentials; the backend needs them before
          // Drives() lists the saved locations as pseudo-drives.
          const locs = cfg.locations ?? [];
          await api.netSetLocations(locs);
          setLocations(locs);
          drives = await api.drives();
          setDrives(drives);
        }
      } catch {
        // standalone browser mode: keep defaults
      }
      setBookmarks(cfg.bookmarks ?? []);

      const sess: Session | undefined = cfg.session;
      const leftSess = sess?.left ?? [];
      const rightSess = sess?.right ?? [];
      const defaultDrive = pickDefaultDrive(drives) ?? home;
      // A remembered directory may have been deleted or live on a drive that
      // is no longer present; resolve each saved tab so startup never lands
      // on a missing path.
      const sanitizeTabs = async (tabs: SessionTab[]): Promise<SessionTab[]> =>
        Promise.all(
          tabs.map(async (t) => {
            if (!t.path) {
              return t;
            }
            const resolved = await resolveStartPath(t.path, drives, defaultDrive);
            return resolved === t.path ? t : { ...t, path: resolved };
          }),
        );
      const leftTabs = isWails() ? await sanitizeTabs(leftSess) : leftSess;
      const rightTabs = isWails() ? await sanitizeTabs(rightSess) : rightSess;

      const leftPath = leftTabs.find((t) => t.path)?.path ?? home;
      const rightPath = rightTabs.find((t) => t.path)?.path ?? leftPath;

      const left = buildPanel(leftTabs, leftPath);
      const right = buildPanel(rightTabs, rightPath);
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

  // Persist config (bookmarks, network locations and session state), debounced.
  useEffect(() => {
    if (!booted || !isWails()) {
      return;
    }
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void api
        .saveConfig({ bookmarks, locations, session: buildSession(panels) })
        .catch(() => undefined);
    }, 700);
  }, [bookmarks, locations, panels, booted]);

  // Keep the latest state reachable for a best-effort flush when the window
  // closes, so anything within the debounce window is not lost.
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
        .saveConfig({ bookmarks: latest.bookmarks, locations: latest.locations, session: buildSession(latest.panels) })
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
    (
      entry: FoundEntry,
      edit: boolean,
      searchText?: string,
      caseSensitive?: boolean,
      regexp?: boolean,
    ) => {
      if (entry.isDir) {
        return;
      }
      const virtual = isVirtualPath(entry.path);
      if (edit && virtual && !isEditableArchiveVirtualPath(entry.path)) {
        addToast(t('toast.editArchiveDisabled'), 'error');
        return;
      }
      setViewer({
        path: entry.path,
        name: entry.name,
        edit,
        virtual,
        searchText,
        caseSensitive,
        regexp,
      });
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
    (s: Side, focusName?: string) => {
      const t = activeTabOf(panels[s]);
      if (t) {
        return load(s, t.id, t.path, { push: false, focusName });
      }
      return Promise.resolve();
    },
    [load, panels],
  );

  const refreshBoth = useCallback(async () => {
    await refresh('left');
    await refresh('right');
  }, [refresh]);

  const focusOnName = useCallback(
    async (name: string) => {
      await refresh(side, name);
    },
    [refresh, side],
  );

  // handleOpFinished reacts to a queued operation reaching a finished state:
  // both panels are resynced (a partial copy/delete still changes listings) and
  // the outcome is toasted. Conflicts wait for a queue-panel decision instead.
  const handleOpFinished = useCallback(
    (op: QueuedOp) => {
      refreshBoth();
      if (op.state === 'conflict') {
        return;
      }
      const title = (() => {
        switch (op.kind) {
          case 'copy':
            return t('op.copy.title');
          case 'move':
            return t('op.move.title');
          case 'delete':
            return t('dialog.delete.title');
          case 'extract':
            return t('op.extract.title');
          case 'archive':
            return t('op.archive.title');
          default:
            return t('op.archiveEdit.title');
        }
      })();
      if (op.state === 'done') {
        const skipped = op.result?.skipped?.length ?? 0;
        if (skipped > 0) {
          addToast(
            t(op.kind === 'delete' ? 'toast.deletedSkipped' : 'toast.opDoneSkipped', {
              op: title,
              n: formatCount(skipped),
            }),
            'info',
          );
        } else {
          addToast(t(op.kind === 'delete' ? 'toast.deleted' : 'toast.opDone', { op: title }), 'info');
        }
        return;
      }
      if (op.state === 'error') {
        addToast(op.result?.error ?? t('dialog.unknownError'), 'error');
        return;
      }
      addToast(t('dialog.canceled'), 'info');
    },
    [addToast, t, refreshBoth],
  );

  // The backend operation queue: state snapshot, per-op progress and the
  // prompt of the running operation, rendered as a docked panel below the
  // file panels.
  const opQueue = useOpQueue({ onFinished: handleOpFinished });
  const { ops, progressOf, prompt, setPrompt, register, whenDone } = opQueue;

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

  const selectedDirPaths = useMemo(() => {
    return tab.selected
      .map((name) => tab.entries.find((e) => e.name === name))
      .filter((e) => e?.isDir)
      .map((e) => joinPath(tab.path, e!.name));
  }, [tab.selected, tab.entries, tab.path]);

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
      if (edit && virtual && !isEditableArchiveVirtualPath(cur.path)) {
        addToast(t('toast.editArchiveDisabled'), 'error');
        return;
      }
      setViewer({ path: cur.path, name: baseName(cur.path), edit, virtual });
    },
    [addToast, cursorEntry, t],
  );

  const startSelectForCompare = useCallback(() => {
    const cur = cursorEntry();
    if (!cur || cur.isDir) {
      addToast(t('toast.thisIsFolder'), 'error');
      return;
    }
    setCompareFile({ path: cur.path, name: cur.name });
    addToast(`${t('toast.selectedForCompare')}: ${cur.name}`, 'info');
  }, [addToast, cursorEntry, t]);

  const startCompareForSelected = useCallback(() => {
    if (!compareFile) {
      addToast(t('toast.noCompareFile'), 'error');
      return;
    }
    const cur = cursorEntry();
    if (!cur || cur.isDir) {
      addToast(t('toast.thisIsFolder'), 'error');
      return;
    }
    if (compareFile.path === cur.path) {
      addToast(t('toast.sameFile'), 'error');
      return;
    }
    setDiff({
      left: compareFile,
      right: { path: cur.path, name: cur.name },
    });
  }, [addToast, compareFile, cursorEntry, t]);

  const startSetNewItemHours = useCallback(() => {
    setDialog({ kind: 'newitemhours', defaultValue: String(newItemHours) });
  }, [newItemHours]);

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

  // deleteMovedSources removes the originals after a move into an archive:
  // real files are deleted, entries inside editable archives are removed with
  // an archive edit. Both run through the queue; the queue panel reports the
  // outcome. Sources in read-only archives are kept, so such a move degrades
  // to a copy.
  const deleteMovedSources = useCallback(async (sources: string[]) => {
    const real = sources.filter((p) => !isVirtualPath(p));
    if (real.length > 0) {
      await api.queueDelete({ opId: uid(), paths: real, recycle: false });
    }
    const byArchive = new Map<string, string[]>();
    for (const p of sources) {
      if (!isVirtualPath(p) || !isEditableArchiveVirtualPath(p) || !innerPathOf(p)) {
        continue;
      }
      const archive = archiveFileOf(p)!;
      const list = byArchive.get(archive) ?? [];
      list.push(innerPathOf(p));
      byArchive.set(archive, list);
    }
    for (const [archive, deletes] of byArchive) {
      await api.queueArchiveEdit({
        opId: uid(),
        archive,
        deletes,
        renames: [],
        newDirs: [],
        adds: [],
        mode: 'ask',
      });
    }
  }, []);

  // startArchiveAdd routes a copy/move whose destination lives inside an
  // editable archive: the sources are added with an archive edit, and a move
  // removes the originals afterwards.
  const startArchiveAdd = useCallback(
    (op: 'copy' | 'move', sources: string[], destDir: string) => {
      const archive = archiveFileOf(destDir);
      if (!archive || !isEditableArchiveDir(destDir)) {
        addToast(t('toast.cannotPasteToVirtual'), 'error');
        return;
      }
      if (op === 'move') {
        // Moving a folder into itself (or into its own subtree) inside the
        // same archive would delete the freshly added copy afterwards.
        const dest = innerPathOf(destDir);
        for (const s of sources) {
          if (isVirtualPath(s) && archiveFileOf(s) === archive) {
            const src = innerPathOf(s);
            if (src && (dest === src || dest.startsWith(src + '/'))) {
              addToast(t('toast.cannotMoveIntoItself'), 'error');
              return;
            }
          }
        }
      }
      setDialog({
        kind: 'archiveadd',
        op,
        archive,
        destDir: innerPathOf(destDir),
        sources,
        afterMove: op === 'move' ? () => deleteMovedSources(sources) : undefined,
      });
    },
    [addToast, deleteMovedSources, t],
  );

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
      if (otherTab && isVirtualPath(otherTab.path) && isEditableArchiveDir(otherTab.path)) {
        // The other panel browses inside an editable archive: copy/move
        // directly into it instead of falling back to the host folder.
        startArchiveAdd(op, sources, otherTab.path);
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
    [addToast, cursorEntry, otherTab, selectedPaths, startArchiveAdd, t],
  );

  const startSync = useCallback(async () => {
    const srcTab = activeTabOf(panels[side]);
    const dstTab = activeTabOf(panels[otherSide]);
    if (!srcTab || !dstTab) {
      return;
    }
    if (isVirtualPath(dstTab.path)) {
      addToast(t('toast.cannotSyncToVirtual'), 'error');
      return;
    }
    const diff = computeDirDiff(srcTab.entries, dstTab.entries);
    const names =
      side === 'left'
        ? [...diff.leftOnly, ...diff.leftNewer]
        : [...diff.rightOnly, ...diff.rightNewer];
    if (names.length === 0) {
      addToast(t('toast.syncNothing'), 'info');
      return;
    }
    const opId = uid();
    await api.queueRun({
      opId,
      op: 'copy',
      sources: names.map((n) => joinPath(srcTab.path, n)),
      destDir: dstTab.path,
      mode: 'newer',
    });
    const res = await whenDone(opId);
    if (res.ok) {
      const skipped = res.skipped?.length ?? 0;
      if (skipped > 0) {
        addToast(t('toast.syncDoneSkipped', { n: formatCount(skipped) }), 'info');
      } else {
        addToast(t('toast.syncDone', { n: formatCount(names.length) }), 'info');
      }
    } else if (res.canceled) {
      addToast(t('dialog.canceled'), 'info');
    } else {
      addToast(res.error ?? t('toast.syncFailed'), 'error');
    }
  }, [addToast, panels, side, otherSide, t, whenDone]);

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

  const startExtract = useCallback(
    (folder: boolean) => {
      const sources = selectedPaths();
      if (sources.length === 0) {
        return;
      }
      const isArchiveSource = (p: string) => {
        if (isVirtualPath(p)) {
          return true;
        }
        const name = baseName(p);
        return tab.entries.some((e) => e.name === name && e.isArchive);
      };
      if (sources.some((p) => !isArchiveSource(p))) {
        addToast(t('toast.extractNotArchive'), 'error');
        return;
      }
      const dest = isVirtualPath(tab.path) ? hostDirOf(tab.path) ?? '' : tab.path;
      setDialog({ kind: 'extract', sources, dest, folder });
    },
    [addToast, selectedPaths, tab.entries, tab.path, t],
  );

  const startMkdir = useCallback(() => {
    if (isVirtualPath(tab.path) && !isEditableArchiveDir(tab.path)) {
      addToast(t('toast.cannotCreateFolderInArchive'), 'error');
      return;
    }
    setDialog({ kind: 'mkdir', base: t('dialog.defaultNewFolder') });
  }, [addToast, tab.path, t]);

  const startNewFile = useCallback(() => {
    if (isVirtualPath(tab.path) && !isEditableArchiveDir(tab.path)) {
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
      // Entries can be deleted only when they all live in the same editable
      // archive (no nested archives on the way).
      const archives = [
        ...new Set(paths.filter((p) => isVirtualPath(p)).map((p) => archiveFileOf(p) ?? '')),
      ];
      const editable =
        paths.every((p) => isVirtualPath(p)) &&
        archives.length === 1 &&
        paths.every((p) => isEditableArchiveVirtualPath(p) && innerPathOf(p) !== '');
      if (!editable) {
        addToast(t('toast.cannotDeleteInArchive'), 'error');
        return;
      }
      setDialog({ kind: 'archivedelete', archive: archives[0], targets: paths });
      return;
    }
    setDialog({ kind: 'delete', targets: paths, names: paths.map((p) => baseName(p)) });
  }, [addToast, selectedPaths, t]);

  const startRename = useCallback(() => {
    const cur = cursorEntry();
    if (!cur) {
      return;
    }
    if (
      isVirtualPath(cur.path) &&
      (!isEditableArchiveVirtualPath(cur.path) || !innerPathOf(cur.path))
    ) {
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

  const startProperties = useCallback(() => {
    const cur = cursorEntry();
    if (!cur) {
      return;
    }
    setDialog({ kind: 'properties', path: cur.path });
  }, [cursorEntry]);

  // copyPaths copies the selected paths (or the cursor entry) to the clipboard,
  // either in full or as bare names.
  const copyPaths = useCallback(
    async (names: boolean) => {
      const paths = selectedPaths();
      if (paths.length === 0) {
        return;
      }
      const text = names ? paths.map((p) => baseName(p)).join('\n') : paths.join('\n');
      const ok = await copyText(text);
      addToast(
        ok ? t('toast.copied', { n: formatCount(paths.length) }) : t('toast.copyFailed'),
        ok ? 'info' : 'error',
      );
    },
    [addToast, selectedPaths, t],
  );

  const clipboardCopy = useCallback(() => {
    const paths = selectedPaths();
    if (paths.length === 0) {
      return;
    }
    setFileClipboard({ paths, op: 'copy' });
    addToast(t('toast.copied', { n: formatCount(paths.length) }), 'info');
  }, [selectedPaths, addToast, t]);

  const clipboardCut = useCallback(() => {
    const paths = selectedPaths();
    if (paths.length === 0) {
      return;
    }
    // Virtual paths may be cut as well: pasting into an editable archive
    // moves them, pasting elsewhere degrades to a copy.
    setFileClipboard({ paths, op: 'move' });
    addToast(t('toast.cut', { n: formatCount(paths.length) }), 'info');
  }, [selectedPaths, addToast, t]);

  const clipboardPaste = useCallback(() => {
    if (!fileClipboard || fileClipboard.paths.length === 0) {
      addToast(t('toast.clipboardEmpty'), 'info');
      return;
    }
    const tab = activeTabOf(panels[side]);
    if (!tab) {
      return;
    }
    if (isVirtualPath(tab.path)) {
      // Pasting into an editable archive adds the sources with an archive
      // edit (moves remove the originals afterwards).
      startArchiveAdd(fileClipboard.op, fileClipboard.paths, tab.path);
      return;
    }
    // Moving out of an archive is not supported; degrade to a copy so the
    // originals stay in the archive.
    const op =
      fileClipboard.op === 'move' && fileClipboard.paths.some((p) => isVirtualPath(p))
        ? 'copy'
        : fileClipboard.op;
    // Enqueue directly: conflicts and locked files are resolved by the queue
    // prompt while the operation runs. A cut clipboard is cleared once the
    // move succeeds.
    const opId = uid();
    void api.queueRun({ opId, op, sources: fileClipboard.paths, destDir: tab.path, mode: 'ask' });
    if (op === 'move') {
      register(opId, (res) => {
        if (res.ok) {
          setFileClipboard(null);
        }
      });
    }
  }, [fileClipboard, panels, side, addToast, startArchiveAdd, register, t]);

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
    (s: Side, advance = true) => {
      const rows = rowsFor(panels[s]);
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      const row = rows[t.cursor];
      if (row?.entry) {
        toggleSelect(s, row.entry.name);
        if (advance) {
          moveCursor(s, 1);
        }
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

  const toggleHidden = useCallback(
    (s: Side) => {
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      const next = !t.showHidden;
      setPanels((prev) => ({
        ...prev,
        [s]: updateTabIn(prev[s], t.id, (tab) => ({ ...tab, showHidden: next })),
      }));
      void load(s, t.id, t.path, { push: false, showHidden: next });
    },
    [load, panels],
  );

  const computeSize = useCallback(
    (s: Side, allSelected: boolean) => {
      const t = activeTabOf(panels[s]);
      if (!t) {
        return;
      }
      const paths =
        allSelected && t.selected.length > 0
          ? t.selected.map((n) => joinPath(t.path, n))
          : (() => {
              const row = rowsFor(panels[s])[t.cursor];
              return row?.entry ? [joinPath(t.path, row.entry.name)] : [];
            })();
      if (paths.length === 0) {
        return;
      }
      mutate(s, (tab) => ({ ...tab, computing: true, sizeInfo: null }));
      api
        .size(paths)
        .then((res) => {
          mutate(s, (tab) =>
            tab.id === t.id
              ? { ...tab, computing: false, sizeInfo: res.error ? null : res }
              : tab,
          );
          if (res.error) {
            addToast(res.error, 'error');
          }
        })
        .catch((e: unknown) => {
          mutate(s, (tab) => (tab.id === t.id ? { ...tab, computing: false } : tab));
          addToast(String(e), 'error');
        });
    },
    [mutate, panels, addToast],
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

  // saveLocations applies a new set of network locations: the backend drops
  // connections of removed or changed entries, and the drives list refreshes
  // so the pseudo-drives follow. Persistence happens via the config effect.
  const saveLocations = useCallback(
    (locs: NetLocation[]) => {
      setLocations(locs);
      if (isWails()) {
        void api
          .netSetLocations(locs)
          .then(() => api.drives())
          .then((d) => setDrives(d))
          .catch(() => undefined);
      }
    },
    [],
  );

  const bmCurrent = useCallback(() => {
    addBookmark({ id: uid(), label: baseName(tab.path) || tab.path, path: tab.path });
  }, [addBookmark, tab.path]);

  // -------------------------------------------------------------- terminal

  // panelDir is the real directory the terminal should start in: the panel's
  // current folder (network locations and virtual paths fall back accordingly).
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
      return isRemotePath(current.path) ? '' : current.path;
    },
    [panels],
  );

  const closeTerminal = useCallback((s: Side) => {
    setTerminalOpen((prev) => (prev[s] ? { ...prev, [s]: false } : prev));
    focusPanelBody(s);
  }, []);

  const toggleTerminal = useCallback(() => {
    if (terminalOpen[side]) {
      setTerminalOpen((prev) => ({ ...prev, [side]: false }));
      focusPanelBody(side);
    } else {
      setTerminalOpen((prev) => ({ ...prev, [side]: true }));
    }
  }, [side, terminalOpen]);

  const terminalHere = useCallback(() => {
    setTerminalTick((prev) => ({ ...prev, [side]: prev[side] + 1 }));
    setTerminalOpen((prev) => ({ ...prev, [side]: true }));
  }, [side]);

  // -------------------------------------------------------- keyboard core

  const openCommands = useCallback(() => setCommandOpen(true), []);

  // refreshDrives reloads the drive list (local disks, saved network
  // locations and attached MTP devices) so newly plugged-in phones appear
  // without restarting the app.
  const refreshDrives = useCallback(() => {
    if (!isWails()) {
      return;
    }
    void api
      .drives()
      .then((d) => setDrives(d))
      .catch(() => {});
  }, []);

  // Refresh disks and phones every time the drive menu opens, so devices
  // plugged in or removed after launch show up in the list.
  useEffect(() => {
    if (drivesMenu) {
      refreshDrives();
    }
  }, [drivesMenu, refreshDrives]);

  useGlobalKeys({
    overlayOpen: Boolean(
      viewer || diff || dialog || passwordPrompt || bookmarksOpen || drivesMenu || commandOpen || finderOpen,
    ),
    terminalOpen: terminalOpen.left || terminalOpen.right,
    side,
    otherSide,
    panels,
    leftFilterRef,
    rightFilterRef,
    actions: {
      toggleTerminal,
      openCommands,
      editPath: () => setPathEditTick((x) => x + 1),
      focusSide: setSide,
      openBookmarks: () => setBookmarksOpen(true),
      openDrivesMenu: setDrivesMenu,
      openFinder: () => setFinderOpen(true),
      cycleTab,
      newTab,
      closeTab,
      addBookmarkCurrent: bmCurrent,
      clearSelection,
      selectAll,
      refresh,
      goTo,
      historyGo,
      startArchive,
      startExtract,
      openContextMenu: openCursorContextMenu,
      calcSize: computeSize,
      toggleHidden,
      moveCursor,
      setCursor,
      activateRow,
      goUp,
      toggleSelectAtCursor,
      openViewer,
      startNewFile,
      startCopyMove,
      startBulkRename,
      startRename,
      startMkdir,
      startDelete,
      startProperties,
      copyPath: () => void copyPaths(false),
      setFilter,
      clipboardCopy,
      clipboardCut,
      clipboardPaste,
    },
  });

  // ---------------------------------------------------- drag and drop

  const handleRowDragStart = useCallback(
    (s: Side, row: Row, e: React.DragEvent) => {
      const t = activeTabOf(panels[s]);
      if (!t || !row.entry) {
        return;
      }
      const names = t.selected.includes(row.entry.name) ? t.selected : [row.entry.name];
      if (names.length === 0) {
        return;
      }
      const paths = names.map((n) => joinPath(t.path, n));
      const payload = JSON.stringify({ side: s, paths });
      e.dataTransfer.setData(COMMANDER_MIME, payload);
      e.dataTransfer.setData('text/plain', paths.join('\n'));
      e.dataTransfer.effectAllowed = 'copyMove';
    },
    [panels],
  );

  const handleDropRow = useCallback(
    (targetSide: Side, row: Row | null, e: React.DragEvent) => {
      const targetTab = activeTabOf(panels[targetSide]);
      if (!targetTab) {
        return;
      }
      const data = e.dataTransfer.getData(COMMANDER_MIME);
      if (!data) {
        return;
      }
      let payload: { side?: Side; paths?: string[] } = {};
      try {
        payload = JSON.parse(data) as typeof payload;
      } catch {
        return;
      }
      const sourcePaths = payload.paths ?? [];
      if (sourcePaths.length === 0) {
        return;
      }
      const sourceSide = payload.side ?? 'left';

      let destDir: string;
      if (row?.entry?.isDir) {
        destDir = joinPath(targetTab.path, row.entry.name);
      } else {
        destDir = targetTab.path;
      }

      const mergingIntoSelf =
        sourceSide === targetSide && sourcePaths.length === 1 && sourcePaths[0] === destDir;
      if (mergingIntoSelf) {
        return;
      }

      let op: 'copy' | 'move' = e.ctrlKey ? 'copy' : 'move';
      if (isVirtualPath(destDir) && isEditableArchiveDir(destDir)) {
        // Dropping into an editable archive adds the sources with an archive
        // edit (moves remove the originals afterwards).
        startArchiveAdd(op, sourcePaths, destDir);
        return;
      }
      if (op === 'move' && sourcePaths.some((p) => isVirtualPath(p))) {
        op = 'copy';
      }
      if (isVirtualPath(destDir)) {
        const host = hostDirOf(destDir);
        if (host) {
          destDir = host;
        }
      }

      setDialog({ kind: 'copymove', op, sources: sourcePaths, dest: destDir });
    },
    [panels, startArchiveAdd],
  );

  // External OS file drop (e.g. from Explorer).
  useEffect(() => {
    if (!isWails()) {
      return;
    }
    const cancel = onFileDrop((x, y, paths) => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      const panelEl = el?.closest<HTMLElement>('[data-side]');
      const targetSide = (panelEl?.dataset.side as Side) ?? sideRef.current;
      const rowEl = el?.closest<HTMLElement>('[data-entry-path]');
      const rowPath = rowEl?.dataset.entryPath;
      const rowIsDir = rowEl?.dataset.entryDir === '1';
      const t = activeTabOf(panelsRef.current[targetSide]);
      if (!t) {
        return;
      }
      let destDir = rowPath && rowIsDir ? rowPath : t.path;
      if (isVirtualPath(destDir) && isEditableArchiveDir(destDir)) {
        // Files dropped from the OS into an editable archive are added with
        // an archive edit.
        startArchiveAdd('copy', paths, destDir);
        return;
      }
      if (isVirtualPath(destDir)) {
        const host = hostDirOf(destDir);
        if (host) {
          destDir = host;
        }
      }
      setDialog({ kind: 'copymove', op: 'copy', sources: paths, dest: destDir });
    });
    return cancel;
  }, [startArchiveAdd]);

  // ------------------------------------------------------------- rendering

  const leftRows = useMemo(() => rowsFor(panels.left), [panels.left]);
  const rightRows = useMemo(() => rowsFor(panels.right), [panels.right]);

  const leftEntriesForDiff = activeTabOf(panels.left)?.entries;
  const rightEntriesForDiff = activeTabOf(panels.right)?.entries;
  const dirDiff = useMemo(() => {
    if (!leftEntriesForDiff || !rightEntriesForDiff) {
      return null;
    }
    return computeDirDiff(leftEntriesForDiff, rightEntriesForDiff);
  }, [leftEntriesForDiff, rightEntriesForDiff]);

  const leftDiffMap = useMemo(() => {
    if (!dirCompare || !dirDiff) {
      return undefined;
    }
    const map: Record<string, string> = {};
    dirDiff.leftOnly.forEach((n) => (map[n] = 'only'));
    dirDiff.leftNewer.forEach((n) => (map[n] = 'newer'));
    dirDiff.rightNewer.forEach((n) => (map[n] = 'older'));
    dirDiff.different.forEach((n) => (map[n] = 'diff'));
    return map;
  }, [dirCompare, dirDiff]);

  const rightDiffMap = useMemo(() => {
    if (!dirCompare || !dirDiff) {
      return undefined;
    }
    const map: Record<string, string> = {};
    dirDiff.rightOnly.forEach((n) => (map[n] = 'only'));
    dirDiff.rightNewer.forEach((n) => (map[n] = 'newer'));
    dirDiff.leftNewer.forEach((n) => (map[n] = 'older'));
    dirDiff.different.forEach((n) => (map[n] = 'diff'));
    return map;
  }, [dirCompare, dirDiff]);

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
        onToggleHidden={() => toggleHidden(s)}
        onRowDragStart={(row, e) => handleRowDragStart(s, row, e)}
        onDropRow={(row, e) => handleDropRow(s, row, e)}
        onNewTab={() => newTab(s)}
        onCloseTab={() => closeTab(s)}
        onSelectTab={(index) => selectTab(s, index)}
        diffMap={s === 'left' ? leftDiffMap : rightDiffMap}
        highlightNew={highlightNew}
        newItemHours={newItemHours}
        filterRef={s === 'left' ? leftFilterRef : rightFilterRef}
        pathEditTick={pathEditTick}
      />
    );
  };

  // Command palette actions. Built fresh each render so the entries always
  // close over the current handlers, active side and language.
  const commandActions: CommandActions = {
    goUp: () => goUp(side),
    editPath: () => setPathEditTick((x) => x + 1),
    switchPanel: () => setSide(otherSide),
    focusLeft: () => setSide('left'),
    focusRight: () => setSide('right'),
    refresh: () => refresh(side),
    refreshBoth,
    find: () => setFinderOpen(true),
    drivesLeft: () => setDrivesMenu('left'),
    drivesRight: () => setDrivesMenu('right'),
    newTab: () => newTab(side),
    closeTab: () => closeTab(side),
    nextTab: () => cycleTab(side, 1),
    prevTab: () => cycleTab(side, -1),
    view: () => openViewer(false),
    edit: () => openViewer(true),
    copy: () => startCopyMove('copy', false),
    move: () => startCopyMove('move', false),
    archive: startArchive,
    extractAll: () => startExtract(true),
    extractHere: () => startExtract(false),
    newFolder: startMkdir,
    newFile: startNewFile,
    rename: startRename,
    bulkRename: startBulkRename,
    del: startDelete,
    properties: startProperties,
    copyPath: () => void copyPaths(false),
    copyName: () => void copyPaths(true),
    contextMenu: openCursorContextMenu,
    toggleTerminal,
    terminalHere,
    selectAll: () => selectAll(side),
    clearSelection: () => clearSelection(side),
    sort: (key) => sortBy(side, key),
    showBookmarks: () => setBookmarksOpen(true),
    addBookmark: bmCurrent,
    showNetwork: () => setDialog({ kind: 'network' }),
    setLang,
    setTheme,
    calcSize: () => computeSize(side, true),
    toggleHidden: () => toggleHidden(side),
    selectForCompare: startSelectForCompare,
    compareForSelected: startCompareForSelected,
    syncDirs: startSync,
    toggleDirCompare: () => setDirCompare((v) => !v),
    toggleHighlightNew: () => setHighlightNew((v) => !v),
    setNewItemHours: startSetNewItemHours,
  };

  const commands = buildCommands(t, { lang, theme, terminalOpen: terminalOpen[side] }, commandActions);

  return (
    <div className="app">
      <main className="panels">
        {(['left', 'right'] as Side[]).map((s) => (
          <div className="panel-col" key={s}>
            {renderPanel(s)}
            <TerminalPanel
              open={terminalOpen[s]}
              cwd={cursorDir(s)}
              restartTick={terminalTick[s]}
              onClose={() => closeTerminal(s)}
              onToast={addToast}
            />
          </div>
        ))}
      </main>

      <OpsQueue ops={ops} progressOf={progressOf} prompt={prompt} onPrompt={setPrompt} />

      <HotkeyBar onOpenCommands={openCommands} />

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

      {diff ? (
        <DiffViewer state={diff} onClose={() => setDiff(null)} />
      ) : null}

      <DialogHost
        dialog={dialog}
        dir={tab.path}
        locations={locations}
        onClose={() => setDialog(null)}
        onRefresh={() => refresh(side)}
        onRefreshBoth={refreshBoth}
        onFocusName={focusOnName}
        onOpEnqueued={(opId, after) => {
          if (after) {
            register(opId, after);
          }
        }}
        onOpenViewer={setViewer}
        onToast={addToast}
        onSetNewItemHours={(h) => setNewItemHours(h)}
        onSaveLocations={saveLocations}
      />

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
          onAddNetwork={() => {
            setDrivesMenu(null);
            setDialog({ kind: 'network' });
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
          selectedRoots={selectedDirPaths}
          onClose={() => setFinderOpen(false)}
          onOpen={openFound}
          onOpenFile={openFoundFile}
          focusSignal={finderFocus}
        />
      ) : null}

      {passwordPrompt ? (
        <PasswordDialog
          name={passwordPrompt.name}
          onSubmit={(pw) => {
            void api.resolvePassword(passwordPrompt.id, pw);
            setPasswordPrompt(null);
          }}
          onCancel={() => {
            void api.resolvePassword(passwordPrompt.id, '');
            setPasswordPrompt(null);
          }}
        />
      ) : null}

      <Toasts items={toasts} />
    </div>
  );
}
