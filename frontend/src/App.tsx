import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { api, isWails } from "./api";
import { useI18n } from "./i18n";
import PanelColumn from "./components/PanelColumn";
import Viewer from "./components/Viewer";
import DiffViewer from "./components/DiffViewer";
import Finder from "./components/Finder";
import DialogHost from "./components/DialogHost";
import HotkeyBar from "./components/HotkeyBar";
import {
  BookmarksMenu,
  DrivesMenu,
  Toasts,
} from "./components/menus";
import { CommandPalette } from "./components/CommandPalette";
import { PasswordDialog } from "./components/dialogs";
import OpsQueue from "./components/OpsQueue";
import { useShallow } from "zustand/react/shallow";
import { addToast } from "./store/toastsStore";
import { useDialogsStore } from "./store/dialogsStore";
import { onOpFinished } from "./store/opsStore";
import { useOverlayOpen, useUiStore } from "./store/uiStore";
import { useWorkspaceStore } from "./store/workspaceStore";
import { useSettingsStore } from "./store/settingsStore";
import type { Row } from "./components/FileTable";
import type {
  AppConfig,
  Drive,
  FoundEntry,
  OpResult,
  QueuedOp,
  Session,
  Side,
} from "./types";
import {
  baseName,
  formatCount,
  formatSize,
  isEditableArchiveVirtualPath,
  isVirtualPath,
  joinPath,
  parentOf,
  computeDirDiff,
} from "./utils";
import { activeTabOf, buildPanel, rowsFor } from "./lib/panelState";
import { cursorRowClientPoint } from "./lib/dom";
import { buildCommands } from "./lib/commands";
import { useGlobalKeys } from "./hooks/useGlobalKeys";
import { useCommandActions } from "./hooks/useCommandActions";
import { useSessionStore } from "./store/sessionStore";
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
  const side = useSessionStore((s) => s.side);
  // Navigation actions are stable references defined once in the store, so
  // reading them from the current state avoids subscribing to them.
  const { setPanels, mutate, moveCursor, load, goTo, refreshBoth, revealFile } =
    useSessionStore.getState();
  // Only the active tab's path is needed at App level (finder root, bookmarks,
  // command hints). Selecting the string keeps App from re-rendering on every
  // cursor move, selection change or filter keystroke — those live in the
  // per-panel subscriptions of PanelColumn.
  const activePath = useSessionStore(
    (s) => activeTabOf(s.panels[s.side])?.path ?? "",
  );
  const drives = useWorkspaceStore((s) => s.drives);
  // Overlays, menus and the path-edit signal live in the ui store; App only
  // reads them for rendering and uses the store's open/close actions. Selecting
  // just these fields (and reading the stable actions via getState) keeps App
  // from re-rendering on unrelated ui-store changes.
  const {
    viewer,
    diff,
    dirCompare,
    commandOpen,
    finderOpen,
    finderFocus,
    drivesMenu,
    pathEditTick,
  } = useUiStore(
    useShallow((s) => ({
      viewer: s.viewer,
      diff: s.diff,
      dirCompare: s.dirCompare,
      commandOpen: s.commandOpen,
      finderOpen: s.finderOpen,
      finderFocus: s.finderFocus,
      drivesMenu: s.drivesMenu,
      pathEditTick: s.pathEditTick,
    })),
  );
  const {
    openCommands,
    openFinder,
    openDrivesMenu,
    closeViewer,
    closeDiff,
    closeCommands,
    closeFinder,
    closeDrivesMenu,
    bumpFinderFocus,
  } = useUiStore.getState();
  // User preferences (theme, new-item highlight) live in the settings store.
  const highlightNew = useSettingsStore((s) => s.highlightNew);
  const newItemHours = useSettingsStore((s) => s.newItemHours);
  const setDialog = useDialogsStore((s) => s.setDialog);
  const passwordPrompt = useDialogsStore((s) => s.passwordPrompt);
  const submitPassword = useDialogsStore((s) => s.submitPassword);
  const cancelPassword = useDialogsStore((s) => s.cancelPassword);
  const { t, lang, setLang } = useI18n();
  const theme = useSettingsStore((s) => s.theme);

  const {
    bookmarks,
    bookmarksOpen,
    openBookmarks,
    closeBookmarks,
    addBookmark,
    removeBookmark,
    addCurrent,
  } = useBookmarks({ addToast, t, currentPath: activePath });

  const {
    terminalOpen,
    terminalTick,
    closeTerminal,
    toggleTerminal,
    terminalHere,
  } = useTerminal();

  const { computeSize } = useComputeSize({ addToast });

  const leftFilterRef = useRef<HTMLInputElement>(null);
  const rightFilterRef = useRef<HTMLInputElement>(null);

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
          useWorkspaceStore.getState().setLocations(locs);
          drives = await api.drives();
          useWorkspaceStore.getState().setDrives(drives);
        }
      } catch {
        // standalone browser mode: keep defaults
      }
      useWorkspaceStore.getState().setBookmarks(cfg.bookmarks ?? []);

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
      useWorkspaceStore.getState().setBooted();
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
  useSessionPersistence();

  // Keep the backend directory watcher pointed at the two panels' current
  // directories so any change on disk refreshes the affected panel.
  useFsWatch();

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
      useUiStore.getState().openViewer({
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
      closeFinder();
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

  // The backend operation queue lives in the ops store and is rendered by
  // <OpsQueue/> directly. App only reacts to finished operations to resync the
  // panels and toast the outcome.
  useEffect(() => onOpFinished(handleOpFinished), [handleOpFinished]);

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
    addToast,
    t,
  });

  // -------------------------------------------------------------- actions

  const activateRow = useCallback(
    (s: Side, row: Row) => {
      const t = activeTabOf(useSessionStore.getState().panels[s]);
      if (!t) {
        return;
      }
      if (row.parent) {
        const p = parentOf(t.path);
        if (p) {
          void load(s, t.id, p, { focusName: baseName(t.path) });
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
    [addToast, load],
  );

  // Search roots for the finder are derived from the active tab's selection
  // only when the finder opens. The finder is modal, so the selection cannot
  // change while it is open; reading the store imperatively avoids App holding
  // a subscription to the selection (which would re-render on every Ctrl+click).
  const selectedDirPaths = useMemo(() => {
    if (!finderOpen) {
      return [];
    }
    const st = useSessionStore.getState();
    const tab = activeTabOf(st.panels[st.side]);
    if (!tab) {
      return [];
    }
    return tab.selected
      .map((name) => tab.entries.find((e) => e.name === name))
      .filter((e) => e?.isDir)
      .map((e) => joinPath(tab.path, e!.name));
  }, [finderOpen]);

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
      useUiStore.getState().openViewer({ path: cur.path, name: baseName(cur.path), edit, virtual });
    },
    [addToast, cursorEntry, t],
  );

  const startSelectForCompare = useCallback(() => {
    const cur = cursorEntry();
    if (!cur || cur.isDir) {
      addToast(t("toast.thisIsFolder"), "error");
      return;
    }
    useUiStore.getState().setCompareFile({ path: cur.path, name: cur.name });
    addToast(`${t("toast.selectedForCompare")}: ${cur.name}`, "info");
  }, [addToast, cursorEntry, t]);

  const startCompareForSelected = useCallback(() => {
    const { compareFile, openDiff } = useUiStore.getState();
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
    openDiff({
      left: compareFile,
      right: { path: cur.path, name: cur.name },
    });
  }, [addToast, cursorEntry, t]);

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
      const t = activeTabOf(useSessionStore.getState().panels[s]);
      if (!t) {
        return;
      }
      const path = row.parent ? t.path : joinPath(t.path, row.entry!.name);
      const dpr = window.devicePixelRatio || 1;
      void invokeContextMenu(
        path,
        Math.round(e.clientX * dpr),
        Math.round(e.clientY * dpr),
      );
    },
    [invokeContextMenu],
  );

  // openCursorContextMenu opens the context menu for the focused row (keyboard).
  const openCursorContextMenu = useCallback(() => {
    const st = useSessionStore.getState();
    const tab = activeTabOf(st.panels[st.side]);
    if (!tab) {
      return;
    }
    const rows = rowsFor(st.panels[st.side]);
    const row = rows[tab.cursor];
    if (!row) {
      return;
    }
    const path = row.parent ? tab.path : joinPath(tab.path, row.entry!.name);
    const point = cursorRowClientPoint(st.side, tab.cursor);
    void invokeContextMenu(path, point.x, point.y);
  }, [invokeContextMenu]);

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
      const panels = useSessionStore.getState().panels;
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
    [moveCursor, toggleSelect],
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

  // -------------------------------------------------------- keyboard core

  // Refresh disks and phones every time the drive menu opens, so devices
  // plugged in or removed after launch show up in the list.
  useEffect(() => {
    if (drivesMenu) {
      useWorkspaceStore.getState().refreshDrives();
    }
  }, [drivesMenu]);

  const overlayOpen = useOverlayOpen();
  useGlobalKeys({
    overlayOpen,
    terminalOpen: terminalOpen.left || terminalOpen.right,
    leftFilterRef,
    rightFilterRef,
    actions: {
      toggleTerminal,
      openCommands,
      editPath: () => useUiStore.getState().bumpPathEdit(),
      openBookmarks,
      openDrivesMenu,
      openFinder,
      addBookmarkCurrent: addCurrent,
      clearSelection,
      selectAll,
      startArchive,
      startExtract,
      openContextMenu: openCursorContextMenu,
      calcSize: computeSize,
      activateRow,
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
      clipboardCopy,
      clipboardCut,
      clipboardPaste,
    },
  });

  // Drag rows between panels and accept files dropped from the OS.
  const { handleRowDragStart, handleDropRow } = useDragAndDrop({
    startArchiveAdd,
  });

  // ------------------------------------------------------------- rendering

  // Directory-compare overlays only need the two listings. When compare mode is
  // off, skip subscribing to the listings entirely: entering a folder with many
  // files then neither recomputes the diff nor re-renders App on every load.
  const leftEntriesForDiff = useSessionStore((s) =>
    dirCompare ? activeTabOf(s.panels.left)?.entries : undefined,
  );
  const rightEntriesForDiff = useSessionStore((s) =>
    dirCompare ? activeTabOf(s.panels.right)?.entries : undefined,
  );
  const dirDiff = useMemo(() => {
    if (!dirCompare || !leftEntriesForDiff || !rightEntriesForDiff) {
      return null;
    }
    return computeDirDiff(leftEntriesForDiff, rightEntriesForDiff);
  }, [dirCompare, leftEntriesForDiff, rightEntriesForDiff]);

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

  // Command palette actions. Built fresh each render so the entries always
  // close over the current handlers, active side and language.
  const commandActions = useCommandActions({
    selectAll,
    clearSelection,
    computeSize,
    setLang,
    openViewer,
    startCopyMove,
    startArchive,
    startExtract,
    startMkdir,
    startNewFile,
    startRename,
    startBulkRename,
    startDelete,
    startProperties,
    copyPaths,
    openCursorContextMenu,
    toggleTerminal,
    terminalHere,
    addCurrent,
    startSelectForCompare,
    startCompareForSelected,
    startSync,
    startSetNewItemHours,
  });

  const commands = buildCommands(
    t,
    { lang, theme, terminalOpen: terminalOpen[side] },
    commandActions,
  );

  return (
    <div className="app">
      <main className="panels">
        {(["left", "right"] as Side[]).map((s) => (
          <PanelColumn
            key={s}
            side={s}
            drives={drives}
            diffMap={s === "left" ? leftDiffMap : rightDiffMap}
            highlightNew={highlightNew}
            newItemHours={newItemHours}
            filterRef={s === "left" ? leftFilterRef : rightFilterRef}
            pathEditTick={pathEditTick}
            terminalOpen={terminalOpen[s]}
            terminalTick={terminalTick[s]}
            activateRow={activateRow}
            toggleSelect={toggleSelect}
            openRowContextMenu={openRowContextMenu}
            handleRowDragStart={handleRowDragStart}
            handleDropRow={handleDropRow}
            closeTerminal={closeTerminal}
            onToast={addToast}
          />
        ))}
      </main>

      <OpsQueue />

      <HotkeyBar onOpenCommands={openCommands} />

      {viewer ? (
        <Viewer
          state={viewer}
          onClose={() => {
            closeViewer();
            refreshBoth();
            if (finderOpen) {
              bumpFinderFocus();
            }
          }}
          onToast={addToast}
        />
      ) : null}

      {diff ? <DiffViewer state={diff} onClose={closeDiff} /> : null}

      <DialogHost
        onToast={addToast}
      />

      {bookmarksOpen ? (
        <BookmarksMenu
          bookmarks={bookmarks}
          currentPath={activePath}
          onGo={(p) => {
            closeBookmarks();
            goTo(side, p);
          }}
          onAdd={addBookmark}
          onRemove={removeBookmark}
          onClose={closeBookmarks}
        />
      ) : null}

      {drivesMenu ? (
        <DrivesMenu
          drives={drives}
          onPick={(p) => {
            const target = drivesMenu;
            closeDrivesMenu();
            goTo(target, p);
          }}
          onAddNetwork={() => {
            closeDrivesMenu();
            setDialog({ kind: "network" });
          }}
          onClose={closeDrivesMenu}
        />
      ) : null}

      {commandOpen ? (
        <CommandPalette
          commands={commands}
          onClose={closeCommands}
        />
      ) : null}

      {finderOpen ? (
        <Finder
          initialRoot={activePath}
          selectedRoots={selectedDirPaths}
          onClose={closeFinder}
          onOpen={openFound}
          onOpenFile={openFoundFile}
          focusSignal={finderFocus}
        />
      ) : null}

      {passwordPrompt ? (
        <PasswordDialog
          name={passwordPrompt.name}
          onSubmit={submitPassword}
          onCancel={cancelPassword}
        />
      ) : null}

      <Toasts />
    </div>
  );
}
