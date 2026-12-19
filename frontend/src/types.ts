// Types mirroring the Go bindings (see fs.go, ops.go, viewer.go, config.go).

export interface Entry {
  name: string;
  size: number;
  mode: string;
  modTime: number; // unix millis
  isDir: boolean;
  isArchive: boolean;
  isSymlink: boolean;
  real: boolean; // lives on the real file system (not inside an archive)
  attrs: string; // Windows attributes: R, H, S, A
  ext: string;
}

export interface ListResult {
  path: string;
  entries: Entry[];
  error?: string;
}

export interface SplitInfo {
  real: string;
  inner: string;
  virtual: boolean;
}

export interface PathInfo {
  path: string;
  name: string;
  isDir: boolean;
  isSymlink: boolean;
  isArchive: boolean;
  virtual: boolean;
  size: number; // recursive for directories
  files: number;
  folders: number;
  modTime: number; // unix millis
  mode: string;
  attributes?: string;
  ext: string;
  error?: string;
}

export type DriveKind =
  | 'fixed'
  | 'removable'
  | 'network'
  | 'remote'
  | 'mtp'
  | 'cdrom'
  | 'ram'
  | 'unknown';

export interface Drive {
  path: string;
  label: string;
  kind: DriveKind;
  total: number;
  free: number;
}

export interface Progress {
  opId: string;
  op: string;
  done: number;
  total: number;
  files: number;
  totalFiles: number;
  file: string;
  finished: boolean;
  canceled: boolean;
  paused: boolean;
  error?: string;
}

// One entry of the operation-queue snapshot (api.onQueue). Finished entries
// carry their result and stay listed until dismissed.
export interface QueuedOp {
  opId: string;
  kind: 'copy' | 'move' | 'delete' | 'extract' | 'archive' | 'archiveEdit';
  state: 'queued' | 'running' | 'done' | 'error' | 'canceled' | 'conflict';
  source?: string;
  dest?: string;
  count: number;
  added: number;
  result?: OpResult;
}

export interface OpResult {
  ok: boolean;
  conflict?: string;
  error?: string;
  canceled: boolean;
  skipped?: string[];
}

export interface DeleteErrorEvent {
  opId: string;
  path: string;
  error: string;
}

export interface CopyErrorEvent {
  opId: string;
  /** "copy" | "move" — used for the prompt title. */
  op?: string;
  path: string;
  error: string;
}

// Emitted when a copy/move/extract target already exists; the user picks how to
// resolve it via api.resolveCopyConflict.
export interface CopyConflictEvent {
  opId: string;
  path: string;
  sourceSize: number;
  sourceModTime: number; // unix millis, 0 when unknown
  destSize: number;
  destModTime: number; // unix millis, 0 when unknown
}

export interface DirDiff {
  leftOnly: string[];
  rightOnly: string[];
  leftNewer: string[];
  rightNewer: string[];
  different: string[];
  equal: string[];
}

export interface RunRequest {
  opId: string;
  op: 'copy' | 'move';
  sources: string[];
  destDir: string;
  mode: 'ask' | 'overwrite' | 'skip' | 'newer';
}

export interface DeleteRequest {
  opId: string;
  paths: string[];
  recycle: boolean;
}

export interface ArchiveRequest {
  opId: string;
  sources: string[];
  destPath: string;
  mode: 'ask' | 'overwrite';
}

export interface ExtractRequest {
  opId: string;
  sources: string[];
  destDir: string;
  mode: 'ask' | 'overwrite' | 'skip';
  folder: boolean;
}

// A real file/directory (or a virtual path inside another archive) added to
// an archive under DestDir (an inner path; "" is the archive root).
export interface ArchiveAdd {
  source: string;
  destDir: string;
}

// Edits applied to an existing archive: entries to delete, rename or create,
// and sources to add. Zip and the tar family are editable; 7z/rar read-only.
export interface ArchiveEditRequest {
  opId: string;
  archive: string;
  deletes: string[];
  renames: RenamePair[];
  newDirs: string[];
  adds: ArchiveAdd[];
  mode: 'ask' | 'overwrite' | 'skip';
}

// Emitted when a password-protected archive (7z/rar) blocks a read operation
// until the user answers through api.resolvePassword.
export interface PasswordPromptEvent {
  id: string;
  name: string;
}

export interface RenamePair {
  old: string;
  new: string;
}

export interface FindRequest {
  root: string;
  roots: string[];
  mask: string;
  text: string;
  recursive: boolean;
  caseSensitive: boolean;
  regex: boolean;
  minSize: number;
  maxSize: number;
  minDate: number;
  maxDate: number;
  searchArchives: boolean;
  limit: number;
}

export interface FoundEntry extends Entry {
  path: string;
}

export interface TerminalStartResult {
  sessionId: number;
  shell: string;
  dir: string;
  error?: string;
}

export interface TerminalOutput {
  sessionId: number;
  data: string; // base64-encoded bytes
}

export interface TerminalExitEvent {
  sessionId: number;
  error?: string;
}

export interface FindStartResult {
  searchId: string;
  error?: string;
}

export interface FindBatch {
  searchId: string;
  entries: FoundEntry[];
}

export interface FindDone {
  searchId: string;
  error?: string;
  truncated: boolean;
  canceled: boolean;
  total: number;
}

export interface HashResult {
  path: string;
  hash: string;
  error?: string;
}

export interface DuplicateGroup {
  hash: string;
  paths: string[];
  size: number;
}

export interface TextResult {
  content: string;
  encoding: string;
  size: number;
  truncated: boolean;
  binary: boolean;
  kind: 'text' | 'binary' | 'image' | 'pdf';
  mime?: string;
}

export interface Bookmark {
  id: string;
  label: string;
  path: string;
}

// A saved network location (SFTP/FTP/WebDAV/SMB); mirrors remote.Location.
export interface NetLocation {
  id: string;
  name: string;
  kind: 'sftp' | 'ftp' | 'webdav' | 'smb' | 'mtp';
  host: string;
  port?: number; // 0 = protocol default
  user?: string;
  secret?: string; // password / key passphrase, stored in the local config
  keyPath?: string; // private key file (SFTP only)
  path?: string; // initial directory, or "/share/subdir" for SMB
  secure?: boolean; // FTPS (explicit TLS) / WebDAV over https
}

export interface SessionTab {
  path: string;
  sort?: Sort;
  cursor?: number;
  showHidden?: boolean;
}

export interface Session {
  left?: SessionTab[];
  right?: SessionTab[];
  activeLeft?: number;
  activeRight?: number;
}

export interface AppConfig {
  bookmarks: Bookmark[];
  locations?: NetLocation[];
  session?: Session;
}

// --- UI state -------------------------------------------------------------

export type SortKey = 'name' | 'ext' | 'size' | 'date';

export interface Sort {
  key: SortKey;
  dir: 1 | -1;
}

export interface SizeInfo {
  size: number;
  files: number;
  folders: number;
  paths: number;
  error?: string;
}

export interface TabState {
  id: string;
  path: string;
  history: string[];
  histIndex: number;
  cursor: number;
  cursorMem: Record<string, number>;
  selected: string[];
  filter: string;
  sort: Sort;
  entries: Entry[];
  error: string;
  loading: boolean;
  showHidden: boolean;
  computing: boolean;
  sizeInfo: SizeInfo | null;
}

export interface PanelState {
  tabs: TabState[];
  active: number;
}

export type Side = 'left' | 'right';

export interface ViewerState {
  path: string;
  name: string;
  edit: boolean;
  virtual: boolean;
  searchText?: string;
  caseSensitive?: boolean;
  regexp?: boolean;
}

export interface CompareFile {
  path: string;
  name: string;
}

export interface DiffState {
  left: CompareFile;
  right: CompareFile;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
}
