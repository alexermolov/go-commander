import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api, isWails, onPasswordRequest } from "./api";
import { useI18n } from "./i18n";
import { applyTheme, detectTheme, persistTheme } from "./theme";
import type { Theme } from "./theme";
import Panel from "./components/Panel";
import TerminalPanel from "./components/TerminalPanel";
import Viewer from "./components/Viewer";
import DiffViewer from "./components/DiffViewer";
import Finder from "./components/Finder";
import DialogHost from "./components/DialogHost";
import type { Dialog } from "./components/DialogHost";
import HotkeyBar from "./components/HotkeyBar";
import {
  BookmarksMenu,
  DrivesMenu,
  Toasts,
  useToastState,
} from "./components/menus";
import { CommandPalette } from "./components/CommandPalette";
import { PasswordDialog } from "./components/dialogs";
import OpsQueue from "./components/OpsQueue";
import { useOpQueue } from "./hooks/useOpQueue";
import type { Row } from "./components/FileTable";
import type {
  AppConfig,
  Drive,
  FoundEntry,
  NetLocation,
  OpResult,
  PasswordPromptEvent,
  QueuedOp,
  Session,
  Side,
  ViewerState,
  DiffState,
} from "./types";
import {
  archiveFileOf,
  baseName,
  formatCount,
  formatSize,
  innerPathOf,
  isEditableArchiveVirtualPath,
  isVirtualPath,
  joinPath,
  parentOf,
  computeDirDiff,
} from "./utils";
import { activeTabOf, buildPanel, rowsFor } from "./lib/panelState";
import { cursorRowClientPoint } from "./lib/dom";
import { buildCommands } from "./lib/commands";
import type { CommandActions } from "./lib/commands";
import { useGlobalKeys } from "./hooks/useGlobalKeys";
import { usePanelNavigation } from "./hooks/usePanelNavigation";
import { useSessionPersistence } from "./hooks/useSessionPersistence";
import { useFsWatch } from "./hooks/useFsWatch";
import { useDragAndDrop } from "./hooks/useDragAndDrop";
import { useFileActions } from "./hooks/useFileActions";
import { useBookmarks } from "./hooks/useBookmarks";
import { useTerminal } from "./hooks/useTerminal";
import { useComputeSize } from "./hooks/useComputeSize";
import { pickDefaultDrive, sanitizeSessionTabs } from "./lib/startup";

// --------------------------------------------------------------------- app

export default function App() {
  const {
    panels,
    setPanels,
    side,
    setSide,
    tab,
    otherSide,
    otherTab,
    mutate,
    setCursor,
    moveCursor,
    load,
    goTo,
    goUp,
    refresh,
    refreshBoth,
    historyGo,
    revealFile,
    toggleHidden,
    newTab,
    closeTab,
    selectTab,
    cycleTab,
    sortBy,
    setFilter,
  } = usePanelNavigation();
  const [drives, setDrives] = useState<Drive[]>([]);
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const [diff, setDiff] = useState<DiffState | null>(null);
  const [compareFile, setCompareFile] = useState<{
    path: string;
    name: string;
  } | null>(null);
  const [dirCompare, setDirCompare] = useState(false);
  const [highlightNew, setHighlightNew] = useState(
    () => localStorage.getItem("gc.highlightNew") !== "false",
  );
  const [newItemHours, setNewItemHours] = useState(() => {
    const v = localStorage.getItem("gc.newItemHours");
    return v ? parseInt(v, 10) : 24;
  });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [passwordPrompt, setPasswordPrompt] =
    useState<PasswordPromptEvent | null>(null);
  const [locations, setLocations] = useState<NetLocation[]>([]);
  const [drivesMenu, setDrivesMenu] = useState<Side | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [finderOpen, setFinderOpen] = useState(false);
  const [finderFocus, setFinderFocus] = useState(0);
  const [booted, setBooted] = useState(false);
  const [pathEditTick, setPathEditTick] = useState(0);
  const [toasts, addToast] = useToastState();
  const { t, lang, setLang } = useI18n();
  const [theme, setTheme] = useState<Theme>(() => detectTheme());
  const [fileClipboard, setFileClipboard] = useState<{
    paths: string[];
    op: "copy" | "move";
  } | null>(null);

  const {
    bookmarks,
    setBookmarks,
    bookmarksOpen,
    setBookmarksOpen,
    addBookmark,
    removeBookmark,
    addCurrent: bmCurrent,
  } = useBookmarks({ addToast, t, currentPath: tab.path });

  const {
    terminalOpen,
    terminalTick,
    cursorDir,
    closeTerminal,
    toggleTerminal,
    terminalHere,
  } = useTerminal({ panels, side });

  const { computeSize } = useComputeSize({ panels, mutate, addToast });

  useEffect(() => {
    localStorage.setItem("gc.highlightNew", String(highlightNew));
  }, [highlightNew]);

  useEffect(() => {
    localStorage.setItem("gc.newItemHours", String(newItemHours));
  }, [newItemHours]);

  const leftFilterRef = useRef<HTMLInputElement>(null);
  const rightFilterRef = useRef<HTMLInputElement>(null);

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

  // Bootstrap: config, drives, initial directories.
  useEffect(() => {
    (async () => {
      let home = "C:\\";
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
      const leftTabs = isWails()
        ? await sanitizeSessionTabs(leftSess, drives, defaultDrive)
        : leftSess;
      const rightTabs = isWails()
        ? await sanitizeSessionTabs(rightSess, drives, defaultDrive)
        : rightSess;

      const leftPath = leftTabs.find((t) => t.path)?.path ?? home;
      const rightPath = rightTabs.find((t) => t.path)?.path ?? leftPath;

      const left = buildPanel(leftTabs, leftPath);
      const right = buildPanel(rightTabs, rightPath);
      left.active = Math.min(sess?.activeLeft ?? 0, left.tabs.length - 1);
      right.active = Math.min(sess?.activeRight ?? 0, right.tabs.length - 1);

      setPanels({ left, right });
      setBooted(true);
      for (const t of left.tabs) {
        void load("left", t.id, t.path, { push: false });
      }
      for (const t of right.tabs) {
        void load("right", t.id, t.path, { push: false });
      }
    })();
  }, [load]);

  // Persist bookmarks, network locations and the session; debounced, with a
  // best-effort flush when the window closes.
  useSessionPersistence({ bookmarks, locations, panels, booted });

  // Keep the backend directory watcher pointed at the two panels' current
  // directories so any change on disk refreshes the affected panel.
  const leftDir = activeTabOf(panels.left)?.path ?? "";
  const rightDir = activeTabOf(panels.right)?.path ?? "";
  useFsWatch({ left: leftDir, right: rightDir }, refresh);

  const focusOnName = useCallback(
    async (name: string) => {
      await refresh(side, name);
    },
    [refresh, side],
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
        addToast(t("toast.editArchiveDisabled"), "error");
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

  // handleOpFinished reacts to a queued operation reaching a finished state:
  // both panels are resynced (a partial copy/delete still changes listings) and
  // the outcome is toasted. Conflicts wait for a queue-panel decision instead.
  const handleOpFinished = useCallback(
    (op: QueuedOp) => {
      refreshBoth();
      if (op.state === "conflict") {
        return;
      }
      const title = (() => {
        switch (op.kind) {
          case "copy":
            return t("op.copy.title");
          case "move":
            return t("op.move.title");
          case "delete":
            return t("dialog.delete.title");
          case "extract":
            return t("op.extract.title");
          case "archive":
            return t("op.archive.title");
          default:
            return t("op.archiveEdit.title");
        }
      })();
      if (op.state === "done") {
        const skipped = op.result?.skipped?.length ?? 0;
        if (skipped > 0) {
          addToast(
            t(
              op.kind === "delete"
                ? "toast.deletedSkipped"
                : "toast.opDoneSkipped",
              {
                op: title,
                n: formatCount(skipped),
              },
            ),
            "info",
          );
        } else {
          addToast(
            t(op.kind === "delete" ? "toast.deleted" : "toast.opDone", {
              op: title,
            }),
            "info",
          );
        }
        return;
      }
      if (op.state === "error") {
        addToast(op.result?.error ?? t("dialog.unknownError"), "error");
        return;
      }
      addToast(t("dialog.canceled"), "info");
    },
    [addToast, t, refreshBoth],
  );

  // The backend operation queue: state snapshot, per-op progress and the
  // prompt of the running operation, rendered as a docked panel below the
  // file panels.
  const opQueue = useOpQueue({ onFinished: handleOpFinished });
  const { ops, progressOf, prompt, setPrompt, register, whenDone } = opQueue;

  const {
    cursorEntry,
    startArchiveAdd,
    startCopyMove,
    startSync,
    startArchive,
    startExtract,
    startMkdir,
    startNewFile,
    startDelete,
    startRename,
    startBulkRename,
    startProperties,
    copyPaths,
    clipboardCopy,
    clipboardCut,
    clipboardPaste,
  } = useFileActions({
    panels,
    side,
    tab,
    otherTab,
    addToast,
    t,
    setDialog,
    fileClipboard,
    setFileClipboard,
    whenDone,
    register,
  });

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
        void load(s, t.id, full + "\\");
        return;
      }
      void api.openWith(full).then((err) => {
        if (err) {
          addToast(err, "error");
        }
      });
    },
    [addToast, load, panels],
  );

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
        addToast(t("toast.thisIsFolder"), "error");
        return;
      }
      const virtual = isVirtualPath(cur.path);
      if (edit && virtual && !isEditableArchiveVirtualPath(cur.path)) {
        addToast(t("toast.editArchiveDisabled"), "error");
        return;
      }
      setViewer({ path: cur.path, name: baseName(cur.path), edit, virtual });
    },
    [addToast, cursorEntry, t],
  );

  const startSelectForCompare = useCallback(() => {
    const cur = cursorEntry();
    if (!cur || cur.isDir) {
      addToast(t("toast.thisIsFolder"), "error");
      return;
    }
    setCompareFile({ path: cur.path, name: cur.name });
    addToast(`${t("toast.selectedForCompare")}: ${cur.name}`, "info");
  }, [addToast, cursorEntry, t]);

  const startCompareForSelected = useCallback(() => {
    if (!compareFile) {
      addToast(t("toast.noCompareFile"), "error");
      return;
    }
    const cur = cursorEntry();
    if (!cur || cur.isDir) {
      addToast(t("toast.thisIsFolder"), "error");
      return;
    }
    if (compareFile.path === cur.path) {
      addToast(t("toast.sameFile"), "error");
      return;
    }
    setDiff({
      left: compareFile,
      right: { path: cur.path, name: cur.name },
    });
  }, [addToast, compareFile, cursorEntry, t]);

  const startSetNewItemHours = useCallback(() => {
    setDialog({ kind: "newitemhours", defaultValue: String(newItemHours) });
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
        addToast(err, "error");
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
    (s: Side) =>
      mutate(s, (t) => ({ ...t, selected: t.entries.map((e) => e.name) })),
    [mutate],
  );

  const clearSelection = useCallback(
    (s: Side) => mutate(s, (t) => ({ ...t, selected: [], filter: "" })),
    [mutate],
  );

  // saveLocations applies a new set of network locations: the backend drops
  // connections of removed or changed entries, and the drives list refreshes
  // so the pseudo-drives follow. Persistence happens via the config effect.
  const saveLocations = useCallback((locs: NetLocation[]) => {
    setLocations(locs);
    if (isWails()) {
      void api
        .netSetLocations(locs)
        .then(() => api.drives())
        .then((d) => setDrives(d))
        .catch(() => undefined);
    }
  }, []);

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
      viewer ||
      diff ||
      dialog ||
      passwordPrompt ||
      bookmarksOpen ||
      drivesMenu ||
      commandOpen ||
      finderOpen,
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

  // Drag rows between panels and accept files dropped from the OS.
  const { handleRowDragStart, handleDropRow } = useDragAndDrop({
    panels,
    side,
    startArchiveAdd,
    setDialog,
  });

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
    dirDiff.leftOnly.forEach((n) => (map[n] = "only"));
    dirDiff.leftNewer.forEach((n) => (map[n] = "newer"));
    dirDiff.rightNewer.forEach((n) => (map[n] = "older"));
    dirDiff.different.forEach((n) => (map[n] = "diff"));
    return map;
  }, [dirCompare, dirDiff]);

  const rightDiffMap = useMemo(() => {
    if (!dirCompare || !dirDiff) {
      return undefined;
    }
    const map: Record<string, string> = {};
    dirDiff.rightOnly.forEach((n) => (map[n] = "only"));
    dirDiff.rightNewer.forEach((n) => (map[n] = "newer"));
    dirDiff.leftNewer.forEach((n) => (map[n] = "older"));
    dirDiff.different.forEach((n) => (map[n] = "diff"));
    return map;
  }, [dirCompare, dirDiff]);

  const renderPanel = (s: Side) => {
    const panel = panels[s];
    const t = activeTabOf(panel)!;
    const virtual = isVirtualPath(t.path);
    const archivePath = virtual ? (archiveFileOf(t.path) ?? "") : t.path;
    return (
      <Panel
        key={s}
        side={s}
        panel={panel}
        active={side === s}
        drives={drives}
        rows={s === "left" ? leftRows : rightRows}
        virtual={virtual}
        realPath={archivePath}
        innerPath={virtual ? innerPathOf(t.path) : ""}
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
        diffMap={s === "left" ? leftDiffMap : rightDiffMap}
        highlightNew={highlightNew}
        newItemHours={newItemHours}
        filterRef={s === "left" ? leftFilterRef : rightFilterRef}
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
    focusLeft: () => setSide("left"),
    focusRight: () => setSide("right"),
    refresh: () => refresh(side),
    refreshBoth,
    find: () => setFinderOpen(true),
    drivesLeft: () => setDrivesMenu("left"),
    drivesRight: () => setDrivesMenu("right"),
    newTab: () => newTab(side),
    closeTab: () => closeTab(side),
    nextTab: () => cycleTab(side, 1),
    prevTab: () => cycleTab(side, -1),
    view: () => openViewer(false),
    edit: () => openViewer(true),
    copy: () => startCopyMove("copy", false),
    move: () => startCopyMove("move", false),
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
    showNetwork: () => setDialog({ kind: "network" }),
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

  const commands = buildCommands(
    t,
    { lang, theme, terminalOpen: terminalOpen[side] },
    commandActions,
  );

  return (
    <div className="app">
      <main className="panels">
        {(["left", "right"] as Side[]).map((s) => (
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

      <OpsQueue
        ops={ops}
        progressOf={progressOf}
        prompt={prompt}
        onPrompt={setPrompt}
      />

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

      {diff ? <DiffViewer state={diff} onClose={() => setDiff(null)} /> : null}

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
            setDialog({ kind: "network" });
          }}
          onClose={() => setDrivesMenu(null)}
        />
      ) : null}

      {commandOpen ? (
        <CommandPalette
          commands={commands}
          onClose={() => setCommandOpen(false)}
        />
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
            void api.resolvePassword(passwordPrompt.id, "");
            setPasswordPrompt(null);
          }}
        />
      ) : null}

      <Toasts items={toasts} />
    </div>
  );
}
