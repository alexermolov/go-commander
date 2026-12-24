package vfs

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/mholt/archives"
)

// This file implements traversal into nested archives: virtual paths may
// cross several archive boundaries, e.g.
//
//	C:\dir\pack.zip\nested.zip\docs\file.txt
//
// Inner archives cannot be opened in place (the archive readers need a real
// seekable file), so each nested archive is materialized into a session temp
// file the first time it is entered and cached until the root archive's
// modification time changes. Editing nested archives is not supported.

// archiveLevel is one opened archive in a chain of nested archives.
type archiveLevel struct {
	fsys fs.FS
	path string // real path of this level's archive file (temp file for nested levels)
	// passwordCapable marks formats that may need a password to read (7z, rar).
	passwordCapable bool
	// probe marks levels whose index is read eagerly on open so that
	// password errors on encrypted headers surface at open time instead of
	// at first use.
	probe bool
}

// openLevel opens one archive file, prompting for a password and retrying
// when the level rejects access (7z/rar with encrypted headers).
func openLevel(ctx context.Context, path string) (archiveLevel, error) {
	for {
		lv, err := buildLevel(ctx, path)
		if err != nil {
			return lv, err
		}
		if lv.probe {
			if _, err := fs.ReadDir(lv.fsys, "."); err != nil {
				if isPasswordError(err) {
					pw, ok := askPassword(ctx, path)
					if !ok {
						return lv, err
					}
					SetPassword(path, pw)
					continue
				}
				return lv, err
			}
		}
		return lv, nil
	}
}

// buildLevel identifies the archive at path and builds its file system.
// Formats that support passwords get the cached password attached.
func buildLevel(ctx context.Context, path string) (archiveLevel, error) {
	f, err := os.Open(path)
	if err != nil {
		return archiveLevel{}, err
	}
	defer f.Close()
	format, _, err := archives.Identify(ctx, filepath.Base(path), f)
	if err != nil {
		return archiveLevel{}, fmt.Errorf("%s: %w", path, err)
	}
	lv := archiveLevel{path: path}
	switch fm := format.(type) {
	case archives.Zip:
		z := fm
		z.TextEncoding = archiveTextEncoding
		lv.fsys = &archives.ArchiveFS{Path: path, Format: normalizeFormat(z), Context: ctx}
	case archives.SevenZip:
		sz := fm
		sz.Password = PasswordFor(path)
		lv.fsys = &archives.ArchiveFS{Path: path, Format: normalizeFormat(sz), Context: ctx}
		lv.passwordCapable, lv.probe = true, true
	case archives.Rar:
		r := fm
		r.Password = PasswordFor(path)
		lv.fsys = &archives.ArchiveFS{Path: path, Format: normalizeFormat(r), Context: ctx}
		lv.passwordCapable, lv.probe = true, true
	case archives.Extractor:
		lv.fsys = &archives.ArchiveFS{Path: path, Format: normalizeFormat(fm), Context: ctx}
	case archives.Compression:
		lv.fsys = &archives.FileFS{Path: path, Compression: fm}
	default:
		return lv, fmt.Errorf("%s: unsupported archive format", path)
	}
	return lv, nil
}

// openChain resolves a virtual path into a chain of opened archive levels and
// the remaining path within the innermost one. enterRoot enters the final
// component when it names an archive file and vpath ends with a separator
// (listing an archive as a folder); without it, that component stays a file.
// On error the chain built so far is returned so the caller can retry with a
// password.
func openChain(ctx context.Context, vpath string, enterRoot bool) ([]archiveLevel, string, error) {
	realPath, innerPath, real := resolveReal(vpath)
	if real || innerPath == "" {
		return nil, "", fmt.Errorf("%s: not an archive path", vpath)
	}
	lv, err := openLevel(ctx, realPath)
	if err != nil {
		return nil, "", err
	}
	chain := []archiveLevel{lv}
	boundaries := []string{} // inner archive paths crossed so far (cache key parts)
	rest := innerPath
	for {
		if rest == "" || rest == "." {
			return chain, ".", nil
		}
		fsys := chain[len(chain)-1].fsys
		comp, after, ok, err := nextBoundary(fsys, rest)
		if err != nil {
			return chain, "", err
		}
		if ok {
			tmp, err := materialize(ctx, chain, boundaries, comp)
			if err != nil {
				return chain, "", err
			}
			boundaries = append(boundaries, comp)
			lv, err := openLevel(ctx, tmp)
			if err != nil {
				return chain, "", err
			}
			chain = append(chain, lv)
			rest = after
			continue
		}
		// No boundary inside rest. When the path ends with a separator and
		// the final component names an archive file, enter it as a folder.
		if enterRoot && IsEnterableName(path.Base(rest)) {
			if info, serr := fs.Stat(fsys, rest); serr == nil && !info.IsDir() {
				tmp, err := materialize(ctx, chain, boundaries, rest)
				if err != nil {
					return chain, "", err
				}
				boundaries = append(boundaries, rest)
				lv, err := openLevel(ctx, tmp)
				if err != nil {
					return chain, "", err
				}
				chain = append(chain, lv)
				return chain, ".", nil
			}
		}
		return chain, rest, nil
	}
}

// nextBoundary scans rest (a slash-separated path relative to fsys) for the
// first component that names an archive file and has path content after it.
// Components that merely look like archives but are directories are skipped.
func nextBoundary(fsys fs.FS, rest string) (comp, after string, ok bool, err error) {
	prefix := ""
	for _, part := range strings.Split(rest, "/") {
		if part == "" {
			continue
		}
		if prefix == "" {
			prefix = part
		} else {
			prefix = prefix + "/" + part
		}
		if !IsEnterableName(part) {
			continue
		}
		// Candidate boundary; a directory that merely looks like an archive
		// is a plain folder, not a boundary.
		info, serr := fs.Stat(fsys, prefix)
		if serr != nil {
			if errors.Is(serr, fs.ErrNotExist) {
				continue // the caller reports missing paths
			}
			return "", "", false, serr
		}
		if info.IsDir() {
			continue
		}
		tail := strings.TrimPrefix(rest, prefix+"/")
		if tail != rest && tail != "" {
			return prefix, tail, true, nil
		}
	}
	return "", "", false, nil
}

// virtualOp resolves vpath with openChain and runs op on the innermost file
// system. When access is rejected by a password-protected archive, the user
// is prompted (through AskPassword) and the whole chain is rebuilt and the
// operation retried, until it succeeds or the user cancels.
func virtualOp(ctx context.Context, vpath string, enterRoot bool, op func(fsys fs.FS, inner string) error) error {
	for {
		chain, inner, err := openChain(ctx, vpath, enterRoot)
		if err != nil {
			if len(chain) > 0 && isPasswordError(err) && retryPassword(ctx, chain) {
				continue
			}
			return err
		}
		err = op(chain[len(chain)-1].fsys, inner)
		if err == nil {
			return nil
		}
		if isPasswordError(err) && retryPassword(ctx, chain) {
			continue
		}
		return err
	}
}

// retryPassword prompts for the archive that most likely rejected access:
// the deepest password-capable level without a cached password, or, if every
// capable level already has one, the deepest capable level overall (a wrong
// cached password). It reports whether a new password was stored.
func retryPassword(ctx context.Context, chain []archiveLevel) bool {
	first := -1 // deepest password-capable level
	for i := len(chain) - 1; i >= 0; i-- {
		if !chain[i].passwordCapable {
			continue
		}
		if first == -1 {
			first = i
		}
		if PasswordFor(chain[i].path) == "" {
			first = i // deepest level still missing a password wins
			break
		}
	}
	if first == -1 {
		return false
	}
	pw, ok := askPassword(ctx, chain[first].path)
	if !ok {
		return false
	}
	SetPassword(chain[first].path, pw)
	return true
}

// OpenVirtual resolves a virtual path (one that traverses into an archive)
// into the innermost file system and the slash-separated path within it,
// crossing nested archives. enterRoot enters the final component when it
// names an archive file and vpath ends with a separator; otherwise that
// component stays a file. Password-protected archives prompt through
// AskPassword and are retried.
func OpenVirtual(ctx context.Context, vpath string, enterRoot bool) (fs.FS, string, error) {
	var fsys fs.FS
	var inner string
	err := virtualOp(ctx, vpath, enterRoot, func(f fs.FS, in string) error {
		fsys, inner = f, in
		// Stat to surface missing paths and password errors eagerly.
		if _, err := fs.Stat(f, in); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return nil, "", err
	}
	return fsys, inner, nil
}

// --- materialization cache for nested archives ---

type nestedCached struct {
	path string    // temp file with a copy of the nested archive
	mod  time.Time // root archive's modification time when cached
}

var nested struct {
	sync.Mutex
	dir   string                  // temp dir, created lazily
	cache map[string]nestedCached // cache key -> materialized copy
}

// hashOf returns a short hex hash of s, used for temp dir names.
func hashOf(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:8])
}

// nestedKey builds a cache key for a nested archive: the root archive path,
// the boundaries crossed so far and the nested archive's own inner path.
func nestedKey(root string, boundaries []string, entryPath string) string {
	parts := make([]string, 0, len(boundaries)+2)
	parts = append(parts, root)
	parts = append(parts, boundaries...)
	parts = append(parts, entryPath)
	return strings.Join(parts, "\x00")
}

// materialize copies the nested archive at entryPath (relative to the
// innermost level of chain) into a cached temp file and returns its path.
// The copy is invalidated when the root archive's modification time changes.
func materialize(ctx context.Context, chain []archiveLevel, boundaries []string, entryPath string) (string, error) {
	root := chain[0].path
	key := nestedKey(root, boundaries, entryPath)
	mod := time.Time{}
	if st, err := os.Stat(root); err == nil {
		mod = st.ModTime()
	}
	nested.Lock()
	defer nested.Unlock()
	if nested.dir == "" {
		dir, err := os.MkdirTemp("", "go-commander-nested-")
		if err != nil {
			return "", err
		}
		nested.dir = dir
		if nested.cache == nil {
			nested.cache = make(map[string]nestedCached)
		}
	}
	if c, ok := nested.cache[key]; ok && c.mod.Equal(mod) {
		return c.path, nil
	}
	src, err := chain[len(chain)-1].fsys.Open(entryPath)
	if err != nil {
		return "", err
	}
	defer src.Close()
	// One subdir per cache key so same-named archives at different levels do
	// not collide; the file itself keeps the archive's name so prompts and
	// listings show something meaningful.
	lvl := filepath.Join(nested.dir, hashOf(key))
	if err := os.MkdirAll(lvl, 0o700); err != nil {
		return "", err
	}
	tmp := filepath.Join(lvl, filepath.Base(entryPath))
	out, err := os.Create(tmp)
	if err != nil {
		return "", err
	}
	if _, err = io.Copy(out, src); err != nil {
		out.Close()
		os.Remove(tmp)
		return "", err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return "", err
	}
	nested.cache[key] = nestedCached{path: tmp, mod: mod}
	return tmp, nil
}

// CloseNestedCache removes the temp files of materialized nested archives.
// It is called when the application shuts down.
func CloseNestedCache() {
	nested.Lock()
	defer nested.Unlock()
	if nested.dir != "" {
		os.RemoveAll(nested.dir)
		nested.dir = ""
	}
	nested.cache = nil
}

// EditTarget splits a virtual path into the real archive file and the inner
// path for archive editing (rewriting the archive). It fails for paths that
// do not traverse into an archive and for nested archives (a path crossing
// more than one archive), which are read-only.
func EditTarget(vpath string) (archive, inner string, err error) {
	realPath, innerPath := Split(vpath)
	if innerPath == "" {
		return "", "", ErrVirtual
	}
	for start := 0; start < len(innerPath); {
		end := start
		for end < len(innerPath) && innerPath[end] != '/' {
			end++
		}
		comp := innerPath[start:end]
		if comp != "" && IsEnterableName(comp) && end < len(innerPath) {
			return "", "", errors.New("editing nested archives is not supported; extract the inner archive first")
		}
		if end >= len(innerPath) {
			break
		}
		start = end + 1
	}
	if innerPath == "." {
		return realPath, "", nil
	}
	return realPath, innerPath, nil
}
