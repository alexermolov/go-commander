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
