package fsops

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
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
	// OnConflict is consulted in "ask" mode when a target already exists. It may
	// block while the user decides how to resolve that single conflict, so the
	// copy resumes from the conflicting file instead of aborting and restarting.
	// When nil, "ask" mode surfaces a *ConflictError on the first conflict.
	OnConflict func(ctx context.Context, info ConflictInfo) ConflictChoice
	// OnError is consulted when a single file cannot be copied or moved (for
	// example it is locked by another process). It may block while the user
	// decides. Choosing to skip leaves the source in place and continues with
	// the rest of the operation. A nil handler aborts on the first error.
	OnError func(ctx context.Context, path string, err error) CopyChoice
}

// ConflictAction is the user's decision for a single existing target.
type ConflictAction int

const (
	// ConflictAbort stops the whole operation.
	ConflictAbort ConflictAction = iota
	// ConflictOverwrite replaces the existing target.
	ConflictOverwrite
	// ConflictOverwriteAll replaces this and every subsequent conflicting target.
	ConflictOverwriteAll
	// ConflictSkip leaves the existing target untouched.
	ConflictSkip
	// ConflictSkipAll leaves this and every subsequent conflicting target untouched.
	ConflictSkipAll
	// ConflictRename copies the source under a new, unique name.
	ConflictRename
	// ConflictKeepNewer overwrites only when the source is newer or larger than
	// the existing target.
	ConflictKeepNewer
	// ConflictKeepNewerAll applies ConflictKeepNewer to every subsequent conflict.
	ConflictKeepNewerAll
)

// ConflictInfo describes an existing destination that blocks a copy or move. It
// carries both sides so the "keep newer" and rename options can be applied.
type ConflictInfo struct {
	Path          string // destination path that already exists
	SourceSize    int64
	SourceModTime time.Time
	DestSize      int64
	DestModTime   time.Time
}

// ConflictChoice is the decision returned by a CopyOptions.OnConflict handler.
type ConflictChoice struct {
	Action ConflictAction
	// NewName is the base name to use with ConflictRename. Empty picks a unique
	// name automatically ("name (1).ext").
	NewName string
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
	// conflictAll is the bulk decision applied to subsequent conflicts once the
	// user picks a "*All" option, so they are only prompted once.
	conflictAll    ConflictAction
	hasConflictAll bool
	// planDone/planFiles snapshot progress at the start of the current source
	// plan so failPlan can advance over whatever remains of it.
	planDone  int64
	planFiles int
	// uniquify returns a not-yet-existing path next to dst, preferring the
	// given name. The local pipelines use uniqueName (os-based); the remote
	// pipeline substitutes a vfs-aware variant.
	uniquify func(dst, preferred string) string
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

// wait parks the operation while it is paused, honouring cancellation.
func (ps *progressState) wait(ctx context.Context) error {
	return ps.m.waitIfPaused(ctx, ps.p.OpID)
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
	// Refuse transfers whose destination is the source itself or lies inside
	// it (see checkSelfTarget) before any panel is touched, so both the local
	// and the remote pipeline are covered.
	for _, s := range opts.Sources {
		if err := checkSelfTarget(opts.Op, s, opts.DestDir); err != nil {
			return nil, err
		}
	}
	// Network locations (SFTP/FTP/WebDAV/SMB) go through a dedicated pipeline
	// that reads and writes via the vfs layer, so any local/remote combination
	// works. UNC paths (\\server\share) are handled by the OS and stay local.
	if vfs.IsRemote(opts.DestDir) {
		return m.runRemote(opts)
	}
	for _, s := range opts.Sources {
		if vfs.IsRemote(s) {
			return m.runRemote(opts)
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
		totalFiles += sp.fileCount()
	}

	ps := m.newProgress(opts.OpID, opts.Op, total, totalFiles)
	ps.emit(true)

	r := &copyRun{opts: opts, ps: ps}
	r.uniquify = uniqueName
	err := r.runPlans(ctx, plans)
	ps.finish(err)
	return r.skipped, err
}

// checkSelfTarget refuses a transfer whose destination is the source itself
// or lies inside the source directory. A copy onto itself would delete the
// source (the overwrite path removes the target before reading it), a copy
// into its own subtree duplicates the tree, and a move into itself is worse:
// the source tree is removed after the transfer, taking the freshly copied
// files with it. dst is where the source would land, mirroring runPlan and
// planRemote.
func checkSelfTarget(op, src, destDir string) error {
	if src == "" || destDir == "" || vfs.IsVirtual(src) {
		return nil // archive members are copy-only; the dest is a real or remote dir
	}
	dst := vfs.Join(destDir, vfs.Base(src))
	same, inside := sameOrInsidePath(dst, src)
	if !same && !inside {
		return nil
	}
	verb := "copy"
	if op == "move" {
		verb = "move"
	}
	if same {
		return fmt.Errorf("cannot %s %s: source and destination are the same", verb, src)
	}
	return fmt.Errorf("cannot %s %s into itself", verb, src)
}

// sameOrInsidePath reports whether dst equals src or lies inside the src
// directory. Local paths on Windows compare case-insensitively (NTFS is
// case-insensitive by default); remote trees compare case-sensitively, the
// usual server convention.
func sameOrInsidePath(dst, src string) (same, inside bool) {
	norm := func(p string) string {
		return strings.TrimRight(strings.ReplaceAll(p, `\`, "/"), "/")
	}
	d, s := norm(dst), norm(src)
	if s == "" {
		return false, false // a drive or location root cannot be guarded meaningfully
	}
	eq := strings.EqualFold
	if !(runtime.GOOS == "windows" && !vfs.IsRemote(d) && !vfs.IsRemote(s)) {
		eq = func(a, b string) bool { return a == b }
	}
	if eq(d, s) {
		return true, false
	}
	if len(d) > len(s) && eq(d[:len(s)], s) && d[len(s)] == '/' {
		return false, true
	}
	return false, false
}

func (r *copyRun) runPlans(ctx context.Context, plans []*sourcePlan) error {
	for _, sp := range plans {
		if err := r.ps.wait(ctx); err != nil {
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
		_, err := r.handleFile(ctx, r.opts.Mode, sp.vpath, sp.vpath, dst, sp.entries[0])
		return err
	}
	if r.opts.Op == "move" {
		return r.moveDir(ctx, sp, dst)
	}
	// Copy directory tree.
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return r.failPlan(ctx, sp, err)
	}
	type dirMeta struct {
		path    string
		srcReal string
		entry   planEntry
	}
	var dirMetas []dirMeta
	for _, entry := range sp.entries {
		if err := r.ps.wait(ctx); err != nil {
			return err
		}
		target := filepath.Join(dst, filepath.FromSlash(entry.rel))
		if entry.isDir {
			if err := os.MkdirAll(target, 0o755); err != nil {
				if _, ferr := r.fail(ctx, sp.vpath+"/"+entry.rel, 0, 0, err); ferr != nil {
					return ferr
				}
			}
			srcReal := ""
			if sp.isReal {
				srcReal = filepath.Join(sp.vpath, filepath.FromSlash(entry.rel))
			}
			dirMetas = append(dirMetas, dirMeta{path: target, srcReal: srcReal, entry: entry})
			continue
		}
		srcDisplay := sp.vpath + "/" + entry.rel
		srcReal := ""
		if sp.isReal {
			srcReal = filepath.Join(sp.vpath, filepath.FromSlash(entry.rel))
		}
		if _, err := r.handleFile(ctx, r.opts.Mode, srcDisplay, srcReal, target, entry); err != nil {
			return err
		}
	}
	// Apply directory metadata in reverse order so children are set before parents.
	for i := len(dirMetas) - 1; i >= 0; i-- {
		d := dirMetas[i]
		if d.srcReal != "" {
			_ = applyPermissions(d.srcReal, d.path, d.entry)
		}
		if !d.entry.modTime.IsZero() {
			_ = os.Chtimes(d.path, time.Now(), d.entry.modTime)
		}
	}
	return nil
}

// handleFile copies a single planned file, resolving conflicts per mode and
// consulting the error handler when the copy fails. It reports whether the file
// was skipped so callers (move) can avoid deleting the source.
func (r *copyRun) handleFile(ctx context.Context, mode, displayPath, srcReal, dst string, entry planEntry) (bool, error) {
	if err := r.copyInto(ctx, mode, displayPath, srcReal, dst, entry); err != nil {
		return r.fail(ctx, displayPath, entry.size, 1, err)
	}
	return false, nil
}

// copyInto performs the actual file copy and conflict resolution.
func (r *copyRun) copyInto(ctx context.Context, mode, displayPath, srcReal, dst string, entry planEntry) error {
	var overwrite bool
	if st, err := os.Stat(dst); err == nil {
		if st.IsDir() {
			return fmt.Errorf("cannot overwrite directory %q with a file", dst)
		}
		d, rerr := r.resolveConflict(ctx, mode, dst, st, ConflictInfo{
			Path:          dst,
			SourceSize:    entry.size,
			SourceModTime: entry.modTime,
			DestSize:      st.Size(),
			DestModTime:   st.ModTime(),
		}, false)
		if rerr != nil {
			return rerr
		}
		if d.skip {
			r.accountSkip(displayPath, entry.size, 1)
			return nil
		}
		overwrite = d.overwrite
		dst = d.dst
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	// An existing target is replaced only after the new content is fully
	// written to a staged sibling, so a read error or a locked source never
	// destroys the target.
	target := dst
	staging := ""
	if overwrite {
		staging = stagingName(dst)
		target = staging
	}
	commit := func() error {
		if staging == "" {
			return nil
		}
		if err := os.Remove(dst); err != nil {
			os.Remove(staging)
			return err
		}
		if err := os.Rename(staging, dst); err != nil {
			os.Remove(staging)
			return err
		}
		return nil
	}
	if entry.isLink {
		if err := createSymlink(entry.linkTarget, target, entry.linkIsDir); err != nil {
			return fmt.Errorf("%s: %w", displayPath, err)
		}
		// Symlink timestamps are deliberately left alone: os.Chtimes follows the
		// link and would modify the file it points to (possibly outside the
		// destination).
		if srcReal != "" {
			_ = applyPermissions(srcReal, target, entry)
		}
		if err := commit(); err != nil {
			return err
		}
		r.ps.fileDone(displayPath)
		return nil
	}
	rc, err := entry.open()
	if err != nil {
		return fmt.Errorf("%s: %w", displayPath, err)
	}
	defer rc.Close()
	out, err := os.Create(target)
	if err != nil {
		return err
	}
	if err := copyWithProgress(ctx, out, rc, displayPath, r.ps); err != nil {
		out.Close()
		os.Remove(target)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(target)
		return err
	}
	if !entry.modTime.IsZero() {
		_ = os.Chtimes(target, time.Now(), entry.modTime)
	}
	if srcReal != "" {
		_ = applyPermissions(srcReal, target, entry)
	}
	if err := commit(); err != nil {
		return err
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
	if ctx.Err() != nil || errors.Is(err, context.Canceled) {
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
	if ctx.Err() != nil || errors.Is(err, context.Canceled) {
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
	if rem := sp.fileCount() - doneFiles; rem > 0 {
		r.ps.fileCount += rem
		r.ps.p.Files = r.ps.fileCount
	}
	r.ps.p.File = sp.vpath
	r.skipped = append(r.skipped, sp.vpath)
	r.ps.emit(true)
	return nil
}

// addDoneBytes advances the byte counter without emitting an event.
func (r *copyRun) addDoneBytes(n int64) {
	r.ps.p.Done += n
	if r.ps.p.Total > 0 && r.ps.p.Done > r.ps.p.Total {
		r.ps.p.Done = r.ps.p.Total
	}
}

// accountSkip advances progress past a skipped path so the bar can still reach
// 100% and records it in the skipped list.
func (r *copyRun) accountSkip(path string, size int64, files int) {
	r.addDoneBytes(size)
	r.ps.fileCount += files
	r.ps.p.Files = r.ps.fileCount
	r.ps.p.File = path
	r.skipped = append(r.skipped, path)
	r.ps.emit(true)
}

func copyWithProgress(ctx context.Context, dst io.Writer, src io.Reader, displayPath string, ps *progressState) error {
	buf := make([]byte, 1<<20) // 1 MiB
	for {
		if err := ps.wait(ctx); err != nil {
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

// osRename indirects os.Rename so tests can force the rename fast path to
// fail, simulating a cross-volume move or a directory locked by another
// process.
var osRename = os.Rename

// moveFile tries a fast rename and falls back to copy+delete for a single
// real file. When the target exists and the user chose to overwrite, the
// replacement is staged: the source is first renamed or copied to a temporary
// sibling, and the existing target is removed only once the new content is
// safely in place, so a locked source cannot destroy the target.
func (r *copyRun) moveFile(ctx context.Context, sp *sourcePlan, dst string) error {
	entry := sp.entries[0]
	if st, err := os.Stat(dst); err == nil {
		if st.IsDir() {
			return r.failPlan(ctx, sp, fmt.Errorf("cannot overwrite directory %q with a file", dst))
		}
		d, rerr := r.resolveConflict(ctx, r.opts.Mode, dst, st, ConflictInfo{
			Path:          dst,
			SourceSize:    entry.size,
			SourceModTime: entry.modTime,
			DestSize:      st.Size(),
			DestModTime:   st.ModTime(),
		}, false)
		if rerr != nil {
			return rerr
		}
		if d.skip {
			r.accountSkip(sp.vpath, entry.size, 1)
			return nil
		}
		if d.overwrite {
			return r.replaceFile(ctx, sp, entry, dst)
		}
		dst = d.dst
	}
	if err := osRename(sp.vpath, dst); err == nil {
		r.addDoneBytes(entry.size)
		r.ps.fileDone(sp.vpath)
		return nil
	}
	// Cross-volume move: copy then remove the source. A skipped copy leaves the
	// source in place rather than deleting data that was never transferred.
	skipped, err := r.handleFile(ctx, "overwrite", sp.vpath, sp.vpath, dst, entry)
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

// stagingName returns a free temporary sibling path of dst used to stage a
// replacement, so the original is only removed once the new content is in
// place. The dot prefix keeps a leftover from an interrupted operation out of
// casual listings.
func stagingName(dst string) string {
	dir, base := filepath.Dir(dst), filepath.Base(dst)
	for i := 0; ; i++ {
		name := fmt.Sprintf(".%s.gcmv.tmp", base)
		if i > 0 {
			name = fmt.Sprintf(".%s.gcmv-%d.tmp", base, i)
		}
		candidate := filepath.Join(dir, name)
		if !exists(candidate) {
			return candidate
		}
	}
}

// replaceFile swaps the existing file at dst for the source, staging the new
// content under a temporary name so a failure never destroys the target
// without a replacement.
func (r *copyRun) replaceFile(ctx context.Context, sp *sourcePlan, entry planEntry, dst string) error {
	staging := stagingName(dst)
	if err := osRename(sp.vpath, staging); err == nil {
		// Same volume: two renames move the source into place.
		if err := os.Remove(dst); err != nil {
			_ = osRename(staging, sp.vpath) // undo: leave both sides as they were
			return r.failPlan(ctx, sp, err)
		}
		if err := osRename(staging, dst); err != nil {
			_ = osRename(staging, sp.vpath)
			return r.failPlan(ctx, sp, err)
		}
		r.addDoneBytes(entry.size)
		r.ps.fileDone(sp.vpath)
		return nil
	}
	// Cross-volume or locked source: copy to the staging name, then swap.
	skipped, err := r.handleFile(ctx, "overwrite", sp.vpath, sp.vpath, staging, entry)
	if err != nil {
		os.Remove(staging)
		return err
	}
	if skipped {
		os.Remove(staging)
		return nil
	}
	if err := os.Remove(dst); err != nil {
		os.Remove(staging)
		return r.failPlan(ctx, sp, err)
	}
	if err := osRename(staging, dst); err != nil {
		// The old target is already gone; keep the freshly copied content
		// instead of discarding it as well.
		return r.failPlan(ctx, sp, fmt.Errorf("cannot move replacement into place (new content kept at %s): %w", staging, err))
	}
	if err := os.Remove(sp.vpath); err != nil {
		return r.failPlan(ctx, sp, err)
	}
	return nil
}

// moveDir tries a fast directory rename and falls back to copy+delete. When
// the target exists and the user chose to overwrite, the replacement is
// staged in a temporary sibling directory and swapped into place only after
// the transfer succeeded, so a locked source cannot destroy the target.
func (r *copyRun) moveDir(ctx context.Context, sp *sourcePlan, dst string) error {
	if st, err := os.Stat(dst); err == nil {
		d, rerr := r.resolveConflict(ctx, r.opts.Mode, dst, st, ConflictInfo{
			Path:        dst,
			SourceSize:  sp.total,
			DestSize:    st.Size(),
			DestModTime: st.ModTime(),
		}, true)
		if rerr != nil {
			return rerr
		}
		if d.skip {
			r.accountSkip(sp.vpath, sp.total, sp.fileCount())
			return nil
		}
		if d.overwrite {
			return r.replaceDir(ctx, sp, dst)
		}
		dst = d.dst
	}
	if err := osRename(sp.vpath, dst); err == nil {
		r.markPlanDone(sp)
		return nil
	}
	// Cross-volume move: copy then remove the source. A partial copy stays in
	// the destination; the source is kept whole when anything was skipped.
	complete, err := r.copyDirTree(ctx, sp, dst)
	if err != nil {
		return err
	}
	if complete {
		if err := os.RemoveAll(sp.vpath); err != nil {
			return r.failPlan(ctx, sp, err)
		}
	}
	return nil
}

// markPlanDone advances progress over a whole source plan that was
// transferred in a single step (a directory rename).
func (r *copyRun) markPlanDone(sp *sourcePlan) {
	r.addDoneBytes(sp.total)
	for i := 0; i < sp.fileCount(); i++ {
		r.ps.fileDone(sp.vpath)
	}
}

// copyDirTree copies the source tree into dst (created when missing) and
// reports whether every entry transferred. Entries the user chose to skip
// stay in the source tree; a partial copy is left in dst for the caller to
// keep or clean up.
func (r *copyRun) copyDirTree(ctx context.Context, sp *sourcePlan, dst string) (bool, error) {
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return false, r.failPlan(ctx, sp, err)
	}
	type dirMeta struct {
		path    string
		srcReal string
		entry   planEntry
	}
	var dirMetas []dirMeta
	anySkipped := false
	for _, entry := range sp.entries {
		if err := r.ps.wait(ctx); err != nil {
			return false, err
		}
		target := filepath.Join(dst, filepath.FromSlash(entry.rel))
		if entry.isDir {
			if err := os.MkdirAll(target, 0o755); err != nil {
				if _, ferr := r.fail(ctx, sp.vpath+"/"+entry.rel, 0, 0, err); ferr != nil {
					return false, ferr
				}
				anySkipped = true
			}
			srcReal := ""
			if sp.isReal {
				srcReal = filepath.Join(sp.vpath, filepath.FromSlash(entry.rel))
			}
			dirMetas = append(dirMetas, dirMeta{path: target, srcReal: srcReal, entry: entry})
			continue
		}
		srcDisplay := sp.vpath + "/" + entry.rel
		srcReal := ""
		if sp.isReal {
			srcReal = filepath.Join(sp.vpath, filepath.FromSlash(entry.rel))
		}
		skipped, err := r.handleFile(ctx, "overwrite", srcDisplay, srcReal, target, entry)
		if err != nil {
			return false, err
		}
		if skipped {
			anySkipped = true
		}
	}
	for i := len(dirMetas) - 1; i >= 0; i-- {
		d := dirMetas[i]
		if d.srcReal != "" {
			_ = applyPermissions(d.srcReal, d.path, d.entry)
		}
		if !d.entry.modTime.IsZero() {
			_ = os.Chtimes(d.path, time.Now(), d.entry.modTime)
		}
	}
	return !anySkipped, nil
}

// replaceDir swaps the existing directory at dst for the source tree,
// staging the transfer in a temporary sibling so a failure or a user skip
// never leaves the target destroyed without a replacement.
func (r *copyRun) replaceDir(ctx context.Context, sp *sourcePlan, dst string) error {
	staging := stagingName(dst)
	if err := osRename(sp.vpath, staging); err == nil {
		// Same volume: move the source aside, drop the old target, swap in.
		if err := os.RemoveAll(dst); err != nil {
			_ = osRename(staging, sp.vpath) // undo: leave both trees as they were
			return r.failPlan(ctx, sp, err)
		}
		if err := osRename(staging, dst); err != nil {
			_ = osRename(staging, sp.vpath)
			return r.failPlan(ctx, sp, err)
		}
		r.markPlanDone(sp)
		return nil
	}
	// Cross-volume or locked source: copy to the staging directory, then swap.
	complete, err := r.copyDirTree(ctx, sp, staging)
	if err != nil {
		os.RemoveAll(staging)
		return err
	}
	if !complete {
		// Skipped entries stay in the source tree; drop the partial copy and
		// keep the existing target untouched.
		os.RemoveAll(staging)
		return nil
	}
	if err := os.RemoveAll(dst); err != nil {
		// Removal may be partial; keep the fully staged new tree rather than
		// discarding it too.
		return r.failPlan(ctx, sp, fmt.Errorf("cannot remove existing target (new content kept at %s): %w", staging, err))
	}
	if err := osRename(staging, dst); err != nil {
		// The old target is already gone; keep the staged new tree instead of
		// discarding it as well.
		return r.failPlan(ctx, sp, fmt.Errorf("cannot move replacement into place (new content kept at %s): %w", staging, err))
	}
	if err := os.RemoveAll(sp.vpath); err != nil {
		return r.failPlan(ctx, sp, err)
	}
	return nil
}

// conflictDecision is the resolved outcome for an existing target.
type conflictDecision struct {
	dst       string // destination to write to (differs from the original after a rename)
	overwrite bool   // remove the existing target before writing
	skip      bool   // leave the existing target and copy nothing
}

// resolveConflict decides what to do when the destination dst already exists.
// mode is the operation mode ("ask" | "overwrite" | "skip"); info describes
// both sides. In "ask" mode it consults the OnConflict handler, remembering a
// "*All" decision so the user is only prompted once. It returns Context.Canceled
// when the user aborts so the operation unwinds cleanly.
func (r *copyRun) resolveConflict(ctx context.Context, mode, dst string, st os.FileInfo, info ConflictInfo, isDir bool) (conflictDecision, error) {
	switch mode {
	case "skip":
		return conflictDecision{dst: dst, skip: true}, nil
	case "overwrite":
		return conflictDecision{dst: dst, overwrite: true}, nil
	case "newer":
		if isDir || sourceNewerOrLarger(info, st) {
			return conflictDecision{dst: dst, overwrite: true}, nil
		}
		return conflictDecision{dst: dst, skip: true}, nil
	}

	action := r.conflictAll
	newName := ""
	if !r.hasConflictAll {
		if r.opts.OnConflict == nil {
			return conflictDecision{}, &ConflictError{Path: dst}
		}
		choice := r.opts.OnConflict(ctx, info)
		action = choice.Action
		newName = choice.NewName
		switch action {
		case ConflictOverwriteAll:
			r.conflictAll, r.hasConflictAll, action = ConflictOverwrite, true, ConflictOverwrite
		case ConflictSkipAll:
			r.conflictAll, r.hasConflictAll, action = ConflictSkip, true, ConflictSkip
		case ConflictKeepNewerAll:
			r.conflictAll, r.hasConflictAll, action = ConflictKeepNewer, true, ConflictKeepNewer
		}
	}

	switch action {
	case ConflictSkip:
		return conflictDecision{dst: dst, skip: true}, nil
	case ConflictKeepNewer:
		// Directories are treated as replaceable when "keep newer" is picked
		// because comparing whole trees by size or mtime is not meaningful.
		if isDir || sourceNewerOrLarger(info, st) {
			return conflictDecision{dst: dst, overwrite: true}, nil
		}
		return conflictDecision{dst: dst, skip: true}, nil
	case ConflictRename:
		return conflictDecision{dst: r.uniquify(dst, newName)}, nil
	case ConflictOverwrite:
		return conflictDecision{dst: dst, overwrite: true}, nil
	default: // ConflictAbort
		return conflictDecision{}, context.Canceled
	}
}

// sourceNewerOrLarger reports whether the source is newer or larger than the
// existing destination, the condition behind the "only if newer/larger" option.
func sourceNewerOrLarger(info ConflictInfo, dst os.FileInfo) bool {
	if !info.SourceModTime.IsZero() && info.SourceModTime.After(dst.ModTime()) {
		return true
	}
	return info.SourceSize > dst.Size()
}

// uniqueName returns a path in the same directory as dst that does not exist.
// When preferred is a non-empty base name it is tried first; otherwise a
// "name (n).ext" suffix is appended until the path is free.
func uniqueName(dst, preferred string) string {
	dir := filepath.Dir(dst)
	name := filepath.Base(dst)
	if p := strings.TrimSpace(preferred); p != "" {
		name = filepath.Base(p)
		if candidate := filepath.Join(dir, name); !exists(candidate) {
			return candidate
		}
	}
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for i := 1; ; i++ {
		candidate := filepath.Join(dir, fmt.Sprintf("%s (%d)%s", stem, i, ext))
		if !exists(candidate) {
			return candidate
		}
	}
}

// exists reports whether path already exists on disk.
func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}
