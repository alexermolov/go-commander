// useFileActions owns the file-operation entry points that open a confirmation
// dialog or enqueue a backend operation: copy/move, archive create/extract,
// delete, rename, properties, sync and the file clipboard (copy/cut/paste).
// Paths come from the cursor row or the active tab's selection.

import { useCallback, useState } from 'react';
import { api, copyText } from '../api';
import type { I18nValue } from '../i18n';
import { useDialogsStore } from '../store/dialogsStore';
import { useOpsStore } from '../store/opsStore';
import { useSessionStore } from '../store/sessionStore';
import { activeTabOf, rowsFor } from '../lib/panelState';
import {
  archiveFileOf,
  baseName,
  computeDirDiff,
  formatCount,
  hostDirOf,
  innerPathOf,
  isEditableArchiveDir,
  isEditableArchiveVirtualPath,
  isVirtualPath,
  joinPath,
  uid,
} from '../utils';

export type FileClipboard = { paths: string[]; op: 'copy' | 'move' };

export interface CursorEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface FileActionsOptions {
  addToast: (text: string, kind?: 'info' | 'error') => void;
  t: I18nValue['t'];
}

export interface FileActions {
  cursorEntry: () => CursorEntry | null;
  selectedPaths: () => string[];
  startArchiveAdd: (op: 'copy' | 'move', sources: string[], destDir: string) => void;
  startCopyMove: (op: 'copy' | 'move', cursorOnly: boolean) => void;
  startSync: () => Promise<void>;
  startArchive: () => void;
  startExtract: (folder: boolean) => void;
  startMkdir: () => void;
  startNewFile: () => void;
  startDelete: (recycle?: boolean) => void;
  startRename: () => void;
  startBulkRename: () => void;
  startProperties: () => void;
  copyPaths: (names: boolean) => Promise<void>;
  clipboardCopy: () => void;
  clipboardCut: () => void;
  clipboardPaste: () => void;
}

export function useFileActions({
  addToast,
  t,
}: FileActionsOptions): FileActions {
  // Dialog opening and queue completion come from the global stores, so these
  // actions need no setters or waiters passed in from App. The panels and the
  // active side are read imperatively via getState so this hook does not
  // subscribe App to the session (which would re-render on every cursor move).
  const setDialog = useDialogsStore((s) => s.setDialog);
  const whenDone = useOpsStore((s) => s.whenDone);
  const register = useOpsStore((s) => s.register);

  // The file clipboard (paths captured by copy/cut) is private to this hook:
  // only the copy/cut/paste actions read or reset it.
  const [fileClipboard, setFileClipboard] = useState<FileClipboard | null>(null);

  const cursorEntry = useCallback((): CursorEntry | null => {
    const st = useSessionStore.getState();
    const tab = activeTabOf(st.panels[st.side]);
    if (!tab) {
      return null;
    }
    const rows = rowsFor(st.panels[st.side]);
    const row = rows[tab.cursor];
    if (!row || row.parent || !row.entry) {
      return null;
    }
    const isDir = row.entry.isDir;
    return { name: row.entry.name, path: joinPath(tab.path, row.entry.name), isDir };
  }, []);

  const selectedPaths = useCallback((): string[] => {
    const st = useSessionStore.getState();
    const tab = activeTabOf(st.panels[st.side]);
    if (tab && tab.selected.length > 0) {
      return tab.selected.map((n) => joinPath(tab.path, n));
    }
    const cur = cursorEntry();
    return cur ? [cur.path] : [];
  }, [cursorEntry]);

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
    [addToast, deleteMovedSources, setDialog, t],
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
      const st = useSessionStore.getState();
      const otherTab = activeTabOf(st.panels[st.side === 'left' ? 'right' : 'left']);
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
    [addToast, cursorEntry, selectedPaths, setDialog, startArchiveAdd, t],
  );

  const startSync = useCallback(async () => {
    const st = useSessionStore.getState();
    const side = st.side;
    const srcTab = activeTabOf(st.panels[side]);
    const dstTab = activeTabOf(st.panels[side === 'left' ? 'right' : 'left']);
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
  }, [addToast, t, whenDone]);

  const startArchive = useCallback(() => {
    const st = useSessionStore.getState();
    const tab = activeTabOf(st.panels[st.side]);
    const sources = selectedPaths();
    if (!tab || sources.length === 0) {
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
  }, [addToast, selectedPaths, setDialog, t]);

  const startExtract = useCallback(
    (folder: boolean) => {
      const st = useSessionStore.getState();
      const tab = activeTabOf(st.panels[st.side]);
      const sources = selectedPaths();
      if (!tab || sources.length === 0) {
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
    [addToast, selectedPaths, setDialog, t],
  );

  const startMkdir = useCallback(() => {
    const st = useSessionStore.getState();
    const tab = activeTabOf(st.panels[st.side]);
    if (!tab) {
      return;
    }
    if (isVirtualPath(tab.path) && !isEditableArchiveDir(tab.path)) {
      addToast(t('toast.cannotCreateFolderInArchive'), 'error');
      return;
    }
    setDialog({ kind: 'mkdir', base: t('dialog.defaultNewFolder') });
  }, [addToast, setDialog, t]);

  const startNewFile = useCallback(() => {
    const st = useSessionStore.getState();
    const tab = activeTabOf(st.panels[st.side]);
    if (!tab) {
      return;
    }
    if (isVirtualPath(tab.path) && !isEditableArchiveDir(tab.path)) {
      addToast(t('toast.cannotCreateFileInArchive'), 'error');
      return;
    }
    setDialog({ kind: 'newfile', base: t('dialog.defaultNewFile') });
  }, [addToast, setDialog, t]);

  const startDelete = useCallback((recycle?: boolean) => {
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
    setDialog({
      kind: 'delete',
      targets: paths,
      names: paths.map((p) => baseName(p)),
      recycle: recycle ?? true,
    });
  }, [addToast, selectedPaths, setDialog, t]);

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
  }, [addToast, cursorEntry, setDialog, t]);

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
  }, [addToast, selectedPaths, setDialog, t]);

  const startProperties = useCallback(() => {
    const cur = cursorEntry();
    if (!cur) {
      return;
    }
    setDialog({ kind: 'properties', path: cur.path });
  }, [cursorEntry, setDialog]);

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
  }, [selectedPaths, setFileClipboard, addToast, t]);

  const clipboardCut = useCallback(() => {
    const paths = selectedPaths();
    if (paths.length === 0) {
      return;
    }
    // Virtual paths may be cut as well: pasting into an editable archive
    // moves them, pasting elsewhere degrades to a copy.
    setFileClipboard({ paths, op: 'move' });
    addToast(t('toast.cut', { n: formatCount(paths.length) }), 'info');
  }, [selectedPaths, setFileClipboard, addToast, t]);

  const clipboardPaste = useCallback(() => {
    if (!fileClipboard || fileClipboard.paths.length === 0) {
      addToast(t('toast.clipboardEmpty'), 'info');
      return;
    }
    const st = useSessionStore.getState();
    const target = activeTabOf(st.panels[st.side]);
    if (!target) {
      return;
    }
    if (isVirtualPath(target.path)) {
      // Pasting into an editable archive adds the sources with an archive
      // edit (moves remove the originals afterwards).
      startArchiveAdd(fileClipboard.op, fileClipboard.paths, target.path);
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
    void api.queueRun({ opId, op, sources: fileClipboard.paths, destDir: target.path, mode: 'ask' });
    if (op === 'move') {
      register(opId, (res) => {
        if (res.ok) {
          setFileClipboard(null);
        }
      });
    }
  }, [fileClipboard, addToast, startArchiveAdd, register, setFileClipboard, t]);

  return {
    cursorEntry,
    selectedPaths,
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
  };
}
