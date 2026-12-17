// Renders the modal for the active dialog and owns the simple prompt-style
// submissions (mkdir / new file / rename). File-operation dialogs handle their
// own async work and report back via callbacks.

import {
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
import type { NetLocation, ViewerState } from '../types';
import { baseName, joinPath } from '../utils';

export type Dialog =
  | { kind: 'copymove'; op: 'copy' | 'move'; sources: string[]; dest: string; autoStart?: boolean; onDone?: () => void }
  | { kind: 'extract'; sources: string[]; dest: string; folder: boolean }
  | { kind: 'archive'; sources: string[]; dest: string }
  | { kind: 'mkdir'; base: string }
  | { kind: 'newfile'; base: string }
  | { kind: 'rename'; base: string; source: string }
  | { kind: 'bulkrename'; entries: BulkRenameEntry[] }
  | { kind: 'delete'; targets: string[]; names: string[] }
  | { kind: 'properties'; path: string }
  | { kind: 'network' }
  | { kind: 'newitemhours'; defaultValue: string };

interface DialogHostProps {
  dialog: Dialog | null;
  /** Directory new entries are created in and renames happen relative to. */
  dir: string;
  locations: NetLocation[];
  onClose: () => void;
  onRefresh: () => void;
  onRefreshBoth: () => void;
  onOpenViewer: (state: ViewerState) => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
  onSetNewItemHours: (hours: number) => void;
  onSaveLocations: (locations: NetLocation[]) => void;
}

export default function DialogHost({
  dialog,
  dir,
  locations,
  onClose,
  onRefresh,
  onRefreshBoth,
  onOpenViewer,
  onToast,
  onSetNewItemHours,
  onSaveLocations,
}: DialogHostProps) {
  const { t } = useI18n();

  const onCreateFolder = async (value: string) => {
    const target = joinPath(dir, value);
    const res = await api.mkdir(target);
    if (!res.ok) {
      onToast(res.error ?? t('toast.mkdirFailed'), 'error');
    }
    onClose();
    onRefresh();
  };

  const onCreateFile = async (value: string) => {
    const target = joinPath(dir, value);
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
    onOpenViewer({ path: target, name: baseName(target), edit: true, virtual: false });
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
          autoStart={dialog.autoStart}
          onClose={onClose}
          onDone={() => {
            onRefreshBoth();
            dialog.onDone?.();
          }}
          onToast={onToast}
        />
      ) : null}

      {dialog?.kind === 'extract' ? (
        <ExtractDialog
          sources={dialog.sources}
          initialDest={dialog.dest}
          initialFolder={dialog.folder}
          onClose={onClose}
          onDone={onRefreshBoth}
          onToast={onToast}
        />
      ) : null}

      {dialog?.kind === 'archive' ? (
        <ArchiveDialog
          sources={dialog.sources}
          initialPath={dialog.dest}
          onClose={onClose}
          onDone={onRefresh}
          onToast={onToast}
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
          onClose={onClose}
          onDone={onRefreshBoth}
          onToast={onToast}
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
              onSetNewItemHours(h);
            }
            onClose();
          }}
          onClose={onClose}
        />
      ) : null}
    </>
  );
}
