package fsops

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/mholt/archives"

	"go-commander/internal/vfs"
)

// ArchiveRequest describes packing sources into a new archive file.
// Sources may be real paths or paths inside an existing archive (read-only);
// the destination itself must be a real file path.
type ArchiveRequest struct {
	OpID     string
	Sources  []string
	DestPath string
	Mode     string // "ask" | "overwrite"
}

// entryInfo is a lightweight fs.FileInfo used to describe files and
// directories inside a new archive.
type entryInfo struct {
	name string
	size int64
	mode fs.FileMode
	mod  time.Time
	dir  bool
}

func (e entryInfo) Name() string       { return e.name }
func (e entryInfo) Size() int64        { return e.size }
func (e entryInfo) Mode() fs.FileMode  { return e.mode }
func (e entryInfo) ModTime() time.Time { return e.mod }
func (e entryInfo) IsDir() bool        { return e.dir }
func (e entryInfo) Sys() any           { return nil }

// countFile wraps a file being read into an archive to report progress and to
// mark the file as finished once the archiver closes it. before parks the read
// while the operation is paused.
type countFile struct {
	io.ReadCloser
	info    fs.FileInfo
	before  func() error
	onRead  func(int)
	onClose func()
}

func (f *countFile) Read(p []byte) (int, error) {
	if f.before != nil {
		if err := f.before(); err != nil {
			return 0, err
		}
	}
	n, err := f.ReadCloser.Read(p)
	if n > 0 {
		f.onRead(n)
	}
	return n, err
}

func (f *countFile) Stat() (fs.FileInfo, error) { return f.info, nil }

func (f *countFile) Close() error {
	err := f.ReadCloser.Close()
	f.onClose()
	return err
}

// Archive packs the given sources into a new archive file. The format is
// inferred from the destination extension.
func (m *Manager) Archive(req ArchiveRequest) error {
	if len(req.Sources) == 0 {
		return errors.New("no sources")
	}
	if strings.TrimSpace(req.DestPath) == "" {
		return errors.New("archive path is empty")
	}
	// Archiving streams straight into a local file; network locations are not
	// supported as either side yet (copy to a local folder first).
	if vfs.IsRemote(req.DestPath) {
		return errors.New("creating archives on network locations is not supported")
	}
	for _, s := range req.Sources {
		if vfs.IsRemote(s) {
			return errors.New("archiving from network locations is not supported; copy the files to a local folder first")
		}
	}
	if vfs.IsVirtual(req.DestPath) {
		return ErrVirtual
	}
	if st, err := os.Stat(req.DestPath); err == nil {
		if st.IsDir() {
			return fmt.Errorf("%q is a directory", req.DestPath)
		}
		if req.Mode != "overwrite" {
			return &ConflictError{Path: req.DestPath}
		}
	}

	ctx, cancel := m.track(req.OpID)
	defer m.untrack(req.OpID, cancel)

	format, _, err := archives.Identify(ctx, filepath.Base(req.DestPath), nil)
	if err != nil {
		return fmt.Errorf("unsupported archive format: %w", err)
	}
	archiver, ok := format.(archives.Archiver)
	if !ok {
		return fmt.Errorf("format %q cannot be created here, use .zip or .tar.*", filepath.Ext(req.DestPath))
	}

	plans := make([]*sourcePlan, 0, len(req.Sources))
	var total int64
	var totalFiles int
	for _, src := range req.Sources {
		sp, err := buildPlan(ctx, src)
		if err != nil {
			return err
		}
		plans = append(plans, sp)
		for _, e := range sp.entries {
			if !e.isDir {
				total += e.size
				totalFiles++
			}
		}
	}

	ps := m.newProgress(req.OpID, "archive", total, totalFiles)
	ps.emit(true)

	files := archiveEntries(ctx, plans, ps)

	out, err := os.Create(req.DestPath)
	if err != nil {
		ps.finish(err)
		return err
	}
	err = archiver.Archive(ctx, out, files)
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(req.DestPath)
	}
	ps.finish(err)
	return err
}

// archiveEntries converts the source plans into archive FileInfos, rooted at
// each source's base name.
func archiveEntries(ctx context.Context, plans []*sourcePlan, ps *progressState) []archives.FileInfo {
	var files []archives.FileInfo
	for _, sp := range plans {
		if !sp.isDir {
			files = append(files, archiveFileInfo(ctx, sp.base, sp.entries[0], ps))
			continue
		}
		files = append(files, archives.FileInfo{
			FileInfo:      entryInfo{name: sp.base, mode: fs.ModeDir | 0o755, dir: true},
			NameInArchive: sp.base,
		})
		for _, e := range sp.entries {
			files = append(files, archiveFileInfo(ctx, sp.base+"/"+e.rel, e, ps))
		}
	}
	return files
}

func archiveFileInfo(ctx context.Context, name string, e planEntry, ps *progressState) archives.FileInfo {
	info := entryInfo{name: path.Base(name), size: e.size, mode: 0o644, mod: e.modTime, dir: e.isDir}
	if e.isDir {
		info.mode = fs.ModeDir | 0o755
	}
	fi := archives.FileInfo{FileInfo: info, NameInArchive: name}
	if !e.isDir {
		open := e.open
		display := name
		fi.Open = func() (fs.File, error) {
			if err := ps.wait(ctx); err != nil {
				return nil, err
			}
			rc, err := open()
			if err != nil {
				return nil, err
			}
			ps.p.File = display
			return &countFile{
				ReadCloser: rc,
				info:       info,
				before:     func() error { return ps.wait(ctx) },
				onRead:     func(n int) { ps.addBytes(int64(n), display) },
				onClose:    func() { ps.fileDone(display) },
			}, nil
		}
	}
	return fi
}
