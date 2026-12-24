// Package vfs provides a virtual file system layer that unifies access to
// real directories/files and paths that traverse into archive files
// (zip, 7z, rar, tar and friends) using a single path syntax:
//
//	C:\dir\archive.zip\inner\file.txt
//
// The path component that names an archive file switches the remainder of
// the path into that archive. The root of an archive is denoted by a
// trailing separator (e.g. "C:\dir\archive.zip\").
// Nested archives (an archive inside an archive) are traversed read-only:
// the inner archive is materialized into a temp file when entered. Editing
// archives (add/delete/update of entries) is implemented in fsops for
// formats with a writer (zip and the tar family); 7z and rar are read-only.
// Password-protected 7z and rar archives prompt for a password through the
// AskPassword hook.
package vfs

import (
	"context"
	"fmt"
	"go-commander/internal/remote"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/mholt/archives"
	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/charmap"
)

// Entry describes a single directory entry, real or inside an archive.
type Entry struct {
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	Mode      string `json:"mode"`
	ModTime   int64  `json:"modTime"` // unix millis
	IsDir     bool   `json:"isDir"`
	IsArchive bool   `json:"isArchive"` // enterable as a folder (real fs archives and nested archives)
	IsSymlink bool   `json:"isSymlink"`
	Real      bool   `json:"real"`  // lives on the real file system (not inside an archive)
	Attrs     string `json:"attrs"` // Windows attributes: R, H, S, A (empty elsewhere/in archives)
	Ext       string `json:"ext"`
}

// enterableExts lists file extensions that can be opened as folders.
// It is a superset of archives' lexical list (which lacks 7z/rar and
// single-file compression formats) restricted to formats we can read.
var enterableExts = []string{
	".zip", ".jar", ".war", ".apk", ".7z", ".rar",
	".tar", ".tar.gz", ".tgz", ".tar.bz2", ".tbz2", ".tbz",
	".tar.xz", ".txz", ".tar.zst", ".tar.lz4", ".tar.lz", ".tar.sz", ".tar.s2",
	".gz", ".bz2", ".xz", ".zst", ".lz4", ".sz", ".s2", ".lz",
}

func hasSuffixFold(s string, suffix string) bool {
	return len(s) >= len(suffix) && strings.EqualFold(s[len(s)-len(suffix):], suffix)
}

// IsEnterableName reports whether a file with this name can be entered
// (opened as a folder).
func IsEnterableName(name string) bool {
	for _, ext := range enterableExts {
		if hasSuffixFold(name, ext) {
			return true
		}
	}
	return false
}

func isSep(b byte) bool { return b == '/' || b == '\\' }

// Split splits a virtual path into the real on-disk path and the path inside
// the archive. innerPath is "" when the path does not traverse into an archive
// and "." when the path is the root of an archive.
// Network paths (scheme://host/...) never traverse into archives.
func Split(vpath string) (realPath, innerPath string) {
	if remote.IsRemote(vpath) {
		return vpath, ""
	}
	for start := 0; start <= len(vpath); {
		end := start
		for end < len(vpath) && !isSep(vpath[end]) {
			end++
		}
		comp := vpath[start:end]
		if comp != "" && IsEnterableName(comp) && end < len(vpath) {
			// There is content after this component: the path traverses
			// into the archive.
			realPath = filepath.Clean(vpath[:end])
			rest := strings.Trim(vpath[end+1:], "/\\")
			if rest == "" {
				return realPath, "."
			}
			return realPath, path.Clean(filepath.ToSlash(vpath[end+1:]))
		}
		if end >= len(vpath) {
			break
		}
		start = end + 1
	}
	return vpath, ""
}

// IsVirtual reports whether the path traverses into an archive.
func IsVirtual(vpath string) bool {
	_, inner := Split(vpath)
	return inner != ""
}

// archiveTextEncoding decodes ZIP entry names that are not flagged as UTF-8
// (the general-purpose bit 11 is unset). ZIPs produced by Windows tools in a
// Russian locale store such names in OEM CP866; without decoding they show up
// as mojibake. Files already marked UTF-8 are left untouched by the library.
var archiveTextEncoding encoding.Encoding = charmap.CodePage866

// FileSystemFor returns an fs.FS rooted at the given real path (a directory
// or an archive file).
func FileSystemFor(ctx context.Context, realPath string) (fs.FS, error) {
	if fsys, ok := archiveFSWithTextEncoding(ctx, realPath); ok {
		return fsys, nil
	}
	fsys, err := archives.FileSystem(ctx, realPath, nil)
	if err != nil {
		return nil, err
	}
	if afs, ok := fsys.(*archives.ArchiveFS); ok {
		afs.Format = normalizeFormat(afs.Format)
	}
	return fsys, nil
}

// archiveFSWithTextEncoding builds an ArchiveFS with CP866 name decoding for
// ZIP archives. It returns ok=false for anything else (directories, non-zip
// archives, unreadable paths) so the caller can fall back to archives.FileSystem.
func archiveFSWithTextEncoding(ctx context.Context, realPath string) (fs.FS, bool) {
	f, err := os.Open(realPath)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil || st.IsDir() {
		return nil, false
	}
	format, _, err := archives.Identify(ctx, filepath.Base(realPath), f)
	if err != nil {
		return nil, false
	}
	z, ok := format.(archives.Zip)
	if !ok {
		return nil, false
	}
	z.TextEncoding = archiveTextEncoding
	afs := &archives.ArchiveFS{Path: realPath, Format: z, Context: ctx}
	afs.Format = normalizeFormat(afs.Format)
	return afs, true
}

// Resolve returns the real on-disk path and the inner archive path for a
// virtual path, plus a flag telling whether the path is fully real (the
// archive-lookalike directory case is folded here).
func Resolve(vpath string) (realPath, innerPath string, isReal bool) {
	return resolveReal(vpath)
}

// resolveReal guards against real directories that merely look like archives
// (e.g. a directory named "backup.zip").
// It returns (realDiskPath, innerArchivePath, isReal).
func resolveReal(vpath string) (string, string, bool) {
	realPath, innerPath := Split(vpath)
	if innerPath == "" {
		return realPath, "", true
	}
	if st, err := os.Stat(realPath); err == nil && st.IsDir() {
		// The "archive" component is a plain directory on disk.
		return filepath.Join(realPath, filepath.FromSlash(innerPath)), "", true
	}
	return realPath, innerPath, false
}

// ListDir lists a real directory or a directory inside an archive (nested
// archives included). Entries are sorted: directories first, then
// case-insensitive by name. When showHidden is true (the default is false),
// entries carrying the hidden or system attribute are included on the real
// file system.
func ListDir(ctx context.Context, vpath string, showHidden ...bool) ([]Entry, error) {
	if IsRemote(vpath) {
		return listRemote(ctx, vpath)
	}
	realPath, _, real := resolveReal(vpath)
	if real {
		return listReal(realPath, len(showHidden) > 0 && showHidden[0])
	}
	var des []fs.DirEntry
	err := virtualOp(ctx, vpath, true, func(fsys fs.FS, inner string) error {
		var err error
		des, err = fs.ReadDir(fsys, inner)
		return err
	})
	if err != nil {
		return nil, err
	}
	entries := make([]Entry, 0, len(des))
	for _, de := range des {
		info, err := de.Info()
		if err != nil {
			continue
		}
		entries = append(entries, entryFrom(nameOf(de.Name()), info, false, ""))
	}
	sortEntries(entries)
	return entries, nil
}

func listReal(dir string, showHidden bool) ([]Entry, error) {
	des, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	entries := make([]Entry, 0, len(des))
	for _, de := range des {
		info, err := de.Info()
		if err != nil {
			continue
		}
		full := filepath.Join(dir, de.Name())
		if !showHidden && IsHidden(full) {
			continue
		}
		entries = append(entries, entryFrom(de.Name(), info, true, full))
	}
	sortEntries(entries)
	return entries, nil
}

func nameOf(name string) string {
	// Some archive formats store directory entries with a trailing slash.
	return strings.TrimSuffix(name, "/")
}

// normFileInfo wraps fs.FileInfo and overrides Name.
type normFileInfo struct {
	fs.FileInfo
	name string
}

func (fi normFileInfo) Name() string { return fi.name }

// normFile wraps fs.File so that Stat returns the normalized name.
type normFile struct {
	fs.File
	name string
}

func (f normFile) Stat() (fs.FileInfo, error) {
	info, err := f.File.Stat()
	if err != nil {
		return nil, err
	}
	return normFileInfo{FileInfo: info, name: f.name}, nil
}

// normalizeArchiveEntry rewrites backslashes to forward slashes in the archive
// entry name and in the embedded FileInfo so that mholt/archives sees it as a
// nested path.
func normalizeArchiveEntry(fi *archives.FileInfo) {
	if strings.Contains(fi.NameInArchive, `\`) {
		normalized := path.Clean(strings.ReplaceAll(fi.NameInArchive, `\`, "/"))
		fi.NameInArchive = normalized
		fi.FileInfo = normFileInfo{FileInfo: fi.FileInfo, name: path.Base(normalized)}
		if fi.Open != nil {
			name := path.Base(normalized)
			oldOpen := fi.Open
			fi.Open = func() (fs.File, error) {
				f, err := oldOpen()
				if err != nil {
					return nil, err
				}
				return normFile{File: f, name: name}, nil
			}
		}
	}
	if strings.Contains(fi.LinkTarget, `\`) {
		fi.LinkTarget = strings.ReplaceAll(fi.LinkTarget, `\`, "/")
	}
}

// normExtractor wraps an archives.Extractor and normalizes backslash path
// separators to forward slashes in entry names. Some Windows archivers store
// backslashes, which mholt/archives treats as literal file-name characters
// because it only splits on forward slashes.
type normExtractor struct {
	inner archives.Extractor
}

func (e *normExtractor) Extract(ctx context.Context, source io.Reader, handler archives.FileHandler) error {
	return e.inner.Extract(ctx, source, func(ctx context.Context, fi archives.FileInfo) error {
		normalizeArchiveEntry(&fi)
		return handler(ctx, fi)
	})
}

// normExtraction is like normExtractor but satisfies archives.Extraction
// (which embeds Format methods in addition to Extractor).
type normExtraction struct {
	archives.Extraction
}

func (e *normExtraction) Extract(ctx context.Context, source io.Reader, handler archives.FileHandler) error {
	return e.Extraction.Extract(ctx, source, func(ctx context.Context, fi archives.FileInfo) error {
		normalizeArchiveEntry(&fi)
		return handler(ctx, fi)
	})
}

// normalizeFormat wraps archive formats so that backslash path separators are
// treated the same as forward-slash separators.
func normalizeFormat(format archives.Extractor) archives.Extractor {
	if ca, ok := format.(archives.CompressedArchive); ok {
		ca.Extraction = &normExtraction{Extraction: ca.Extraction}
		return ca
	}
	if ca, ok := format.(*archives.CompressedArchive); ok {
		ca.Extraction = &normExtraction{Extraction: ca.Extraction}
		return ca
	}
	return &normExtractor{inner: format}
}

// EntryFrom builds an Entry for a real on-disk file at fullPath. It is used by
// search results, which enumerate the real file system directly.
func EntryFrom(fullPath string, info fs.FileInfo) Entry {
	return entryFrom(filepath.Base(fullPath), info, true, fullPath)
}

func entryFrom(name string, info fs.FileInfo, real bool, fullPath string) Entry {
	mode := info.Mode()
	e := Entry{
		Name:      name,
		Size:      info.Size(),
		Mode:      mode.String(),
		ModTime:   info.ModTime().UnixMilli(),
		IsDir:     info.IsDir(),
		IsArchive: !info.IsDir() && IsEnterableName(name),
		IsSymlink: real && mode&os.ModeSymlink != 0,
		Real:      real,
		Ext:       strings.ToLower(strings.TrimPrefix(filepath.Ext(name), ".")),
	}
	if real && fullPath != "" {
		e.Attrs = Attributes(fullPath)
	}
	return e
}

// sortEntries orders a listing directories-first and then by natural,
// case-insensitive name order ("file2" before "file10"). The frontend relies
// on this order for its default sort instead of re-sorting large directories
// on the main thread, so it must produce numeric-aware ordering here.
//
// Each name is reduced to a comparable natural key once and the entries are
// then ordered with plain string comparisons, which keeps the sort cheap even
// for very large directories.
func sortEntries(entries []Entry) {
	type keyedEntry struct {
		entry Entry
		key   string
	}
	keyed := make([]keyedEntry, len(entries))
	for i, e := range entries {
		keyed[i] = keyedEntry{entry: e, key: naturalKey(e.Name)}
	}
	sort.SliceStable(keyed, func(i, j int) bool {
		a, b := keyed[i], keyed[j]
		if a.entry.IsDir != b.entry.IsDir {
			return a.entry.IsDir
		}
		return a.key < b.key
	})
	for i := range keyed {
		entries[i] = keyed[i].entry
	}
}

// naturalNumberWidth is the zero-pad width for digit runs in naturalKey. It
// bounds the largest run compared numerically; names never carry 20-digit
// numbers, and longer runs still order sensibly (they are just not padded).
const naturalNumberWidth = 20

// naturalKey lowercases a name and zero-pads every digit run so that a plain
// byte-wise string comparison of two keys reproduces natural numeric order
// ("file2" < "file10"). It is the key behind sortEntries.
func naturalKey(name string) string {
	lower := strings.ToLower(name)
	var b strings.Builder
	b.Grow(len(lower) + 8)
	for i := 0; i < len(lower); {
		c := lower[i]
		if c < '0' || c > '9' {
			b.WriteByte(c)
			i++
			continue
		}
		j := i
		for j < len(lower) && lower[j] >= '0' && lower[j] <= '9' {
			j++
		}
		digits := strings.TrimLeft(lower[i:j], "0")
		if digits == "" {
			digits = "0"
		}
		if len(digits) < naturalNumberWidth {
			b.WriteString(strings.Repeat("0", naturalNumberWidth-len(digits)))
		}
		b.WriteString(digits)
		i = j
	}
	return b.String()
}

// OpenFile opens a real file, a file inside an archive (nested archives
// included) or a file on a network location for reading and returns its
// FileInfo.
func OpenFile(ctx context.Context, vpath string) (io.ReadCloser, fs.FileInfo, error) {
	if IsRemote(vpath) {
		return openRemote(ctx, vpath)
	}
	realPath, _, real := resolveReal(vpath)
	if real {
		f, err := openLocalFile(realPath)
		if err != nil {
			return nil, nil, err
		}
		info, err := f.Stat()
		if err != nil {
			f.Close()
			return nil, nil, err
		}
		if info.IsDir() {
			f.Close()
			return nil, info, fmt.Errorf("%s: is a directory", realPath)
		}
		return f, info, nil
	}
	var f fs.File
	err := virtualOp(ctx, vpath, false, func(fsys fs.FS, inner string) error {
		var err error
		f, err = fsys.Open(inner)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, nil, err
	}
	return f, info, nil
}

// Stat returns an Entry describing the virtual path (real, in-archive —
// nested archives included — or on a network location). A path ending with
// a separator that names an archive file stats that archive's root.
func Stat(ctx context.Context, vpath string) (Entry, error) {
	if IsRemote(vpath) {
		return statRemote(ctx, vpath)
	}
	realPath, innerPath, real := resolveReal(vpath)
	if real {
		info, err := os.Stat(realPath)
		if err != nil {
			return Entry{}, err
		}
		return entryFrom(filepath.Base(realPath), info, true, realPath), nil
	}
	var info fs.FileInfo
	// Enter the final component only when the path ends with a separator:
	// without it, an archive file is stat'ed as a file, not as its root.
	enterRoot := strings.HasSuffix(vpath, "/") || strings.HasSuffix(vpath, "\\")
	err := virtualOp(ctx, vpath, enterRoot, func(fsys fs.FS, inner string) error {
		var err error
		info, err = fs.Stat(fsys, inner)
		return err
	})
	if err != nil {
		return Entry{}, err
	}
	name := nameOf(info.Name())
	if innerPath == "." {
		name = filepath.Base(strings.TrimRight(vpath, `/\\`))
	}
	return entryFrom(name, info, false, ""), nil
}

// ModTimeOf returns the modification time of a virtual path.
func ModTimeOf(ctx context.Context, vpath string) (time.Time, error) {
	e, err := Stat(ctx, vpath)
	if err != nil {
		return time.Time{}, err
	}
	return time.UnixMilli(e.ModTime), nil
}

// Exists reports whether the virtual path exists (real or in-archive).
func Exists(ctx context.Context, vpath string) bool {
	_, err := Stat(ctx, vpath)
	return err == nil
}
