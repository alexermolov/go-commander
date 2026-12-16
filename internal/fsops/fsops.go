// Package fsops implements file operations (copy, move, delete, mkdir,
// rename) with progress reporting and conflict detection. Sources may be
// virtual paths that traverse into archives (copy-only).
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
	"sync"
	"time"

	"github.com/mholt/archives"

	"go-commander/internal/vfs"
)

// Progress describes the state of a running operation.
type Progress struct {
	OpID     string `json:"opId"`
	Op       string `json:"op"`
	Done     int64  `json:"done"`
	Total    int64  `json:"total"`
	Files    int    `json:"files"`
	TotalFs  int    `json:"totalFiles"`
	File     string `json:"file"`
	Finished bool   `json:"finished"`
	Canceled bool   `json:"canceled"`
	Error    string `json:"error,omitempty"`
}

// ConflictError is returned when a target file already exists and the
// operation mode is "ask".
type ConflictError struct{ Path string }

func (e *ConflictError) Error() string { return "target already exists: " + e.Path }

// ErrVirtual reports an operation attempted on a path inside an archive.
var ErrVirtual = errors.New("operation is not supported inside an archive")

// Manager runs file operations and tracks cancellation handles.
type Manager struct {
	mu   sync.Mutex
	ops  map[string]context.CancelFunc
	emit func(Progress)
}

// NewManager creates a Manager that reports progress through emit.
func NewManager(emit func(Progress)) *Manager {
	return &Manager{ops: make(map[string]context.CancelFunc), emit: emit}
}

// Cancel aborts the operation with the given id.
func (m *Manager) Cancel(opID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if cancel, ok := m.ops[opID]; ok {
		cancel()
		return true
	}
	return false
}

func (m *Manager) track(opID string) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(context.Background())
	if opID != "" {
		m.mu.Lock()
		m.ops[opID] = cancel
		m.mu.Unlock()
	}
	return ctx, cancel
}

func (m *Manager) untrack(opID string, cancel context.CancelFunc) {
	cancel()
	if opID != "" {
		m.mu.Lock()
		delete(m.ops, opID)
		m.mu.Unlock()
	}
}

// ---------------------------------------------------------------- planning

type planEntry struct {
	rel     string // path relative to the source root, slash-separated ("" = root itself)
	isDir   bool
	size    int64
	modTime time.Time
	open    func() (io.ReadCloser, error) // nil for directories
}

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

// ------------------------------------------------------------------ copying

// CopyOptions controls copy/move behaviour.
type CopyOptions struct {
	OpID    string
	Op      string // "copy" or "move"
	Sources []string
	DestDir string
	Mode    string // "ask" | "overwrite" | "skip"
}

// progressState accumulates and throttles progress events.
type progressState struct {
	m         *Manager
	p         Progress
	lastEmit  time.Time
	fileCount int
}

func (m *Manager) newProgress(opID, op string, total int64, totalFiles int) *progressState {
	return &progressState{m: m, p: Progress{OpID: opID, Op: op, Total: total, TotalFs: totalFiles}}
}

func (ps *progressState) emit(force bool) {
	now := time.Now()
	if !force && now.Sub(ps.lastEmit) < 100*time.Millisecond {
		return
	}
	ps.lastEmit = now
	if ps.m.emit != nil {
		ps.m.emit(ps.p)
	}
}

func (ps *progressState) addBytes(n int64, file string) {
	ps.p.Done += n
	ps.p.File = file
	ps.emit(false)
}

func (ps *progressState) fileDone(file string) {
	ps.fileCount++
	ps.p.Files = ps.fileCount
	ps.p.File = file
	// Throttle like addBytes: bulk operations may touch tens of thousands of
	// files and emitting an event per file floods the UI. finish() forces the
	// final state out, so no update is lost.
	ps.emit(false)
}

func (ps *progressState) finish(err error) {
	ps.p.Finished = true
	ps.p.Error = ""
	if err != nil {
		if errors.Is(err, context.Canceled) {
			ps.p.Canceled = true
		} else {
			ps.p.Error = err.Error()
		}
	}
	ps.emit(true)
}

// Run performs a copy or move operation.
func (m *Manager) Run(opts CopyOptions) error {
	if opts.DestDir == "" {
		return errors.New("destination is empty")
	}
	if len(opts.Sources) == 0 {
		return errors.New("no sources")
	}
	for _, s := range opts.Sources {
		if vfs.IsVirtual(s) && opts.Op == "move" {
			return ErrVirtual
		}
	}
	if st, err := os.Stat(opts.DestDir); err != nil || !st.IsDir() {
		return fmt.Errorf("destination %q is not a directory", opts.DestDir)
	}

	ctx, cancel := m.track(opts.OpID)
	defer m.untrack(opts.OpID, cancel)

	// Plan all sources first for accurate totals.
	plans := make([]*sourcePlan, 0, len(opts.Sources))
	var total int64
	var totalFiles int
	for _, src := range opts.Sources {
		sp, err := buildPlan(ctx, src)
		if err != nil {
			return err
		}
		plans = append(plans, sp)
		total += sp.total
		totalFiles += len(sp.entries)
	}

	ps := m.newProgress(opts.OpID, opts.Op, total, totalFiles)
	ps.emit(true)

	err := m.runPlans(ctx, opts, plans, ps)
	ps.finish(err)
	return err
}

func (m *Manager) runPlans(ctx context.Context, opts CopyOptions, plans []*sourcePlan, ps *progressState) error {
	for _, sp := range plans {
		if err := ctx.Err(); err != nil {
			return err
		}
		dst := filepath.Join(opts.DestDir, sp.base)
		if !sp.isDir {
			if opts.Op == "move" {
				if err := m.moveFile(ctx, opts.Mode, sp, dst, ps); err != nil {
					return err
				}
				continue
			}
			if err := m.handleFile(ctx, opts.Mode, sp.vpath, dst, sp.entries[0], ps); err != nil {
				return err
			}
			continue
		}
		if opts.Op == "move" {
			if err := m.moveDir(ctx, opts.Mode, sp, dst, ps); err != nil {
				return err
			}
			continue
		}
		// Copy directory tree.
		if err := os.MkdirAll(dst, 0o755); err != nil {
			return err
		}
		for _, entry := range sp.entries {
			if err := ctx.Err(); err != nil {
				return err
			}
			target := filepath.Join(dst, filepath.FromSlash(entry.rel))
			if entry.isDir {
				if err := os.MkdirAll(target, 0o755); err != nil {
					return err
				}
				continue
			}
			if err := m.handleFile(ctx, opts.Mode, sp.vpath+"/"+entry.rel, target, entry, ps); err != nil {
				return err
			}
		}
	}
	return nil
}

// handleFile copies a single planned file, resolving conflicts per mode.
func (m *Manager) handleFile(ctx context.Context, mode, displayPath, dst string, entry planEntry, ps *progressState) error {
	if st, err := os.Stat(dst); err == nil {
		if st.IsDir() {
			return fmt.Errorf("cannot overwrite directory %q with a file", dst)
		}
		switch mode {
		case "skip":
			ps.fileDone(displayPath)
			return nil
		case "overwrite":
			if err := os.Remove(dst); err != nil {
				return err
			}
		default: // "ask"
			return &ConflictError{Path: dst}
		}
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	rc, err := entry.open()
	if err != nil {
		return fmt.Errorf("%s: %w", displayPath, err)
	}
	defer rc.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if err := copyWithProgress(ctx, out, rc, displayPath, ps); err != nil {
		out.Close()
		os.Remove(dst)
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	if !entry.modTime.IsZero() {
		_ = os.Chtimes(dst, time.Now(), entry.modTime)
	}
	ps.fileDone(displayPath)
	return nil
}

func copyWithProgress(ctx context.Context, dst io.Writer, src io.Reader, displayPath string, ps *progressState) error {
	buf := make([]byte, 1<<20) // 1 MiB
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, rerr := src.Read(buf)
		if n > 0 {
			if _, werr := dst.Write(buf[:n]); werr != nil {
				return werr
			}
			ps.addBytes(int64(n), displayPath)
		}
		if rerr == io.EOF {
			return nil
		}
		if rerr != nil {
			return rerr
		}
	}
}

// moveFile tries a fast rename and falls back to copy+delete for a single
// real file.
func (m *Manager) moveFile(ctx context.Context, mode string, sp *sourcePlan, dst string, ps *progressState) error {
	if _, err := os.Stat(dst); err == nil {
		if mode == "skip" {
			ps.fileDone(sp.vpath)
			return nil
		}
		if mode != "overwrite" {
			return &ConflictError{Path: dst}
		}
		if err := os.Remove(dst); err != nil {
			return err
		}
	}
	if err := os.Rename(sp.vpath, dst); err == nil {
		ps.fileDone(sp.vpath)
		return nil
	}
	// Cross-volume move: copy then remove the source.
	if err := m.handleFile(ctx, "overwrite", sp.vpath, dst, sp.entries[0], ps); err != nil {
		return err
	}
	return os.Remove(sp.vpath)
}

// moveDir tries a fast directory rename and falls back to copy+delete.
func (m *Manager) moveDir(ctx context.Context, mode string, sp *sourcePlan, dst string, ps *progressState) error {
	if _, err := os.Stat(dst); err == nil {
		if mode == "skip" {
			for range sp.entries {
				ps.fileDone(sp.vpath)
			}
			return nil
		}
		if mode != "overwrite" {
			return &ConflictError{Path: dst}
		}
		if err := os.RemoveAll(dst); err != nil {
			return err
		}
	}
	if err := os.Rename(sp.vpath, dst); err == nil {
		for range sp.entries {
			ps.fileDone(sp.vpath)
		}
		return nil
	}
	// Cross-volume move: copy then remove the source.
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	for _, entry := range sp.entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		target := filepath.Join(dst, filepath.FromSlash(entry.rel))
		if entry.isDir {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := m.handleFile(ctx, "overwrite", sp.vpath+"/"+entry.rel, target, entry, ps); err != nil {
			return err
		}
	}
	return os.RemoveAll(sp.vpath)
}

// ----------------------------------------------------------------- deleting

// DeleteChoice is the caller's response when a path cannot be removed.
type DeleteChoice int

const (
	// DeleteAbort stops the whole operation (the default when no handler is
	// set, preserving the pre-skip behaviour).
	DeleteAbort DeleteChoice = iota
	// DeleteSkip leaves this path in place and continues with the rest.
	DeleteSkip
	// DeleteSkipAll leaves this and every subsequent failing path in place.
	DeleteSkipAll
)

// DeleteRequest describes a delete operation.
type DeleteRequest struct {
	OpID    string
	Paths   []string
	Recycle bool
	// OnError is consulted when a path cannot be removed (for example a file
	// is locked by another process). It may block while the user decides. A
	// nil handler aborts on the first error. It is ignored when Recycle is set.
	OnError func(ctx context.Context, path string, err error) DeleteChoice
}

// Delete removes the given real paths, optionally sending them to the recycle
// bin. It returns the paths that were skipped because OnError chose to keep
// them, and the first fatal error (cancellation or an aborted path).
func (m *Manager) Delete(req DeleteRequest) ([]string, error) {
	if len(req.Paths) == 0 {
		return nil, errors.New("nothing to delete")
	}
	for _, p := range req.Paths {
		if vfs.IsVirtual(p) {
			return nil, ErrVirtual
		}
	}
	ctx, cancel := m.track(req.OpID)
	defer m.untrack(req.OpID, cancel)

	// Pre-scan to report accurate file and byte progress. Per-path counts are
	// kept so the recycle branch can advance the bar between batches.
	type treeCount struct {
		files int
		bytes int64
	}
	counts := make([]treeCount, len(req.Paths))
	var total int64
	var totalFiles int
	for i, p := range req.Paths {
		files, bytes := countTree(p)
		counts[i] = treeCount{files: files, bytes: bytes}
		totalFiles += files
		total += bytes
	}

	ps := m.newProgress(req.OpID, "delete", total, totalFiles)
	ps.emit(true)

	var err error
	var skipped []string
	if req.Recycle {
		// SHFileOperation is a single blocking call with no progress callback, so
		// sending everything at once leaves the bar at 0 until it completes.
		// Recycling in batches lets us advance progress after each batch.
		const recycleBatch = 64
		for i := 0; i < len(req.Paths); i += recycleBatch {
			if cerr := ctx.Err(); cerr != nil {
				err = cerr
				break
			}
			end := i + recycleBatch
			if end > len(req.Paths) {
				end = len(req.Paths)
			}
			if rerr := recycle(req.Paths[i:end]); rerr != nil {
				err = rerr
				break
			}
			for _, c := range counts[i:end] {
				ps.p.Done += c.bytes
				ps.fileCount += c.files
			}
			ps.p.Files = ps.fileCount
			ps.p.File = req.Paths[end-1]
			ps.emit(false)
		}
		ps.p.File = ""
	} else {
		decide := req.OnError
		if decide == nil {
			decide = func(context.Context, string, error) DeleteChoice { return DeleteAbort }
		}
		// Record which paths the user chose to leave behind and remember a
		// "skip all" decision so later failures are not prompted again.
		skipAll := false
		decideRecorded := func(c context.Context, path string, cerr error) DeleteChoice {
			if skipAll {
				skipped = append(skipped, path)
				return DeleteSkip
			}
			choice := decide(c, path, cerr)
			if choice == DeleteSkipAll {
				skipAll = true
			}
			if choice == DeleteSkip || choice == DeleteSkipAll {
				skipped = append(skipped, path)
			}
			return choice
		}
		for _, p := range req.Paths {
			if cerr := ctx.Err(); cerr != nil {
				err = cerr
				break
			}
			if _, perr := removeTree(ctx, p, ps, decideRecorded); perr != nil {
				err = perr
				break
			}
		}
	}
	ps.finish(err)
	return skipped, err
}

// countTree returns the number of files and their total size under path.
// Symlinks are counted as files and never followed; unreadable entries are
// ignored so a partial count still allows progress reporting.
func countTree(path string) (files int, bytes int64) {
	info, err := os.Lstat(path)
	if err != nil {
		return 0, 0
	}
	if !info.IsDir() {
		if info.Mode().IsRegular() {
			return 1, info.Size()
		}
		return 1, 0
	}
	_ = filepath.WalkDir(path, func(_ string, d fs.DirEntry, werr error) error {
		if werr != nil || d.IsDir() {
			return nil
		}
		files++
		if fi, ierr := d.Info(); ierr == nil && fi.Mode().IsRegular() {
			bytes += fi.Size()
		}
		return nil
	})
	return files, bytes
}

// skipPath advances progress past a path that will not be deleted so the
// operation can still complete at 100%. It counts the remaining subtree.
func skipPath(path string, ps *progressState) {
	files, bytes := countTree(path)
	ps.p.Done += bytes
	ps.fileCount += files
	ps.p.Files = ps.fileCount
	ps.p.File = path
	ps.emit(true)
}

// removeTree deletes path recursively, reporting progress and honoring
// cancellation. Read-only entries are made writable before retrying so the
// behaviour matches os.RemoveAll. Missing paths are treated as already gone.
// When a path cannot be removed, decide is consulted; choosing to skip leaves
// the path in place, lets its parent stay (it is no longer empty) and reports
// the subtree as skipped. The bool result reports whether anything was left
// behind.
func removeTree(ctx context.Context, path string, ps *progressState, decide func(context.Context, string, error) DeleteChoice) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		if decide(ctx, path, err) != DeleteAbort {
			skipPath(path, ps)
			return true, nil
		}
		return false, err
	}
	if info.IsDir() {
		entries, err := os.ReadDir(path)
		if err != nil {
			if decide(ctx, path, err) != DeleteAbort {
				skipPath(path, ps)
				return true, nil
			}
			return false, err
		}
		anySkipped := false
		for _, e := range entries {
			sk, err := removeTree(ctx, filepath.Join(path, e.Name()), ps, decide)
			if err != nil {
				return false, err
			}
			if sk {
				anySkipped = true
			}
		}
		if anySkipped {
			// A locked descendant leaves the directory non-empty; leave it be
			// rather than prompting again for the parent.
			return true, nil
		}
		if err := os.Remove(path); err != nil {
			_ = os.Chmod(path, 0o777)
			if rerr := os.Remove(path); rerr != nil {
				if decide(ctx, path, err) != DeleteAbort {
					skipPath(path, ps)
					return true, nil
				}
				return false, err
			}
		}
		return false, nil
	}
	if err := os.Remove(path); err != nil {
		retryErr := err
		if cerr := os.Chmod(path, 0o666); cerr == nil {
			retryErr = os.Remove(path)
		}
		if retryErr != nil {
			if decide(ctx, path, err) != DeleteAbort {
				skipPath(path, ps)
				return true, nil
			}
			return false, err
		}
	}
	if info.Mode().IsRegular() {
		ps.p.Done += info.Size()
	}
	ps.fileDone(path)
	return false, nil
}

// ---------------------------------------------------------------- archiving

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
// mark the file as finished once the archiver closes it.
type countFile struct {
	io.ReadCloser
	info    fs.FileInfo
	onRead  func(int)
	onClose func()
}

func (f *countFile) Read(p []byte) (int, error) {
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

	files := archiveEntries(plans, ps)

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
func archiveEntries(plans []*sourcePlan, ps *progressState) []archives.FileInfo {
	var files []archives.FileInfo
	for _, sp := range plans {
		if !sp.isDir {
			files = append(files, archiveFileInfo(sp.base, sp.entries[0], ps))
			continue
		}
		files = append(files, archives.FileInfo{
			FileInfo:      entryInfo{name: sp.base, mode: fs.ModeDir | 0o755, dir: true},
			NameInArchive: sp.base,
		})
		for _, e := range sp.entries {
			files = append(files, archiveFileInfo(sp.base+"/"+e.rel, e, ps))
		}
	}
	return files
}

func archiveFileInfo(name string, e planEntry, ps *progressState) archives.FileInfo {
	info := entryInfo{name: path.Base(name), size: e.size, mode: 0o644, mod: e.modTime, dir: e.isDir}
	if e.isDir {
		info.mode = fs.ModeDir | 0o755
	}
	fi := archives.FileInfo{FileInfo: info, NameInArchive: name}
	if !e.isDir {
		open := e.open
		display := name
		fi.Open = func() (fs.File, error) {
			rc, err := open()
			if err != nil {
				return nil, err
			}
			ps.p.File = display
			return &countFile{
				ReadCloser: rc,
				info:       info,
				onRead:     func(n int) { ps.addBytes(int64(n), display) },
				onClose:    func() { ps.fileDone(display) },
			}, nil
		}
	}
	return fi
}

// Mkdir creates a directory (and parents).
func (m *Manager) Mkdir(dir string) error {
	if vfs.IsVirtual(dir) {
		return ErrVirtual
	}
	return os.MkdirAll(dir, 0o755)
}

// Rename renames or moves a single real path.
func (m *Manager) Rename(oldPath, newPath string) error {
	if vfs.IsVirtual(oldPath) || vfs.IsVirtual(newPath) {
		return ErrVirtual
	}
	if _, err := os.Stat(newPath); err == nil {
		return fmt.Errorf("target already exists: %s", newPath)
	}
	return os.Rename(oldPath, newPath)
}

// RenamePair maps an existing path to its new name.
type RenamePair struct {
	Old string
	New string
}

// RenameBatch renames several paths as one logical operation. The whole request
// is validated up front so a bad target never leaves files half-renamed, and it
// is applied in two phases (source -> temporary -> final) so swaps and
// permutations (a->b, b->a) work without clobbering each other. On failure it
// rolls back as much as possible and returns the error.
func (m *Manager) RenameBatch(pairs []RenamePair) error {
	if len(pairs) == 0 {
		return errors.New("nothing to rename")
	}

	sourceSet := make(map[string]bool, len(pairs))
	for _, p := range pairs {
		if vfs.IsVirtual(p.Old) || vfs.IsVirtual(p.New) {
			return ErrVirtual
		}
		sourceSet[p.Old] = true
	}

	type op struct {
		old, new, temp string
	}
	ops := make([]op, 0, len(pairs))
	targets := make(map[string]bool, len(pairs))
	for _, p := range pairs {
		if p.Old == p.New {
			continue
		}
		if strings.TrimSpace(filepath.Base(p.New)) == "" {
			return errors.New("empty target name")
		}
		if targets[p.New] {
			return fmt.Errorf("duplicate target name: %s", filepath.Base(p.New))
		}
		targets[p.New] = true
		if _, err := os.Stat(p.Old); err != nil {
			return fmt.Errorf("%s: %w", filepath.Base(p.Old), err)
		}
		// The target may only already exist when it is itself being renamed
		// away in this same batch (a swap); otherwise it is a real conflict.
		if _, err := os.Stat(p.New); err == nil && !sourceSet[p.New] {
			return fmt.Errorf("target already exists: %s", filepath.Base(p.New))
		}
		ops = append(ops, op{old: p.Old, new: p.New})
	}
	if len(ops) == 0 {
		return nil
	}

	// Phase 1: move every source aside to a unique temporary name in its own
	// directory, freeing the target names.
	for i := range ops {
		ops[i].temp = tempRenameName(ops[i].old, i)
		if err := os.Rename(ops[i].old, ops[i].temp); err != nil {
			for j := i - 1; j >= 0; j-- {
				_ = os.Rename(ops[j].temp, ops[j].old)
			}
			return err
		}
	}

	// Phase 2: move the temporaries to their final names.
	for i := range ops {
		if err := os.Rename(ops[i].temp, ops[i].new); err != nil {
			for j := i - 1; j >= 0; j-- {
				_ = os.Rename(ops[j].new, ops[j].old)
			}
			for j := i; j < len(ops); j++ {
				_ = os.Rename(ops[j].temp, ops[j].old)
			}
			return err
		}
	}
	return nil
}

// tempRenameName builds a collision-resistant temporary name next to path so
// the two-phase rename stays on the same volume.
func tempRenameName(path string, seq int) string {
	name := fmt.Sprintf(".gcrename-%d-%d-%s", os.Getpid(), seq, filepath.Base(path))
	return filepath.Join(filepath.Dir(path), name)
}
