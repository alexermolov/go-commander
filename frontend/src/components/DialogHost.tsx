// Renders the modal for the active dialog and owns the simple prompt-style
// submissions (mkdir / new file / rename). File-operation dialogs handle their
// own async work and report back via callbacks.

import {
  ArchiveAddDialog,
  ArchiveDeleteDialog,
  ArchiveDialog,
  BulkRenameDialog,
  CopyMoveDialog,
  DeleteDialog,
  ExtractDialog,
  NetworkDialog,
  PromptDialog,
  PropertiesDialog,
} from './dialogs';
import type { BulkRenameEntry } from './dialogs';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useDialogsStore } from '../store/dialogsStore';
import { useOpsStore } from '../store/opsStore';
import { useSessionStore } from '../store/sessionStore';
import { useSettingsStore } from '../store/settingsStore';
import { useUiStore } from '../store/uiStore';
import { useWorkspaceStore } from '../store/workspaceStore';
import { activeTabOf } from '../lib/panelState';
import type { OpResult } from '../types';
import {
  archiveFileOf,
  baseName,
  innerPathOf,
  isEditableArchiveDir,
  isEditableArchiveVirtualPath,
  isVirtualPath,
  joinInner,
  joinPath,
  uid,
} from '../utils';

export type Dialog =
  | { kind: 'copymove'; op: 'copy' | 'move'; sources: string[]; dest: string }
  | { kind: 'extract'; sources: string[]; dest: string; folder: boolean }
  | { kind: 'archive'; sources: string[]; dest: string }
  | { kind: 'archiveadd'; op: 'copy' | 'move'; archive: string; destDir: string; sources: string[]; afterMove?: () => Promise<void> }
  | { kind: 'archivedelete'; archive: string; targets: string[] }
  | { kind: 'mkdir'; base: string }
  | { kind: 'newfile'; base: string }
  | { kind: 'rename'; base: string; source: string }
  | { kind: 'bulkrename'; entries: BulkRenameEntry[] }
  | { kind: 'delete'; targets: string[]; names: string[]; recycle?: boolean }
  | { kind: 'properties'; path: string }
  | { kind: 'network' }
  | { kind: 'newitemhours'; defaultValue: string };

interface DialogHostProps {
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

export default function DialogHost({ onToast }: DialogHostProps) {
  const { t } = useI18n();
  // The directory new entries are created in, and the refresh/focus callbacks,
  // come from the session store, so App no longer threads them in.
  const dir = useSessionStore((s) => activeTabOf(s.panels[s.side])!.path);
  const onRefresh = () => {
    const st = useSessionStore.getState();
    void st.refresh(st.side);
  };
  const onRefreshBoth = () => useSessionStore.getState().refreshBoth();
  const onFocusName = (name: string) => {
    const st = useSessionStore.getState();
    return st.refresh(st.side, name);
  };
  // The active dialog and its closer live in the store, so callers only need to
  // open a dialog (setDialog) without passing a close handler down here.
  const dialog = useDialogsStore((s) => s.dialog);
  const onClose = useDialogsStore((s) => s.closeDialog);
  // Network locations and their saver live in the workspace store, so the
  // network dialog reads and writes them without props from App.
  const locations = useWorkspaceStore((s) => s.locations);
  const onSaveLocations = useWorkspaceStore((s) => s.applyLocations);
  // Registers a queued op id, optionally with a completion callback.
  const onOpEnqueued = (opId: string, after?: (res: OpResult) => void) => {
    if (after) {
      useOpsStore.getState().register(opId, after);
    }
  };

  const onCreateFolder = async (value: string) => {
    const target = joinPath(dir, value);
    if (isVirtualPath(dir)) {
      // A folder inside an editable archive is created by rewriting it.
      if (!isEditableArchiveDir(dir)) {
        onToast(t('toast.cannotCreateFolderInArchive'), 'error');
        return;
      }
      const res = await api.archiveEdit({
        opId: uid(),
        archive: archiveFileOf(dir)!,
        deletes: [],
        renames: [],
        newDirs: [joinInner(innerPathOf(dir), value)],
        adds: [],
        mode: 'ask',
      });
      if (!res.ok) {
        onToast(res.error ?? t('toast.mkdirFailed'), 'error');
        return;
      }
      onClose();
      await onRefreshBoth();
      await onFocusName(value);
      return;
    }
    const res = await api.mkdir(target);
    if (!res.ok) {
      onToast(res.error ?? t('toast.mkdirFailed'), 'error');
      return;
    }
    onClose();
    await onFocusName(value);
  };

  const onCreateFile = async (value: string) => {
    const target = joinPath(dir, value);
    if (isVirtualPath(dir)) {
      // An empty entry inside an editable archive is created via Viewer.Write.
      if (!isEditableArchiveDir(dir)) {
        onToast(t('toast.cannotCreateFileInArchive'), 'error');
        return;
      }
      if (await api.exists(target)) {
        onToast(t('toast.fileExists'), 'error');
        return;
      }
      const err = await api.write(target, '');
      if (err) {
        onToast(err, 'error');
        return;
      }
      onClose();
      onRefreshBoth();
      useUiStore.getState().openViewer({ path: target, name: baseName(target), edit: true, virtual: true });
      return;
    }
    if (await api.exists(target)) {
      onToast(t('toast.fileExists'), 'error');
      return;
    }
    const err = await api.write(target, '');
    if (err) {
      onToast(err, 'error');
      return;
    }
    onClose();
    onRefresh();
    useUiStore.getState().openViewer({ path: target, name: baseName(target), edit: true, virtual: false });
  };

  const onRename = async (value: string) => {
    if (!dialog || dialog.kind !== 'rename') {
      return;
    }
    const target = joinPath(dir, value);
    if (target === dialog.source) {
      onClose();
      return;
    }
    if (isVirtualPath(dialog.source)) {
      // A rename inside an editable archive is applied by rewriting it.
      if (!isEditableArchiveVirtualPath(dialog.source) || !isEditableArchiveVirtualPath(target)) {
        onToast(t('toast.cannotRenameInArchive'), 'error');
        return;
      }
      const res = await api.archiveEdit({
        opId: uid(),
        archive: archiveFileOf(dialog.source)!,
        deletes: [],
        renames: [{ old: innerPathOf(dialog.source), new: innerPathOf(target) }],
        newDirs: [],
        adds: [],
        mode: 'ask',
      });
      if (!res.ok) {
        onToast(res.error ?? res.conflict ?? t('toast.renameFailed'), 'error');
        return;
      }
      onClose();
      onRefreshBoth();
      return;
    }
    const res = await api.rename(dialog.source, target);
    if (!res.ok) {
      onToast(res.error ?? t('toast.renameFailed'), 'error');
      return;
    }
    onClose();
    onRefresh();
  };

  return (
    <>
      {dialog?.kind === 'copymove' ? (
        <CopyMoveDialog
          op={dialog.op}
          sources={dialog.sources}
          initialDest={dialog.dest}
          onEnqueued={onOpEnqueued}
          onClose={onClose}
          onToast={onToast}
        />
      ) : null}

      {dialog?.kind === 'extract' ? (
        <ExtractDialog
          sources={dialog.sources}
          initialDest={dialog.dest}
          initialFolder={dialog.folder}
          onEnqueued={onOpEnqueued}
          onClose={onClose}
          onToast={onToast}
        />
      ) : null}

      {dialog?.kind === 'archive' ? (
        <ArchiveDialog
          sources={dialog.sources}
          initialPath={dialog.dest}
          onEnqueued={onOpEnqueued}
          onClose={onClose}
          onToast={onToast}
        />
      ) : null}

      {dialog?.kind === 'archiveadd' ? (
        <ArchiveAddDialog
          op={dialog.op}
          archive={dialog.archive}
          destDir={dialog.destDir}
          sources={dialog.sources}
          onEnqueued={(opId) =>
            onOpEnqueued(opId, (res) => {
              // Move-into-archive cleanup runs after the queued op succeeds.
              if (res.ok && dialog.afterMove) {
                void dialog.afterMove();
              }
            })
          }
          onClose={onClose}
        />
      ) : null}

      {dialog?.kind === 'archivedelete' ? (
        <ArchiveDeleteDialog
          archive={dialog.archive}
          targets={dialog.targets}
          onEnqueued={onOpEnqueued}
          onClose={onClose}
        />
      ) : null}

      {dialog?.kind === 'mkdir' ? (
        <PromptDialog
          title={t('dialog.newFolder.title')}
          label={t('dialog.newFolder.label')}
          defaultValue={dialog.base}
          submitLabel={t('common.create')}
          onSubmit={(v) => void onCreateFolder(v)}
          onClose={onClose}
        />
      ) : null}

      {dialog?.kind === 'newfile' ? (
        <PromptDialog
          title={t('dialog.newFile.title')}
          label={t('dialog.newFile.label')}
          defaultValue={dialog.base}
          submitLabel={t('common.create')}
          onSubmit={(v) => void onCreateFile(v)}
          onClose={onClose}
        />
      ) : null}

      {dialog?.kind === 'rename' ? (
        <PromptDialog
          title={t('dialog.rename.title')}
          label={t('dialog.rename.label')}
          defaultValue={dialog.base}
          submitLabel={t('common.rename')}
          onSubmit={(v) => void onRename(v)}
          onClose={onClose}
        />
      ) : null}

      {dialog?.kind === 'bulkrename' ? (
        <BulkRenameDialog
          entries={dialog.entries}
          onClose={onClose}
          onDone={onRefresh}
          onToast={onToast}
        />
      ) : null}

      {dialog?.kind === 'delete' ? (
        <DeleteDialog
          targets={dialog.targets}
          names={dialog.names}
          recycle={dialog.recycle}
          onEnqueued={onOpEnqueued}
          onClose={onClose}
        />
      ) : null}

      {dialog?.kind === 'properties' ? (
        <PropertiesDialog path={dialog.path} onClose={onClose} onToast={onToast} />
      ) : null}

      {dialog?.kind === 'network' ? (
        <NetworkDialog
          locations={locations}
          onClose={onClose}
          onSave={onSaveLocations}
          onToast={onToast}
        />
      ) : null}

      {dialog?.kind === 'newitemhours' ? (
        <PromptDialog
          title={t('dialog.newItemHours.title')}
          label={t('dialog.newItemHours.label')}
          defaultValue={dialog.defaultValue}
          type="number"
          submitLabel={t('common.save')}
          onSubmit={(v) => {
            const h = parseInt(v, 10);
            if (!Number.isNaN(h) && h > 0) {
              useSettingsStore.getState().setNewItemHours(h);
            }
            onClose();
          }}
          onClose={onClose}
        />
      ) : null}
    </>
  );
}
