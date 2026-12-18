"use strict";
import { jsx, jsxs } from "react/jsx-runtime";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { api, isWails, onPasswordRequest } from "./api";
import { useI18n } from "./i18n";
import { applyTheme, detectTheme, persistTheme } from "./theme";
import Panel from "./components/Panel";
import TerminalPanel from "./components/TerminalPanel";
import Viewer from "./components/Viewer";
import DiffViewer from "./components/DiffViewer";
import Finder from "./components/Finder";
import DialogHost from "./components/DialogHost";
import HotkeyBar from "./components/HotkeyBar";
import {
  BookmarksMenu,
  DrivesMenu,
  Toasts,
  useToastState
} from "./components/menus";
import { CommandPalette } from "./components/CommandPalette";
import { PasswordDialog } from "./components/dialogs";
import OpsQueue from "./components/OpsQueue";
import { useOpQueue } from "./hooks/useOpQueue";
import {
  archiveFileOf,
  baseName,
  formatCount,
  hostDirOf,
  innerPathOf,
  isEditableArchiveVirtualPath,
  isRemotePath,
  isVirtualPath,
  joinPath,
  parentOf,
  computeDirDiff,
  uid
} from "./utils";
import { activeTabOf, buildPanel, rowsFor } from "./lib/panelState";
import { cursorRowClientPoint, focusPanelBody } from "./lib/dom";
import { buildCommands } from "./lib/commands";
import { useGlobalKeys } from "./hooks/useGlobalKeys";
import { usePanelNavigation } from "./hooks/usePanelNavigation";
import { useSessionPersistence } from "./hooks/useSessionPersistence";
import { useFsWatch } from "./hooks/useFsWatch";
import { useDragAndDrop } from "./hooks/useDragAndDrop";
import { useFileActions } from "./hooks/useFileActions";
import { pickDefaultDrive, sanitizeSessionTabs } from "./lib/startup";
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
    setFilter
  } = usePanelNavigation();
  const [drives, setDrives] = useState([]);
  const [viewer, setViewer] = useState(null);
  const [diff, setDiff] = useState(null);
  const [compareFile, setCompareFile] = useState(null);
  const [dirCompare, setDirCompare] = useState(false);
  const [highlightNew, setHighlightNew] = useState(
    () => localStorage.getItem("gc.highlightNew") !== "false"
  );
  const [newItemHours, setNewItemHours] = useState(() => {
    const v = localStorage.getItem("gc.newItemHours");
    return v ? parseInt(v, 10) : 24;
  });
  const [dialog, setDialog] = useState(null);
  const [passwordPrompt, setPasswordPrompt] = useState(null);
  const [bookmarks, setBookmarks] = useState([]);
  const [locations, setLocations] = useState([]);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [drivesMenu, setDrivesMenu] = useState(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [finderOpen, setFinderOpen] = useState(false);
  const [finderFocus, setFinderFocus] = useState(0);
  const [terminalOpen, setTerminalOpen] = useState({
    left: false,
    right: false
  });
  const [terminalTick, setTerminalTick] = useState({
    left: 0,
    right: 0
  });
  const [booted, setBooted] = useState(false);
  const [pathEditTick, setPathEditTick] = useState(0);
  const [toasts, addToast] = useToastState();
  const { t, lang, setLang } = useI18n();
  const [theme, setTheme] = useState(() => detectTheme());
  const [fileClipboard, setFileClipboard] = useState(null);
  useEffect(() => {
    localStorage.setItem("gc.highlightNew", String(highlightNew));
  }, [highlightNew]);
  useEffect(() => {
    localStorage.setItem("gc.newItemHours", String(newItemHours));
  }, [newItemHours]);
  const leftFilterRef = useRef(null);
  const rightFilterRef = useRef(null);
  useEffect(() => {
    applyTheme(theme);
    persistTheme(theme);
  }, [theme]);
  useEffect(() => {
    if (!isWails()) {
      return;
    }
    return onPasswordRequest((e) => setPasswordPrompt(e));
  }, []);
  useEffect(() => {
    (async () => {
      let home = "C:\\";
      let drives2 = [];
      let cfg = { bookmarks: [] };
      try {
        if (isWails()) {
          home = await api.homeDir();
          cfg = await api.loadConfig();
          const locs = cfg.locations ?? [];
          await api.netSetLocations(locs);
          setLocations(locs);
          drives2 = await api.drives();
          setDrives(drives2);
        }
      } catch {
      }
      setBookmarks(cfg.bookmarks ?? []);
      const sess = cfg.session;
      const leftSess = sess?.left ?? [];
      const rightSess = sess?.right ?? [];
      const defaultDrive = pickDefaultDrive(drives2) ?? home;
      const leftTabs = isWails() ? await sanitizeSessionTabs(leftSess, drives2, defaultDrive) : leftSess;
      const rightTabs = isWails() ? await sanitizeSessionTabs(rightSess, drives2, defaultDrive) : rightSess;
      const leftPath = leftTabs.find((t2) => t2.path)?.path ?? home;
      const rightPath = rightTabs.find((t2) => t2.path)?.path ?? leftPath;
      const left = buildPanel(leftTabs, leftPath);
      const right = buildPanel(rightTabs, rightPath);
      left.active = Math.min(sess?.activeLeft ?? 0, left.tabs.length - 1);
      right.active = Math.min(sess?.activeRight ?? 0, right.tabs.length - 1);
      setPanels({ left, right });
      setBooted(true);
      for (const t2 of left.tabs) {
        void load("left", t2.id, t2.path, { push: false });
      }
      for (const t2 of right.tabs) {
        void load("right", t2.id, t2.path, { push: false });
      }
    })();
  }, [load]);
  useSessionPersistence({ bookmarks, locations, panels, booted });
  const leftDir = activeTabOf(panels.left)?.path ?? "";
  const rightDir = activeTabOf(panels.right)?.path ?? "";
  useFsWatch({ left: leftDir, right: rightDir }, refresh);
  const focusOnName = useCallback(
    async (name) => {
      await refresh(side, name);
    },
    [refresh, side]
  );
  const openFoundFile = useCallback(
    (entry, edit, searchText, caseSensitive, regexp) => {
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
        regexp
      });
    },
    [addToast, t]
  );
  const openFound = useCallback(
    (entry) => {
      setFinderOpen(false);
      if (entry.isDir) {
        goTo(side, entry.path);
        return;
      }
      void revealFile(entry.path);
    },
    [goTo, revealFile, side]
  );
  const handleOpFinished = useCallback(
    (op) => {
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
              op.kind === "delete" ? "toast.deletedSkipped" : "toast.opDoneSkipped",
              {
                op: title,
                n: formatCount(skipped)
              }
            ),
            "info"
          );
        } else {
          addToast(
            t(op.kind === "delete" ? "toast.deleted" : "toast.opDone", {
              op: title
            }),
            "info"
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
    [addToast, t, refreshBoth]
  );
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
    clipboardPaste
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
    register
  });
  const activateRow = useCallback(
    (s, row) => {
      const t2 = activeTabOf(panels[s]);
      if (!t2) {
        return;
      }
      if (row.parent) {
        const p = parentOf(t2.path);
        if (p) {
          void load(s, t2.id, p);
        }
        return;
      }
      const entry = row.entry;
      const full = joinPath(t2.path, entry.name);
      if (entry.isDir) {
        void load(s, t2.id, full);
        return;
      }
      if (entry.isArchive) {
        void load(s, t2.id, full + "\\");
        return;
      }
      void api.openWith(full).then((err) => {
        if (err) {
          addToast(err, "error");
        }
      });
    },
    [addToast, load, panels]
  );
  const selectedDirPaths = useMemo(() => {
    return tab.selected.map((name) => tab.entries.find((e) => e.name === name)).filter((e) => e?.isDir).map((e) => joinPath(tab.path, e.name));
  }, [tab.selected, tab.entries, tab.path]);
  const openViewer = useCallback(
    (edit) => {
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
    [addToast, cursorEntry, t]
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
      right: { path: cur.path, name: cur.name }
    });
  }, [addToast, compareFile, cursorEntry, t]);
  const startSetNewItemHours = useCallback(() => {
    setDialog({ kind: "newitemhours", defaultValue: String(newItemHours) });
  }, [newItemHours]);
  const invokeContextMenu = useCallback(
    async (path, x, y) => {
      if (!isWails()) {
        return;
      }
      const err = await api.contextMenu(path, x, y);
      if (err) {
        addToast(err, "error");
      }
    },
    [addToast]
  );
  const openRowContextMenu = useCallback(
    (s, row, e) => {
      const entry = row.entry;
      const t2 = activeTabOf(panels[s]);
      if (!entry || !t2) {
        return;
      }
      const path = joinPath(t2.path, entry.name);
      const dpr = window.devicePixelRatio || 1;
      void invokeContextMenu(
        path,
        Math.round(e.clientX * dpr),
        Math.round(e.clientY * dpr)
      );
    },
    [invokeContextMenu, panels]
  );
  const openCursorContextMenu = useCallback(() => {
    const cur = cursorEntry();
    if (!cur) {
      return;
    }
    const point = cursorRowClientPoint(side, tab.cursor);
    void invokeContextMenu(cur.path, point.x, point.y);
  }, [cursorEntry, invokeContextMenu, side, tab.cursor]);
  const toggleSelect = useCallback(
    (s, name) => mutate(s, (t2) => ({
      ...t2,
      selected: t2.selected.includes(name) ? t2.selected.filter((n) => n !== name) : [...t2.selected, name]
    })),
    [mutate]
  );
  const toggleSelectAtCursor = useCallback(
    (s, advance = true) => {
      const rows = rowsFor(panels[s]);
      const t2 = activeTabOf(panels[s]);
      if (!t2) {
        return;
      }
      const row = rows[t2.cursor];
      if (row?.entry) {
        toggleSelect(s, row.entry.name);
        if (advance) {
          moveCursor(s, 1);
        }
      }
    },
    [moveCursor, panels, toggleSelect]
  );
  const selectAll = useCallback(
    (s) => mutate(s, (t2) => ({ ...t2, selected: t2.entries.map((e) => e.name) })),
    [mutate]
  );
  const clearSelection = useCallback(
    (s) => mutate(s, (t2) => ({ ...t2, selected: [], filter: "" })),
    [mutate]
  );
  const computeSize = useCallback(
    (s, allSelected) => {
      const t2 = activeTabOf(panels[s]);
      if (!t2) {
        return;
      }
      const paths = allSelected && t2.selected.length > 0 ? t2.selected.map((n) => joinPath(t2.path, n)) : (() => {
        const row = rowsFor(panels[s])[t2.cursor];
        return row?.entry ? [joinPath(t2.path, row.entry.name)] : [];
      })();
      if (paths.length === 0) {
        return;
      }
      mutate(s, (tab2) => ({ ...tab2, computing: true, sizeInfo: null }));
      api.size(paths).then((res) => {
        mutate(
          s,
          (tab2) => tab2.id === t2.id ? { ...tab2, computing: false, sizeInfo: res.error ? null : res } : tab2
        );
        if (res.error) {
          addToast(res.error, "error");
        }
      }).catch((e) => {
        mutate(
          s,
          (tab2) => tab2.id === t2.id ? { ...tab2, computing: false } : tab2
        );
        addToast(String(e), "error");
      });
    },
    [mutate, panels, addToast]
  );
  const addBookmark = useCallback(
    (b) => {
      setBookmarks((prev) => [...prev, b]);
      addToast(t("toast.bookmarkAdded"), "info");
    },
    [addToast, t]
  );
  const removeBookmark = useCallback((id) => {
    setBookmarks((prev) => prev.filter((b) => b.id !== id));
  }, []);
  const saveLocations = useCallback((locs) => {
    setLocations(locs);
    if (isWails()) {
      void api.netSetLocations(locs).then(() => api.drives()).then((d) => setDrives(d)).catch(() => void 0);
    }
  }, []);
  const bmCurrent = useCallback(() => {
    addBookmark({
      id: uid(),
      label: baseName(tab.path) || tab.path,
      path: tab.path
    });
  }, [addBookmark, tab.path]);
  const cursorDir = useCallback(
    (s) => {
      const panel = panels[s];
      const current = activeTabOf(panel);
      if (!current) {
        return "";
      }
      const host = hostDirOf(current.path);
      if (host) {
        return host;
      }
      return isRemotePath(current.path) ? "" : current.path;
    },
    [panels]
  );
  const closeTerminal = useCallback((s) => {
    setTerminalOpen((prev) => prev[s] ? { ...prev, [s]: false } : prev);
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
  const openCommands = useCallback(() => setCommandOpen(true), []);
  const refreshDrives = useCallback(() => {
    if (!isWails()) {
      return;
    }
    void api.drives().then((d) => setDrives(d)).catch(() => {
    });
  }, []);
  useEffect(() => {
    if (drivesMenu) {
      refreshDrives();
    }
  }, [drivesMenu, refreshDrives]);
  useGlobalKeys({
    overlayOpen: Boolean(
      viewer || diff || dialog || passwordPrompt || bookmarksOpen || drivesMenu || commandOpen || finderOpen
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
      clipboardPaste
    }
  });
  const { handleRowDragStart, handleDropRow } = useDragAndDrop({
    panels,
    side,
    startArchiveAdd,
    setDialog
  });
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
      return void 0;
    }
    const map = {};
    dirDiff.leftOnly.forEach((n) => map[n] = "only");
    dirDiff.leftNewer.forEach((n) => map[n] = "newer");
    dirDiff.rightNewer.forEach((n) => map[n] = "older");
    dirDiff.different.forEach((n) => map[n] = "diff");
    return map;
  }, [dirCompare, dirDiff]);
  const rightDiffMap = useMemo(() => {
    if (!dirCompare || !dirDiff) {
      return void 0;
    }
    const map = {};
    dirDiff.rightOnly.forEach((n) => map[n] = "only");
    dirDiff.rightNewer.forEach((n) => map[n] = "newer");
    dirDiff.leftNewer.forEach((n) => map[n] = "older");
    dirDiff.different.forEach((n) => map[n] = "diff");
    return map;
  }, [dirCompare, dirDiff]);
  const renderPanel = (s) => {
    const panel = panels[s];
    const t2 = activeTabOf(panel);
    const virtual = isVirtualPath(t2.path);
    const archivePath = virtual ? archiveFileOf(t2.path) ?? "" : t2.path;
    return /* @__PURE__ */ jsx(
      Panel,
      {
        side: s,
        panel,
        active: side === s,
        drives,
        rows: s === "left" ? leftRows : rightRows,
        virtual,
        realPath: archivePath,
        innerPath: virtual ? innerPathOf(t2.path) : "",
        onFocus: () => setSide(s),
        onNavigate: (path) => void load(s, t2.id, path),
        onCursor: (index) => setCursor(s, index),
        onActivateRow: (row) => activateRow(s, row),
        onToggleSelect: (name) => toggleSelect(s, name),
        onContextMenuRow: (row, e) => openRowContextMenu(s, row, e),
        onSort: (key) => sortBy(s, key),
        onFilter: (value) => setFilter(s, value),
        onToggleHidden: () => toggleHidden(s),
        onRowDragStart: (row, e) => handleRowDragStart(s, row, e),
        onDropRow: (row, e) => handleDropRow(s, row, e),
        onNewTab: () => newTab(s),
        onCloseTab: () => closeTab(s),
        onSelectTab: (index) => selectTab(s, index),
        diffMap: s === "left" ? leftDiffMap : rightDiffMap,
        highlightNew,
        newItemHours,
        filterRef: s === "left" ? leftFilterRef : rightFilterRef,
        pathEditTick
      },
      s
    );
  };
  const commandActions = {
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
    setNewItemHours: startSetNewItemHours
  };
  const commands = buildCommands(
    t,
    { lang, theme, terminalOpen: terminalOpen[side] },
    commandActions
  );
  return /* @__PURE__ */ jsxs("div", { className: "app", children: [
    /* @__PURE__ */ jsx("main", { className: "panels", children: ["left", "right"].map((s) => /* @__PURE__ */ jsxs("div", { className: "panel-col", children: [
      renderPanel(s),
      /* @__PURE__ */ jsx(
        TerminalPanel,
        {
          open: terminalOpen[s],
          cwd: cursorDir(s),
          restartTick: terminalTick[s],
          onClose: () => closeTerminal(s),
          onToast: addToast
        }
      )
    ] }, s)) }),
    /* @__PURE__ */ jsx(
      OpsQueue,
      {
        ops,
        progressOf,
        prompt,
        onPrompt: setPrompt
      }
    ),
    /* @__PURE__ */ jsx(HotkeyBar, { onOpenCommands: openCommands }),
    viewer ? /* @__PURE__ */ jsx(
      Viewer,
      {
        state: viewer,
        onClose: () => {
          setViewer(null);
          refreshBoth();
          if (finderOpen) {
            setFinderFocus((n) => n + 1);
          }
        },
        onToast: addToast
      }
    ) : null,
    diff ? /* @__PURE__ */ jsx(DiffViewer, { state: diff, onClose: () => setDiff(null) }) : null,
    /* @__PURE__ */ jsx(
      DialogHost,
      {
        dialog,
        dir: tab.path,
        locations,
        onClose: () => setDialog(null),
        onRefresh: () => refresh(side),
        onRefreshBoth: refreshBoth,
        onFocusName: focusOnName,
        onOpEnqueued: (opId, after) => {
          if (after) {
            register(opId, after);
          }
        },
        onOpenViewer: setViewer,
        onToast: addToast,
        onSetNewItemHours: (h) => setNewItemHours(h),
        onSaveLocations: saveLocations
      }
    ),
    bookmarksOpen ? /* @__PURE__ */ jsx(
      BookmarksMenu,
      {
        bookmarks,
        currentPath: tab.path,
        onGo: (p) => {
          setBookmarksOpen(false);
          goTo(side, p);
        },
        onAdd: addBookmark,
        onRemove: removeBookmark,
        onClose: () => setBookmarksOpen(false)
      }
    ) : null,
    drivesMenu ? /* @__PURE__ */ jsx(
      DrivesMenu,
      {
        drives,
        onPick: (p) => {
          const target = drivesMenu;
          setDrivesMenu(null);
          goTo(target, p);
        },
        onAddNetwork: () => {
          setDrivesMenu(null);
          setDialog({ kind: "network" });
        },
        onClose: () => setDrivesMenu(null)
      }
    ) : null,
    commandOpen ? /* @__PURE__ */ jsx(
      CommandPalette,
      {
        commands,
        onClose: () => setCommandOpen(false)
      }
    ) : null,
    finderOpen ? /* @__PURE__ */ jsx(
      Finder,
      {
        initialRoot: tab.path,
        selectedRoots: selectedDirPaths,
        onClose: () => setFinderOpen(false),
        onOpen: openFound,
        onOpenFile: openFoundFile,
        focusSignal: finderFocus
      }
    ) : null,
    passwordPrompt ? /* @__PURE__ */ jsx(
      PasswordDialog,
      {
        name: passwordPrompt.name,
        onSubmit: (pw) => {
          void api.resolvePassword(passwordPrompt.id, pw);
          setPasswordPrompt(null);
        },
        onCancel: () => {
          void api.resolvePassword(passwordPrompt.id, "");
          setPasswordPrompt(null);
        }
      }
    ) : null,
    /* @__PURE__ */ jsx(Toasts, { items: toasts })
  ] });
}
