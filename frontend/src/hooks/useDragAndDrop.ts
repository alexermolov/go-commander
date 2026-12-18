// useDragAndDrop handles dragging rows between the two panels and files
// dropped from the OS. Drops into an editable archive are routed through
// startArchiveAdd; everything else opens the copy/move dialog.

import { useCallback, useEffect } from 'react';
import type { DragEvent } from 'react';
import { isWails, onFileDrop } from '../api';
import { COMMANDER_MIME, type Row } from '../components/FileTable';
import { useDialogsStore } from '../store/dialogsStore';
import { useSessionStore } from '../store/sessionStore';
import type { Side } from '../types';
import { activeTabOf } from '../lib/panelState';
import { hostDirOf, isEditableArchiveDir, isVirtualPath, joinPath } from '../utils';

export interface DragAndDropOptions {
  startArchiveAdd: (op: 'copy' | 'move', sources: string[], destDir: string) => void;
}

export interface DragAndDropHandlers {
  handleRowDragStart: (s: Side, row: Row, e: DragEvent) => void;
  handleDropRow: (targetSide: Side, row: Row | null, e: DragEvent) => void;
}

export function useDragAndDrop({
  startArchiveAdd,
}: DragAndDropOptions): DragAndDropHandlers {
  const setDialog = useDialogsStore((s) => s.setDialog);

  const handleRowDragStart = useCallback(
    (s: Side, row: Row, e: DragEvent) => {
      const t = activeTabOf(useSessionStore.getState().panels[s]);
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
    [],
  );

  const handleDropRow = useCallback(
    (targetSide: Side, row: Row | null, e: DragEvent) => {
      const targetTab = activeTabOf(useSessionStore.getState().panels[targetSide]);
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
    [setDialog, startArchiveAdd],
  );

  // External OS file drop (e.g. from Explorer).
  useEffect(() => {
    if (!isWails()) {
      return;
    }
    const cancel = onFileDrop((x, y, paths) => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      const panelEl = el?.closest<HTMLElement>('[data-side]');
      const st = useSessionStore.getState();
      const targetSide = (panelEl?.dataset.side as Side) ?? st.side;
      const rowEl = el?.closest<HTMLElement>('[data-entry-path]');
      const rowPath = rowEl?.dataset.entryPath;
      const rowIsDir = rowEl?.dataset.entryDir === '1';
      const t = activeTabOf(st.panels[targetSide]);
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
  }, [setDialog, startArchiveAdd]);

  return { handleRowDragStart, handleDropRow };
}
