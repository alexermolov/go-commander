package fsops

import (
	"context"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"go-commander/internal/vfs"
)

// planEntry is one file, directory or symlink discovered while planning a source.
type planEntry struct {
	rel        string // path relative to the source root, slash-separated ("" = root itself)
	isDir      bool
	isLink     bool
	linkTarget string
	linkIsDir  bool // best-effort for Windows directory symlinks
	size       int64
	modTime    time.Time
	perm       os.FileMode
	open       func() (io.ReadCloser, error) // nil for directories and symlinks
}

// sourcePlan describes a single source to be copied, moved or archived.
type sourcePlan struct {
	vpath   string
	base    string // target file/dir name in the destination
	isDir   bool
	isReal  bool
	entries []planEntry
	total   int64
}

// fileCount returns the number of non-directory entries (files and symlinks)
// in the plan — exactly the entries the copy pipeline reports one by one, so
// progress totals match the per-file counter.
func (sp *sourcePlan) fileCount() int {
	n := 0
	for _, e := range sp.entries {
		if !e.isDir {
			n++
		}
	}
	return n
}

// buildPlan enumerates a source (real file, real directory or anything inside
// an archive).
func buildPlan(ctx context.Context, vpath string) (*sourcePlan, error) {
	realPath, innerPath, isReal := vfs.Resolve(vpath)
	sp := &sourcePlan{vpath: vpath, isReal: isReal}
	if innerPath == "" {
		sp.base = filepath.Base(realPath)
	} else if innerPath == "." {
		sp.base = filepath.Base(strings.TrimRight(vpath, `/\`))
	} else {
		sp.base = path.Base(innerPath)
	}

	if isReal {
		info, err := os.Lstat(realPath)
		if err != nil {
			return nil, err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			target, err := os.Readlink(realPath)
			if err != nil {
				return nil, err
			}
			pe := planEntry{
				isLink:     true,
				linkTarget: target,
				modTime:    info.ModTime(),
				perm:       info.Mode(),
			}
			if st, serr := os.Stat(realPath); serr == nil && st.IsDir() {
				pe.linkIsDir = true
			}
			sp.entries = append(sp.entries, pe)
			return sp, nil
		}
		if !info.IsDir() {
			sp.entries = append(sp.entries, planEntry{
				size:    info.Size(),
				modTime: info.ModTime(),
				perm:    info.Mode(),
				open:    func() (io.ReadCloser, error) { return os.Open(realPath) },
			})
			sp.total = info.Size()
			return sp, nil
		}
		sp.isDir = true
		err = filepath.WalkDir(realPath, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			rel, err := filepath.Rel(realPath, p)
			if err != nil {
				return err
			}
			if rel == "." {
				return nil
			}
			rel = filepath.ToSlash(rel)
			info, err := d.Info()
			if err != nil {
				return err
			}
			isSymlink := info.Mode()&fs.ModeSymlink != 0
			pe := planEntry{rel: rel, isDir: d.IsDir(), perm: info.Mode(), size: info.Size(), modTime: info.ModTime()}
			if isSymlink {
				target, err := os.Readlink(p)
				if err != nil {
					return err
				}
				pe.isLink = true
				pe.linkTarget = target
				if st, serr := os.Stat(p); serr == nil && st.IsDir() {
					pe.linkIsDir = true
				}
			} else if !d.IsDir() {
				file := p
				pe.open = func() (io.ReadCloser, error) { return os.Open(file) }
				sp.total += info.Size()
			}
			sp.entries = append(sp.entries, pe)
			return nil
		})
		if err != nil {
			return nil, err
		}
		return sp, nil
	}

	// Inside an archive (nested archives included; a trailing separator makes
	// a final archive-named entry its root, as extraction uses).
	enterRoot := strings.HasSuffix(vpath, "/") || strings.HasSuffix(vpath, `\`)
	fsys, inner, err := vfs.OpenVirtual(ctx, vpath, enterRoot)
	if err != nil {
		return nil, err
	}
	info, err := fs.Stat(fsys, inner)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		sp.entries = append(sp.entries, planEntry{
			size:    info.Size(),
			modTime: info.ModTime(),
			perm:    info.Mode(),
			open:    func() (io.ReadCloser, error) { return fsys.Open(inner) },
		})
		sp.total = info.Size()
		return sp, nil
	}
	sp.isDir = true
	err = fs.WalkDir(fsys, inner, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if p == inner {
			return nil
		}
		rel := strings.TrimPrefix(p, strings.TrimSuffix(inner, "/")+"/")
		info, err := d.Info()
		if err != nil {
			return err
		}
		pe := planEntry{rel: rel, isDir: d.IsDir(), perm: info.Mode(), size: info.Size(), modTime: info.ModTime()}
		if !d.IsDir() {
			entryPath := p
			pe.open = func() (io.ReadCloser, error) { return fsys.Open(entryPath) }
			sp.total += info.Size()
		}
		sp.entries = append(sp.entries, pe)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return sp, nil
}
