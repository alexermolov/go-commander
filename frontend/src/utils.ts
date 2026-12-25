// Path and formatting helpers.
//
// Paths are virtual: they may traverse into archives, e.g.
//   C:\dir\pack.zip\docs\guide.txt
// The root of an archive is denoted by a trailing separator:
//   C:\dir\pack.zip\

import { getLanguage, getLocale } from './i18n';
import type { Language } from './i18n';
import type { DirDiff, Entry } from './types';

const ARCHIVE_EXTS = [
  '.zip', '.jar', '.war', '.apk', '.7z', '.rar',
  '.tar', '.tar.gz', '.tgz', '.tar.bz2', '.tbz2', '.tbz',
  '.tar.xz', '.txz', '.tar.zst', '.tar.lz4', '.tar.lz', '.tar.sz', '.tar.s2',
  '.gz', '.bz2', '.xz', '.zst', '.lz4', '.sz', '.s2', '.lz',
];

export function isArchiveName(name: string): boolean {
  const lower = name.toLowerCase();
  return ARCHIVE_EXTS.some((ext) => lower.endsWith(ext));
}

const SEP = '\\';

// Remote paths use URI syntax: sftp://host[:port]/path. Credentials come from
// saved network locations, never from the path itself.
const REMOTE_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

export function isRemotePath(p: string): boolean {
  return REMOTE_RE.test(p);
}

// remoteRoot returns "scheme://authority" of a remote path, or null.
export function remoteRoot(p: string): string | null {
  const m = p.match(/^([a-z][a-z0-9+.-]*:\/\/[^\\/?#]+)/i);
  return m ? m[1] : null;
}

export function isSep(ch: string): boolean {
  return ch === '/' || ch === '\\';
}

// driveRootOf returns the drive root of a real Windows path, e.g. "C:\\" for
// "C:\\dir\\file", or null for remote and non-Windows paths.
export function driveRootOf(p: string): string | null {
  const m = p.match(/^([A-Za-z]):[\\/]/);
  return m ? `${m[1].toUpperCase()}:\\` : null;
}

export function baseName(p: string): string {
  if (isRemotePath(p)) {
    const root = remoteRoot(p);
    const rel = root ? p.slice(root.length).replace(/[\\/]+$/, '') : '';
    if (!rel) {
      // the location root: show the authority (host[:port])
      return root ? root.slice(root.indexOf('://') + 3) : p;
    }
    return rel.slice(rel.lastIndexOf('/') + 1);
  }
  const s = p.replace(/[\\/]+$/, '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i < 0 ? s : s.slice(i + 1);
}

// parentOf returns the parent location of a virtual path, or null for roots.
export function parentOf(p: string): string | null {
  if (isRemotePath(p)) {
    const root = remoteRoot(p);
    if (!root) {
      return null;
    }
    const rel = p.slice(root.length).replace(/[\\/]+$/, '');
    if (!rel) {
      return null; // the location root has no parent
    }
    const i = rel.lastIndexOf('/');
    const parentRel = i < 0 ? '' : rel.slice(0, i);
    return parentRel ? `${root}/${parentRel}` : `${root}/`;
  }
  const s = p.replace(/[\\/]+$/, '');
  if (!s) {
    return null;
  }
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  if (i < 0) {
    return null; // "C:" or bare name
  }
  let parent = s.slice(0, i);
  if (!parent) {
    return null;
  }
  if (/^[A-Za-z]:$/.test(parent)) {
    parent += SEP; // drive root
  } else if (isArchiveName(parent)) {
    parent = parent.replace(/[\\/]+$/, '') + SEP; // archive root keeps trailing sep
  }
  return parent;
}

// joinPath appends a child to a location, preserving the archive-root marker
// and the URI syntax of remote paths.
export function joinPath(p: string, name: string): string {
  if (isRemotePath(p)) {
    return p.replace(/\/+$/, '') + '/' + name;
  }
  if (p.endsWith('\\') || p.endsWith('/')) {
    return p + name;
  }
  return p + SEP + name;
}

// isVirtualPath reports whether the path traverses into an archive.
export function isVirtualPath(p: string): boolean {
  if (isRemotePath(p)) {
    return false; // archives on remote hosts are not enterable
  }
  const endsWithSep = /[\\/]$/.test(p);
  const comps = p.replace(/[\\/]+$/, '').split(/[\\/]+/);
  for (let i = 0; i < comps.length; i++) {
    if (isArchiveName(comps[i]) && (i < comps.length - 1 || endsWithSep)) {
      return true;
    }
  }
  return false;
}

// archiveFileOf returns the real path of the archive a virtual path lives in.
export function archiveFileOf(p: string): string | null {
  if (!isVirtualPath(p)) {
    return null;
  }
  const comps = p.replace(/[\\/]+$/, '').split(/[\\/]+/);
  for (let i = 0; i < comps.length; i++) {
    if (isArchiveName(comps[i])) {
      return comps.slice(0, i + 1).join(SEP);
    }
  }
  return null;
}

// hostDirOf returns the real directory containing the archive of a virtual
// path, or null when the path is real.
export function hostDirOf(p: string): string | null {
  const archive = archiveFileOf(p);
  if (!archive) {
    return null;
  }
  return parentOf(archive);
}

// innerPathOf returns the slash-separated path inside the archive ("" for
// real paths and for the archive root).
export function innerPathOf(p: string): string {
  const comps = p.replace(/[\\/]+$/, '').split(/[\\/]+/);
  for (let i = 0; i < comps.length; i++) {
    if (isArchiveName(comps[i]) && i < comps.length - 1) {
      return comps.slice(i + 1).join('/');
    }
  }
  return '';
}

// Archives whose entries can be edited (the archive is rewritten in place):
// the zip family and the tar family. 7z/rar are read-only (no pure-Go
// writer), and single-file compression formats (.gz, .bz2, ...) have no
// entry structure to edit.
const EDITABLE_ARCHIVE_EXTS = [
  '.zip', '.jar', '.war', '.apk',
  '.tar', '.tar.gz', '.tgz', '.tar.bz2', '.tbz2', '.tbz',
  '.tar.xz', '.txz', '.tar.zst', '.tar.lz4', '.tar.lz', '.tar.sz', '.tar.s2',
];

export function isEditableArchiveName(name: string): boolean {
  const lower = name.toLowerCase();
  return EDITABLE_ARCHIVE_EXTS.some((ext) => lower.endsWith(ext));
}

// isEditableArchiveVirtualPath reports whether entries at the virtual path
// can be edited: the host archive must be an editable format and the path
// must not traverse into a nested archive along the way (nested archives are
// read-only). The archive root itself ("pack.zip\\") is editable, and so is
// an entry that is itself an archive (e.g. "pack.zip\\nested.zip" — deleting
// or renaming that entry is fine).
export function isEditableArchiveVirtualPath(p: string): boolean {
  const archive = archiveFileOf(p);
  if (!archive || !isEditableArchiveName(baseName(archive))) {
    return false;
  }
  const inner = innerPathOf(p);
  if (!inner) {
    return true;
  }
  const comps = inner.split('/');
  for (let i = 0; i < comps.length - 1; i++) {
    if (isArchiveName(comps[i])) {
      return false; // the path enters a nested archive
    }
  }
  return true;
}

// isEditableArchiveDir reports whether new entries can be created in the
// directory at the virtual path: like isEditableArchiveVirtualPath, but the
// inner path must not contain an archive component at all — not even as the
// last one (the root of a nested archive is "pack.zip\\nested.zip\\", which
// is browsable but not editable).
export function isEditableArchiveDir(p: string): boolean {
  const archive = archiveFileOf(p);
  if (!archive || !isEditableArchiveName(baseName(archive))) {
    return false;
  }
  const inner = innerPathOf(p);
  if (!inner) {
    return true;
  }
  return !inner.split('/').some(isArchiveName);
}

// joinInner joins inner archive path components with the "/" separator used
// inside archives ("" is the archive root).
export function joinInner(dir: string, name: string): string {
  const d = dir.replace(/^[\\/]+/, '').replace(/[\\/]+$/, '');
  return d ? `${d}/${name}` : name;
}

export function formatSize(bytes: number): string {
  if (bytes === 0) {
    return '0';
  }
  const units = ['B', 'K', 'M', 'G', 'T', 'P'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  if (u === 0) {
    return `${bytes} B`;
  }
  const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)}${units[u]}`;
}

// Date formatters are cached per language: formatDate runs once per visible
// file row, so re-creating Intl.DateTimeFormat (and re-reading the language)
// on every call would dominate rendering of large directories.
const dateFormats: Partial<Record<Language, Intl.DateTimeFormat>> = {};

function dateFormat(lang: Language): Intl.DateTimeFormat {
  let fmt = dateFormats[lang];
  if (!fmt) {
    // hourCycle h23 avoids the "24:00" quirk some engines produce for
    // hour12: false at midnight.
    fmt = new Intl.DateTimeFormat(getLocale(lang), {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    dateFormats[lang] = fmt;
  }
  return fmt;
}

export function formatDate(ms: number): string {
  if (!ms) {
    return '';
  }
  const lang = getLanguage();
  let year = '';
  let month = '';
  let day = '';
  let hour = '';
  let minute = '';
  for (const part of dateFormat(lang).formatToParts(new Date(ms))) {
    switch (part.type) {
      case 'year':
        year = part.value;
        break;
      case 'month':
        month = part.value;
        break;
      case 'day':
        day = part.value;
        break;
      case 'hour':
        hour = part.value;
        break;
      case 'minute':
        minute = part.value;
        break;
    }
  }
  // Preserve the original layout: dotted for ru, slash-separated for en.
  const date = lang === 'en' ? `${month}/${day}/${year}` : `${day}.${month}.${year}`;
  return `${date} ${hour}:${minute}`;
}

export function formatCount(n: number): string {
  return n.toLocaleString(getLocale(getLanguage()));
}

export function uid(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// pathKey normalizes a real path for comparison: unified separators, no
// trailing separator and case-insensitive, so a panel's directory matches the
// backend's fsnotify reports regardless of drive-letter casing or trailing
// slashes.
export function pathKey(p: string): string {
  return p.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function computeDirDiff(left: Entry[], right: Entry[]): DirDiff {
  const diff: DirDiff = { leftOnly: [], rightOnly: [], leftNewer: [], rightNewer: [], different: [], equal: [] };
  const rightMap = new Map<string, Entry>();
  for (const e of right) {
    rightMap.set(e.name, e);
  }
  // Names of the left entries, so the right-only pass below is O(n) instead of
  // scanning the whole left listing for every right entry (O(n*m)).
  const leftNames = new Set<string>();
  for (const le of left) {
    leftNames.add(le.name);
    const re = rightMap.get(le.name);
    if (!re) {
      diff.leftOnly.push(le.name);
      continue;
    }
    if (le.isDir && re.isDir) {
      diff.equal.push(le.name);
      continue;
    }
    if (le.modTime > re.modTime) {
      diff.leftNewer.push(le.name);
    } else if (le.modTime < re.modTime) {
      diff.rightNewer.push(le.name);
    } else if (le.size !== re.size) {
      diff.different.push(le.name);
    } else {
      diff.equal.push(le.name);
    }
  }
  for (const re of right) {
    if (!leftNames.has(re.name)) {
      diff.rightOnly.push(re.name);
    }
  }
  return diff;
}

function cmpText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// naturalNumberWidth mirrors naturalNumberWidth in internal/vfs/vfs.go. Names
// are reduced to keys of the same shape so the frontend and backend agree on
// natural, case-insensitive order (and, incidentally, keep dot-prefixed names
// like ".git" before digits and letters because '.' sorts before them).
const naturalNumberWidth = 20;

// naturalKey lowercases a name and zero-pads every digit run so that a plain
// string comparison reproduces natural numeric order ("file2" < "file10").
function naturalKey(name: string): string {
  const lower = name.toLowerCase();
  if (!/[0-9]/.test(lower)) {
    return lower;
  }
  const parts: string[] = [];
  let i = 0;
  while (i < lower.length) {
    const c = lower.charCodeAt(i);
    if (c < 48 || c > 57) {
      let j = i + 1;
      while (j < lower.length) {
        const d = lower.charCodeAt(j);
        if (d >= 48 && d <= 57) {
          break;
        }
        j++;
      }
      parts.push(lower.slice(i, j));
      i = j;
      continue;
    }
    let j = i;
    while (j < lower.length) {
      const d = lower.charCodeAt(j);
      if (d < 48 || d > 57) {
        break;
      }
      j++;
    }
    let digits = lower.slice(i, j).replace(/^0+/, '');
    if (digits === '') {
      digits = '0';
    }
    if (digits.length < naturalNumberWidth) {
      parts.push('0'.repeat(naturalNumberWidth - digits.length));
    }
    parts.push(digits);
    i = j;
  }
  return parts.join('');
}

// reverseNameGroups turns a listing that the backend already returned in
// directories-first, name-ascending order into directories-first,
// name-descending order without re-sorting the whole directory.
function reverseNameGroups<T extends { isDir: boolean }>(entries: T[]): T[] {
  const out = entries.slice();
  let split = 0;
  while (split < out.length && out[split].isDir) {
    split++;
  }
  reverseRange(out, 0, split);
  reverseRange(out, split, out.length);
  return out;
}

function reverseRange<T>(arr: T[], start: number, end: number): void {
  for (let i = start, j = end - 1; i < j; i++, j--) {
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

// sortEntries orders a listing by key, keeping directories first.
//
// The backend returns every listing already in directories-first, natural
// (numeric-aware) name-ascending order, so the default sort trusts that order
// instead of re-sorting the whole directory on the main thread. Re-sorting
// large listings with an Intl.Collator used to cost hundreds of milliseconds
// and made entering a folder with many files stutter.
//
// The remaining keys sort a copy and fall back to the natural name key on
// ties (precomputed once per entry, cheap) rather than a per-comparison
// collator. Directories have no meaningful extension, so sorting by extension
// orders them by name.
export function sortEntries<T extends { isDir: boolean; name: string; ext: string; size: number; modTime: number }>(
  entries: T[],
  key: 'name' | 'ext' | 'size' | 'date',
  dir: 1 | -1,
): T[] {
  if (key === 'name') {
    return dir === 1 ? entries : reverseNameGroups(entries);
  }
  const keyed = entries.map((entry) => ({
    entry,
    nameKey: naturalKey(entry.name),
    extKey: entry.isDir ? '' : entry.ext.toLowerCase(),
  }));
  keyed.sort((x, y) => {
    const a = x.entry;
    const b = y.entry;
    if (a.isDir !== b.isDir) {
      return a.isDir ? -1 : 1;
    }
    let r = 0;
    if (key === 'ext') {
      if (!a.isDir) {
        r = cmpText(x.extKey, y.extKey);
      }
      if (r === 0) {
        r = cmpText(x.nameKey, y.nameKey);
      }
    } else if (key === 'size') {
      r = a.size - b.size;
      if (r === 0) {
        r = cmpText(x.nameKey, y.nameKey);
      }
    } else {
      r = a.modTime - b.modTime;
      if (r === 0) {
        r = cmpText(x.nameKey, y.nameKey);
      }
    }
    return r * dir;
  });
  return keyed.map((k) => k.entry);
}
