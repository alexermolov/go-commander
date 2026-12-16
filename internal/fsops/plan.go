package fsops

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"go-commander/internal/vfs"
)

// planEntry is one file or directory discovered while planning a source.
type planEntry struct {
	rel     string // path relative to the source root, slash-separated ("" = root itself)
	isDir   bool
	size    int64
	modTime time.Time
	open    func() (io.ReadCloser, error) // nil for directories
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
		info, err := os.Stat(realPath)
		if err != nil {
			return nil, err
		}
		if !info.IsDir() {
			sp.entries = append(sp.entries, planEntry{
				size:    info.Size(),
				modTime: info.ModTime(),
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
			pe := planEntry{rel: rel, isDir: d.IsDir(), size: info.Size(), modTime: info.ModTime()}
			if !d.IsDir() {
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

	// Inside an archive.
	fsys, err := vfs.FileSystemFor(ctx, realPath)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", realPath, err)
	}
	inner := filepath.ToSlash(innerPath)
	info, err := fs.Stat(fsys, inner)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		sp.entries = append(sp.entries, planEntry{
			size:    info.Size(),
			modTime: info.ModTime(),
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
		pe := planEntry{rel: rel, isDir: d.IsDir(), size: info.Size(), modTime: info.ModTime()}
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
