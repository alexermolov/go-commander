package vfs

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"go-commander/internal/remote"
)

// IsRemote reports whether the path addresses a network location
// (sftp://host/..., ftp://..., webdav://..., smb://..., mtp://...).
// UNC paths (\\server\\share) are not remote: the OS handles them.
func IsRemote(vpath string) bool { return remote.IsRemote(vpath) }

// ErrVirtual reports an operation attempted on a path inside an archive.
// It is defined here so both the vfs helpers and fsops share it.
var ErrVirtual = errors.New("operation is not supported inside an archive")

// errRemoteArchive is reported when an archive-style path is used under a
// network location: archives on remote hosts are not enterable.
var errRemoteArchive = errors.New("archives inside network locations are not supported")

// listRemote lists a directory on a network location.
func listRemote(ctx context.Context, vpath string) ([]Entry, error) {
	b, rel, err := remote.Default().Resolve(ctx, vpath)
	if err != nil {
		return nil, err
	}
	if _, inner := Split(vpath); inner != "" {
		return nil, errRemoteArchive
	}
	infos, err := b.List(rel)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", vpath, err)
	}
	entries := make([]Entry, 0, len(infos))
	for _, info := range infos {
		entries = append(entries, entryFrom(info.Name(), info, false, ""))
	}
	sortEntries(entries)
	return entries, nil
}

// statRemote returns an Entry describing a path on a network location.
func statRemote(ctx context.Context, vpath string) (Entry, error) {
	info, err := StatInfo(ctx, vpath)
	if err != nil {
		return Entry{}, err
	}
	name := Base(vpath)
	return entryFrom(name, info, false, ""), nil
}

// openRemote opens a file on a network location for reading.
func openRemote(ctx context.Context, vpath string) (io.ReadCloser, fs.FileInfo, error) {
	info, err := StatInfo(ctx, vpath)
	if err != nil {
		return nil, nil, err
	}
	if info.IsDir() {
		return nil, info, fmt.Errorf("%s: is a directory", vpath)
	}
	b, rel, err := remote.Default().Resolve(ctx, vpath)
	if err != nil {
		return nil, nil, err
	}
	rc, err := b.Open(rel)
	if err != nil {
		return nil, nil, err
	}
	return rc, info, nil
}

// StatInfo returns the fs.FileInfo of a virtual path (real, in-archive or
// remote). Remote Info values implement fs.FileInfo. Unlike Stat it does no
// attribute lookups and is meant for operation planning.
func StatInfo(ctx context.Context, vpath string) (fs.FileInfo, error) {
	if IsRemote(vpath) {
		if _, inner := Split(vpath); inner != "" {
			return nil, errRemoteArchive
		}
		b, rel, err := remote.Default().Resolve(ctx, vpath)
		if err != nil {
			return nil, err
		}
		info, err := b.Stat(rel)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", vpath, err)
		}
		return info, nil
	}
	realPath, innerPath, real := resolveReal(vpath)
	if real {
		return os.Stat(realPath)
	}
	fsys, err := FileSystemFor(ctx, realPath)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", realPath, err)
	}
	return fs.Stat(fsys, filepath.ToSlash(innerPath))
}

// Create opens vpath for writing, truncating an existing file. size hints the
// final content length (-1 when unknown); protocols that need it up front
// (WebDAV without chunked transfer) use it. Paths inside archives fail with
// ErrVirtual.
func Create(ctx context.Context, vpath string, size int64) (io.WriteCloser, error) {
	if IsRemote(vpath) {
		b, rel, err := remote.Default().Resolve(ctx, vpath)
		if err != nil {
			return nil, err
		}
		return b.Create(rel, size)
	}
	if IsVirtual(vpath) {
		return nil, ErrVirtual
	}
	return os.Create(vpath)
}

// Mkdir creates a directory (and parents) on the real or a remote file
// system. Paths inside archives fail with ErrVirtual.
func Mkdir(ctx context.Context, vpath string) error {
	if IsRemote(vpath) {
		b, rel, err := remote.Default().Resolve(ctx, vpath)
		if err != nil {
			return err
		}
		return b.MkdirAll(rel)
	}
	if IsVirtual(vpath) {
		return ErrVirtual
	}
	return os.MkdirAll(vpath, 0o755)
}

// Remove deletes a file or an empty directory on the real or a remote file
// system. Paths inside archives fail with ErrVirtual.
func Remove(ctx context.Context, vpath string) error {
	if IsRemote(vpath) {
		b, rel, err := remote.Default().Resolve(ctx, vpath)
		if err != nil {
			return err
		}
		return b.Remove(rel)
	}
	if IsVirtual(vpath) {
		return ErrVirtual
	}
	return os.Remove(vpath)
}

// RemoveAll deletes a path and everything under it on the real or a remote
// file system. Paths inside archives fail with ErrVirtual.
func RemoveAll(ctx context.Context, vpath string) error {
	if IsRemote(vpath) {
		b, rel, err := remote.Default().Resolve(ctx, vpath)
		if err != nil {
			return err
		}
		info, err := b.Stat(rel)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return b.Remove(rel)
		}
		infos, err := b.List(rel)
		if err != nil {
			return err
		}
		for _, child := range infos {
			if err := RemoveAll(ctx, Join(vpath, child.Name())); err != nil {
				return err
			}
		}
		return b.Remove(rel)
	}
	if IsVirtual(vpath) {
		return ErrVirtual
	}
	return os.RemoveAll(vpath)
}

// Rename renames or moves a path within the real file system or within one
// network location. Renaming across file systems (local <-> remote, or two
// remote locations) fails; use a copy/move operation for that. Paths inside
// archives fail with ErrVirtual.
func Rename(ctx context.Context, oldPath, newPath string) error {
	oldRemote, newRemote := IsRemote(oldPath), IsRemote(newPath)
	if oldRemote != newRemote {
		return errors.New("cannot rename across file systems; use copy/move instead")
	}
	if oldRemote {
		bOld, relOld, err := remote.Default().Resolve(ctx, oldPath)
		if err != nil {
			return err
		}
		bNew, relNew, err := remote.Default().Resolve(ctx, newPath)
		if err != nil {
			return err
		}
		if fmt.Sprintf("%p", bOld) != fmt.Sprintf("%p", bNew) {
			return errors.New("cannot rename across network locations; use copy/move instead")
		}
		return bOld.Rename(relOld, relNew)
	}
	if IsVirtual(oldPath) || IsVirtual(newPath) {
		return ErrVirtual
	}
	return os.Rename(oldPath, newPath)
}

// Join appends name to parent, preserving URI syntax for remote paths and
// the archive-root marker for local ones.
func Join(parent, name string) string {
	if IsRemote(parent) {
		return strings.TrimRight(parent, "/") + "/" + name
	}
	return filepath.Join(parent, name)
}

// Parent returns the directory containing vpath ("" at a root). Remote paths
// keep their scheme://authority prefix.
func Parent(vpath string) string {
	if IsRemote(vpath) {
		i := strings.Index(vpath, "://")
		if i < 0 {
			return ""
		}
		rest := strings.ReplaceAll(vpath[i+3:], "\\", "/")
		authority, rel := rest, ""
		if s := strings.IndexByte(rest, '/'); s >= 0 {
			authority, rel = rest[:s], rest[s+1:]
		}
		rel = strings.TrimRight(rel, "/")
		if rel == "" {
			return "" // the location root has no parent
		}
		if i := strings.LastIndexByte(rel, '/'); i >= 0 {
			rel = rel[:i]
		} else {
			rel = ""
		}
		return vpath[:i+3] + authority + "/" + rel
	}
	return filepath.Dir(vpath)
}

// Base returns the last path element of a virtual or remote path.
func Base(vpath string) string {
	if IsRemote(vpath) {
		i := strings.Index(vpath, "://")
		if i < 0 {
			return filepath.Base(vpath)
		}
		rest := strings.ReplaceAll(vpath[i+3:], "\\", "/")
		rest = strings.TrimRight(rest, "/")
		if s := strings.LastIndexByte(rest, '/'); s >= 0 {
			return rest[s+1:]
		}
		if at := strings.LastIndexByte(rest, '@'); at >= 0 {
			rest = rest[at+1:]
		}
		if c := strings.IndexByte(rest, ':'); c >= 0 {
			rest = rest[:c] // drop an explicit port
		}
		return rest // the authority: the location root itself
	}
	return filepath.Base(vpath)
}
