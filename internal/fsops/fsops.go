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
	ps.emit(true)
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

// DeleteRequest describes a delete operation.
type DeleteRequest struct {
	OpID    string
	Paths   []string
	Recycle bool
}

// Delete removes the given real paths, optionally sending them to the
// recycle bin.
func (m *Manager) Delete(req DeleteRequest) error {
	if len(req.Paths) == 0 {
		return errors.New("nothing to delete")
	}
	for _, p := range req.Paths {
		if vfs.IsVirtual(p) {
			return ErrVirtual
		}
	}
	ctx, cancel := m.track(req.OpID)
	defer m.untrack(req.OpID, cancel)

	ps := m.newProgress(req.OpID, "delete", 0, len(req.Paths))
	ps.emit(true)

	var err error
	if req.Recycle {
		err = recycle(req.Paths)
		if err == nil {
			for _, p := range req.Paths {
				ps.fileDone(p)
			}
		}
	} else {
		for _, p := range req.Paths {
			if cerr := ctx.Err(); cerr != nil {
				err = cerr
				break
			}
			if perr := os.RemoveAll(p); perr != nil {
				err = perr
				break
			}
			ps.fileDone(p)
		}
	}
	ps.finish(err)
	return err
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
