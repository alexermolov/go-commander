package fsops

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"

	"go-commander/internal/vfs"
)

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
	// Deletes involving network locations go through the remote pipeline; local
	// paths in the same request keep their recycle behavior there.
	for _, p := range req.Paths {
		if vfs.IsRemote(p) {
			return m.deleteRemote(req)
		}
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
			if werr := ps.wait(ctx); werr != nil {
				err = werr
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
			if werr := ps.wait(ctx); werr != nil {
				err = werr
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
	if err := ps.wait(ctx); err != nil {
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
