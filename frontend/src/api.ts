// Thin wrappers over the Wails-injected bindings (window.go / window.runtime).
// Using window.* directly avoids depending on generated wailsjs modules.

import type {
  AppConfig,
		ArchiveRequest,
		ArchiveEditRequest,
		CopyConflictEvent,
		CopyErrorEvent,
		DeleteErrorEvent,
		DeleteRequest,
		Drive,
		DuplicateGroup,
		ExtractRequest,
		FindBatch,
		FindDone,
		FindRequest,
		FindStartResult,
		HashResult,
		ListResult,
		OpResult,
		PathInfo,
		NetLocation,
		PasswordPromptEvent,
		Progress,
		QueuedOp,
		RenamePair,
		RunRequest,
		SizeInfo,
		SplitInfo,
		TerminalExitEvent,
		TerminalOutput,
		TerminalStartResult,
		TextResult,
} from './types';

type AnyFn = (...args: unknown[]) => Promise<unknown>;

interface Runtime {
  EventsOn: (name: string, cb: (...data: unknown[]) => void) => () => void;
  EventsOff: (name: string) => void;
  ClipboardSetText?: (text: string) => Promise<void> | void;
  OnFileDrop?: (cb: (x: number, y: number, paths: string[]) => void, useDropTarget?: boolean) => void;
  OnFileDropOff?: () => void;
}

declare global {
  interface Window {
    go?: {
      services: {
        FS: Record<string, AnyFn>;
        Ops: Record<string, AnyFn>;
        Viewer: Record<string, AnyFn>;
        ConfigService: Record<string, AnyFn>;
        Terminal: Record<string, AnyFn>;
        Network: Record<string, AnyFn>;
      };
    };
    runtime?: Runtime;
  }
}

export const isWails = (): boolean => Boolean(window.go?.services);

function bindings(): NonNullable<Window['go']>['services'] {
  if (!window.go?.services) {
    throw new Error('Wails bindings are unavailable (run via "wails dev" or the built app)');
  }
  return window.go.services;
}

export const api = {
  list: (path: string, showHidden = false) =>
    bindings().FS.List(path, showHidden) as Promise<ListResult>,
  split: (path: string) => bindings().FS.Split(path) as Promise<SplitInfo>,
  drives: () => bindings().FS.Drives() as Promise<Drive[]>,
  homeDir: () => bindings().FS.HomeDir() as Promise<string>,
  openWith: (path: string) => bindings().FS.OpenWith(path) as Promise<string>,
  contextMenu: (path: string, x: number, y: number) =>
    bindings().FS.ContextMenu(path, x, y) as Promise<string>,
  exists: (path: string) => bindings().FS.Exists(path) as Promise<boolean>,
  stat: (path: string) => bindings().FS.Stat(path) as Promise<PathInfo>,
  size: (paths: string[]) => bindings().FS.Size(paths) as Promise<SizeInfo>,
  findStart: (req: FindRequest) =>
    bindings().FS.FindStart(req) as Promise<FindStartResult>,
  findCancel: (searchId: string) =>
    bindings().FS.FindCancel(searchId) as Promise<boolean>,
  hash: (paths: string[], algorithm: string) =>
    bindings().FS.Hash(paths, algorithm) as Promise<HashResult[]>,
  findDuplicates: (paths: string[], algorithm: string) =>
    bindings().FS.FindDuplicates(paths, algorithm) as Promise<DuplicateGroup[]>,
  compareFiles: (a: string, b: string) =>
    bindings().FS.CompareFiles(a, b) as Promise<boolean>,
  resolvePassword: (id: string, password: string) =>
    bindings().FS.ResolvePassword(id, password) as Promise<boolean>,
  // Watch replaces the set of directories the backend watches for external
  // changes; changes arrive through onFsChanged.
  watch: (paths: string[]) => bindings().FS.Watch(paths) as Promise<string>,

  run: (req: RunRequest) => bindings().Ops.Run(req) as Promise<OpResult>,
  cancel: (opId: string) => bindings().Ops.Cancel(opId) as Promise<boolean>,
  // The operation queue: long operations run one at a time and report their
  // state through "op:queue" snapshots (see onQueue).
  queueRun: (req: RunRequest) => bindings().Ops.QueueRun(req) as Promise<QueuedOp[]>,
  queueDelete: (req: DeleteRequest) => bindings().Ops.QueueDelete(req) as Promise<QueuedOp[]>,
  queueExtract: (req: ExtractRequest) => bindings().Ops.QueueExtract(req) as Promise<QueuedOp[]>,
  queueArchive: (req: ArchiveRequest) => bindings().Ops.QueueArchive(req) as Promise<QueuedOp[]>,
  queueArchiveEdit: (req: ArchiveEditRequest) =>
    bindings().Ops.QueueArchiveEdit(req) as Promise<QueuedOp[]>,
  queueState: () => bindings().Ops.QueueState() as Promise<QueuedOp[]>,
  pauseOp: (opId: string) => bindings().Ops.PauseOp(opId) as Promise<boolean>,
  resumeOp: (opId: string) => bindings().Ops.ResumeOp(opId) as Promise<boolean>,
  cancelOp: (opId: string) => bindings().Ops.CancelOp(opId) as Promise<boolean>,
  retryOp: (opId: string, mode: string) => bindings().Ops.RetryOp(opId, mode) as Promise<boolean>,
  removeOp: (opId: string) => bindings().Ops.RemoveOp(opId) as Promise<boolean>,
  clearFinishedOps: () => bindings().Ops.ClearFinished() as Promise<boolean>,
  deletePaths: (req: DeleteRequest) => bindings().Ops.Delete(req) as Promise<OpResult>,
  resolveDeleteError: (opId: string, choice: 'skip' | 'skipall' | 'cancel') =>
    bindings().Ops.ResolveDeleteError(opId, choice) as Promise<boolean>,
  resolveCopyError: (opId: string, choice: 'skip' | 'skipall' | 'cancel') =>
    bindings().Ops.ResolveCopyError(opId, choice) as Promise<boolean>,
  resolveCopyConflict: (
    opId: string,
    choice: 'overwrite' | 'overwriteall' | 'skip' | 'skipall' | 'rename' | 'keepnewer' | 'keepnewerall' | 'cancel',
    newName = '',
  ) => bindings().Ops.ResolveCopyConflict(opId, choice, newName) as Promise<boolean>,
  mkdir: (path: string) => bindings().Ops.Mkdir(path) as Promise<OpResult>,
  rename: (oldPath: string, newPath: string) =>
    bindings().Ops.Rename(oldPath, newPath) as Promise<OpResult>,
  renameBatch: (pairs: RenamePair[]) =>
    bindings().Ops.RenameBatch(pairs) as Promise<OpResult>,
  archive: (req: ArchiveRequest) => bindings().Ops.Archive(req) as Promise<OpResult>,
  archiveEdit: (req: ArchiveEditRequest) =>
    bindings().Ops.ArchiveEdit(req) as Promise<OpResult>,
  extract: (req: ExtractRequest) => bindings().Ops.Extract(req) as Promise<OpResult>,

  read: (path: string, limit = 8 << 20) =>
    bindings().Viewer.Read({ path, limit }) as Promise<TextResult>,
  write: (path: string, content: string) =>
    bindings().Viewer.Write(path, content) as Promise<string>,
  saveCopy: (src: string, dest: string) =>
    bindings().Viewer.SaveCopy(src, dest) as Promise<string>,

  loadConfig: () => bindings().ConfigService.Load() as Promise<AppConfig>,
  saveConfig: (cfg: AppConfig) => bindings().ConfigService.Save(cfg) as Promise<string>,

  netSetLocations: (locs: NetLocation[]) =>
    bindings().Network.SetLocations(locs) as Promise<string>,
  netLocations: () => bindings().Network.Locations() as Promise<NetLocation[]>,
  netTest: (loc: NetLocation) => bindings().Network.Test(loc) as Promise<string>,
  netDisconnect: (id: string) => bindings().Network.Disconnect(id) as Promise<string>,
  netDisconnectAll: () => bindings().Network.DisconnectAll() as Promise<string>,

  termStart: (dir: string, cols: number, rows: number) =>
    bindings().Terminal.Start(dir, cols, rows) as Promise<TerminalStartResult>,
  termWrite: (sessionId: number, data: string) =>
    bindings().Terminal.Write(sessionId, data) as Promise<boolean>,
  termResize: (sessionId: number, cols: number, rows: number) =>
    bindings().Terminal.Resize(sessionId, cols, rows) as Promise<boolean>,
  termStop: (sessionId: number) => bindings().Terminal.Stop(sessionId) as Promise<boolean>,
  termStopAll: () => bindings().Terminal.StopAll() as Promise<boolean>,
};

// copyText puts text on the system clipboard, preferring the Wails runtime and
// falling back to the browser clipboard API.
export async function copyText(text: string): Promise<boolean> {
  const rt = window.runtime;
  if (rt?.ClipboardSetText) {
    try {
      await rt.ClipboardSetText(text);
      return true;
    } catch {
      // Fall through to the browser API.
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// onProgress subscribes to operation progress events and returns an unsubscribe fn.
export function onProgress(cb: (p: Progress) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('op:progress', (...args: unknown[]) => {
    cb(args[0] as Progress);
  });
}

// onQueue subscribes to operation-queue snapshots and returns an unsubscribe fn.
export function onQueue(cb: (ops: QueuedOp[]) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('op:queue', (...args: unknown[]) => {
    cb(args[0] as QueuedOp[]);
  });
}

// onDeleteError subscribes to delete failures that need a user decision.
export function onDeleteError(cb: (e: DeleteErrorEvent) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('op:deleteError', (...args: unknown[]) => {
    cb(args[0] as DeleteErrorEvent);
  });
}

// onCopyError subscribes to copy/move failures that need a user decision.
export function onCopyError(cb: (e: CopyErrorEvent) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('op:copyError', (...args: unknown[]) => {
    cb(args[0] as CopyErrorEvent);
  });
}

// onCopyConflict subscribes to per-file conflicts that need a user decision.
export function onCopyConflict(cb: (e: CopyConflictEvent) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('op:copyConflict', (...args: unknown[]) => {
    cb(args[0] as CopyConflictEvent);
  });
}

// onFindResults receives batches of hits from a running search.
export function onFindResults(cb: (batch: FindBatch) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('find:results', (...args: unknown[]) => {
    cb(args[0] as FindBatch);
  });
}

// onFindDone receives the completion event of a search.
export function onFindDone(cb: (done: FindDone) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('find:done', (...args: unknown[]) => {
    cb(args[0] as FindDone);
  });
}

// onFileDrop registers the native OS file-drop handler. The Wails runtime
// resolves dropped paths and reports the client-area coordinates in CSS pixels,
// which the caller uses to hit-test the target panel. The returned function
// unregisters the handler. Both are no-ops outside Wails or on runtimes without
// support.
export function onFileDrop(cb: (x: number, y: number, paths: string[]) => void): () => void {
  const rt = window.runtime;
  if (!rt?.OnFileDrop) {
    return () => {};
  }
  rt.OnFileDrop((x, y, paths) => {
    if (Array.isArray(paths) && paths.length > 0) {
      cb(x, y, paths);
    }
  }, false);
  return () => rt.OnFileDropOff?.();
}

// onFsChanged subscribes to backend directory-change reports (fs:changed),
// emitted when a watched directory's contents change on disk.
export function onFsChanged(cb: (dir: string) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('fs:changed', (...args: unknown[]) => {
    cb((args[0] as { dir: string }).dir);
  });
}

// onPasswordRequest subscribes to archive password prompts (7z/rar): the
// pending read blocks until the prompt is answered via api.resolvePassword.
export function onPasswordRequest(cb: (e: PasswordPromptEvent) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('fs:password', (...args: unknown[]) => {
    cb(args[0] as PasswordPromptEvent);
  });
}

// onTermOutput receives chunks of shell output (base64-encoded bytes).
export function onTermOutput(cb: (out: TerminalOutput) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('term:output', (...args: unknown[]) => {
    cb(args[0] as TerminalOutput);
  });
}

// onTermExit receives the end of a shell session.
export function onTermExit(cb: (e: TerminalExitEvent) => void): () => void {
  const rt = window.runtime;
  if (!rt) {
    return () => undefined;
  }
  return rt.EventsOn('term:exit', (...args: unknown[]) => {
    cb(args[0] as TerminalExitEvent);
  });
}
