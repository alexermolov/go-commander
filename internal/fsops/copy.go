package fsops

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"go-commander/internal/vfs"
)

// CopyOptions controls copy/move behaviour.
type CopyOptions struct {
	OpID    string
	Op      string // "copy" or "move"
	Sources []string
	DestDir string
	Mode    string // "ask" | "overwrite" | "skip"
	// OnError is consulted when a single file cannot be copied or moved (for
	// example it is locked by another process). It may block while the user
	// decides. Choosing to skip leaves the source in place and continues with
	// the rest of the operation. A nil handler aborts on the first error.
	OnError func(ctx context.Context, path string, err error) CopyChoice
}

// CopyChoice is the caller's response when a file cannot be copied or moved.
type CopyChoice int

const (
	// CopyAbort stops the whole operation (the default when no handler is set).
	CopyAbort CopyChoice = iota
	// CopySkip leaves this path in place and continues with the rest.
	CopySkip
	// CopySkipAll leaves this and every subsequent failing path in place.
	CopySkipAll
)

// copyRun holds the per-operation state shared by the copy/move pipeline: the
// options, progress sink, the paths the user chose to skip, and the running
// skip-all decision. Directory and file steps consult decide through fail and
// failPlan so a single locked file does not abort the whole operation.
type copyRun struct {
	opts    CopyOptions
	ps      *progressState
	skipped []string
	skipAll bool
	// planDone/planFiles snapshot progress at the start of the current source
	// plan so failPlan can advance over whatever remains of it.
	planDone  int64
	planFiles int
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

// Run performs a copy or move operation. It returns the paths the user chose to
// skip because they could not be copied (empty when nothing was skipped) and
// the first fatal error, if any.
func (m *Manager) Run(opts CopyOptions) ([]string, error) {
	if opts.DestDir == "" {
		return nil, errors.New("destination is empty")
	}
	if len(opts.Sources) == 0 {
		return nil, errors.New("no sources")
	}
	for _, s := range opts.Sources {
		if vfs.IsVirtual(s) && opts.Op == "move" {
			return nil, ErrVirtual
		}
	}
	if st, err := os.Stat(opts.DestDir); err != nil || !st.IsDir() {
		return nil, fmt.Errorf("destination %q is not a directory", opts.DestDir)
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
			return nil, err
		}
		plans = append(plans, sp)
		total += sp.total
		totalFiles += len(sp.entries)
	}

	ps := m.newProgress(opts.OpID, opts.Op, total, totalFiles)
	ps.emit(true)

	r := &copyRun{opts: opts, ps: ps}
	err := r.runPlans(ctx, plans)
	ps.finish(err)
	return r.skipped, err
}

func (r *copyRun) runPlans(ctx context.Context, plans []*sourcePlan) error {
	for _, sp := range plans {
		if err := ctx.Err(); err != nil {
			return err
		}
		r.planDone = r.ps.p.Done
		r.planFiles = r.ps.fileCount
		if err := r.runPlan(ctx, sp); err != nil {
			return err
		}
	}
	return nil
}

// runPlan copies or moves a single source plan.
func (r *copyRun) runPlan(ctx context.Context, sp *sourcePlan) error {
	dst := filepath.Join(r.opts.DestDir, sp.base)
	if !sp.isDir {
		if r.opts.Op == "move" {
			return r.moveFile(ctx, sp, dst)
		}
		_, err := r.handleFile(ctx, r.opts.Mode, sp.vpath, dst, sp.entries[0])
		return err
	}
	if r.opts.Op == "move" {
		return r.moveDir(ctx, sp, dst)
	}
	// Copy directory tree.
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return r.failPlan(ctx, sp, err)
	}
	for _, entry := range sp.entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		target := filepath.Join(dst, filepath.FromSlash(entry.rel))
		if entry.isDir {
			if err := os.MkdirAll(target, 0o755); err != nil {
				if _, ferr := r.fail(ctx, sp.vpath+"/"+entry.rel, 0, 0, err); ferr != nil {
					return ferr
				}
			}
			continue
		}
		if _, err := r.handleFile(ctx, r.opts.Mode, sp.vpath+"/"+entry.rel, target, entry); err != nil {
			return err
		}
	}
	return nil
}

// handleFile copies a single planned file, resolving conflicts per mode and
// consulting the error handler when the copy fails. It reports whether the file
// was skipped so callers (move) can avoid deleting the source.
func (r *copyRun) handleFile(ctx context.Context, mode, displayPath, dst string, entry planEntry) (bool, error) {
	if err := r.copyInto(ctx, mode, displayPath, dst, entry); err != nil {
		return r.fail(ctx, displayPath, entry.size, 1, err)
	}
	return false, nil
}

// copyInto performs the actual file copy and conflict resolution.
func (r *copyRun) copyInto(ctx context.Context, mode, displayPath, dst string, entry planEntry) error {
	if st, err := os.Stat(dst); err == nil {
		if st.IsDir() {
			return fmt.Errorf("cannot overwrite directory %q with a file", dst)
		}
		switch mode {
		case "skip":
			r.ps.fileDone(displayPath)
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
	if err := copyWithProgress(ctx, out, rc, displayPath, r.ps); err != nil {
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
	r.ps.fileDone(displayPath)
	return nil
}

// decide asks the error handler whether to skip path. It remembers a skip-all
// decision so later failures are not prompted again. Cancellation is handled by
// the callers before decide is reached.
func (r *copyRun) decide(ctx context.Context, path string, err error) bool {
	if r.skipAll {
		return true
	}
	if r.opts.OnError == nil {
		return false
	}
	switch r.opts.OnError(ctx, path, err) {
	case CopySkipAll:
		r.skipAll = true
		return true
	case CopySkip:
		return true
	default:
		return false
	}
}

// fail consults the error handler for a single failed entry. It returns
// (true, nil) when the user chose to leave the entry in place (progress is
// advanced past it) or (false, err) when the operation should abort. Conflicts
// and cancellation are never skipped: a conflict is resolved by the operation
// mode, not by this handler.
func (r *copyRun) fail(ctx context.Context, path string, size int64, files int, err error) (bool, error) {
	if ctx.Err() != nil {
		return false, err
	}
	var conflict *ConflictError
	if errors.As(err, &conflict) {
		return false, err
	}
	if !r.decide(ctx, path, err) {
		return false, err
	}
	r.accountSkip(path, size, files)
	return true, nil
}

// failPlan handles an error that affects a whole source plan (a directory that
// cannot be created, a move that cannot complete). Skipping advances progress
// over whatever part of the plan has not been processed yet and returns nil.
func (r *copyRun) failPlan(ctx context.Context, sp *sourcePlan, err error) error {
	if ctx.Err() != nil {
		return err
	}
	var conflict *ConflictError
	if errors.As(err, &conflict) {
		return err
	}
	if !r.decide(ctx, sp.vpath, err) {
		return err
	}
	doneBytes := r.ps.p.Done - r.planDone
	doneFiles := r.ps.fileCount - r.planFiles
	if rem := sp.total - doneBytes; rem > 0 {
		r.ps.p.Done += rem
	}
	if rem := len(sp.entries) - doneFiles; rem > 0 {
		r.ps.fileCount += rem
		r.ps.p.Files = r.ps.fileCount
	}
	r.ps.p.File = sp.vpath
	r.skipped = append(r.skipped, sp.vpath)
	r.ps.emit(true)
	return nil
}

// accountSkip advances progress past a skipped path so the bar can still reach
// 100% and records it in the skipped list.
func (r *copyRun) accountSkip(path string, size int64, files int) {
	r.ps.p.Done += size
	if r.ps.p.Total > 0 && r.ps.p.Done > r.ps.p.Total {
		r.ps.p.Done = r.ps.p.Total
	}
	r.ps.fileCount += files
	r.ps.p.Files = r.ps.fileCount
	r.ps.p.File = path
	r.skipped = append(r.skipped, path)
	r.ps.emit(true)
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
func (r *copyRun) moveFile(ctx context.Context, sp *sourcePlan, dst string) error {
	if _, err := os.Stat(dst); err == nil {
		if r.opts.Mode == "skip" {
			r.ps.fileDone(sp.vpath)
			return nil
		}
		if r.opts.Mode != "overwrite" {
			return &ConflictError{Path: dst}
		}
		if err := os.Remove(dst); err != nil {
			return r.failPlan(ctx, sp, err)
		}
	}
	if err := os.Rename(sp.vpath, dst); err == nil {
		r.ps.fileDone(sp.vpath)
		return nil
	}
	// Cross-volume move: copy then remove the source. A skipped copy leaves the
	// source in place rather than deleting data that was never transferred.
	skipped, err := r.handleFile(ctx, "overwrite", sp.vpath, dst, sp.entries[0])
	if err != nil {
		return err
	}
	if skipped {
		return nil
	}
	if err := os.Remove(sp.vpath); err != nil {
		return r.failPlan(ctx, sp, err)
	}
	return nil
}

// moveDir tries a fast directory rename and falls back to copy+delete.
func (r *copyRun) moveDir(ctx context.Context, sp *sourcePlan, dst string) error {
	if _, err := os.Stat(dst); err == nil {
		if r.opts.Mode == "skip" {
			for range sp.entries {
				r.ps.fileDone(sp.vpath)
			}
			return nil
		}
		if r.opts.Mode != "overwrite" {
			return &ConflictError{Path: dst}
		}
		if err := os.RemoveAll(dst); err != nil {
			return r.failPlan(ctx, sp, err)
		}
	}
	if err := os.Rename(sp.vpath, dst); err == nil {
		for range sp.entries {
			r.ps.fileDone(sp.vpath)
		}
		return nil
	}
	// Cross-volume move: copy then remove the source.
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return r.failPlan(ctx, sp, err)
	}
	anySkipped := false
	for _, entry := range sp.entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		target := filepath.Join(dst, filepath.FromSlash(entry.rel))
		if entry.isDir {
			if err := os.MkdirAll(target, 0o755); err != nil {
				if _, ferr := r.fail(ctx, sp.vpath+"/"+entry.rel, 0, 0, err); ferr != nil {
					return ferr
				}
				anySkipped = true
			}
			continue
		}
		skipped, err := r.handleFile(ctx, "overwrite", sp.vpath+"/"+entry.rel, target, entry)
		if err != nil {
			return err
		}
		if skipped {
			anySkipped = true
		}
	}
	if anySkipped {
		// Leaving skipped files in the source tree means the tree cannot be
		// removed without losing them; keep it whole.
		return nil
	}
	if err := os.RemoveAll(sp.vpath); err != nil {
		return r.failPlan(ctx, sp, err)
	}
	return nil
}
