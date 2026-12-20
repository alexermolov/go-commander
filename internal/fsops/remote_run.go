package fsops

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"strings"
	"time"

	"go-commander/internal/vfs"
)

// This file adds network locations (SFTP/FTP/WebDAV/SMB, see internal/remote)
// to the copy, move and delete pipelines. When any side of an operation is a
// remote path, Manager.Run and Manager.Delete branch here: reading goes
// through vfs.OpenFile (which serves local, in-archive and remote paths
// alike) and writing goes through vfs.Create/vfs.Mkdir, so every combination
// of local and remote sides works with one implementation.

// remoteItem is one file or directory step of a remote-aware operation.
type remoteItem struct {
	src     string // source path to read ("" for created directories)
	dst     string // destination path
	isDir   bool
	size    int64
	modTime time.Time
}

// remoteSourcePlan is one source and its transfer items.
type remoteSourcePlan struct {
	src   string
	dst   string // destination path of the source root
	isDir bool
	total int64 // sum of all file sizes (for conflict prompts)
	items []remoteItem
}

// runRemote performs a copy or move with at least one remote side. It reports
// the paths the user chose to skip and the first fatal error.
func (m *Manager) runRemote(opts CopyOptions) ([]string, error) {
	ctx, cancel := m.track(opts.OpID)
	defer m.untrack(opts.OpID, cancel)

	// Sources inside archives are read-only, so they can be copied out but
	// not moved.
	if opts.Op == "move" {
		for _, s := range opts.Sources {
			if vfs.IsVirtual(s) {
				return nil, ErrVirtual
			}
		}
	}

	// The destination must be an existing directory (local or remote).
	dstInfo, err := vfs.StatInfo(ctx, opts.DestDir)
	if err != nil || !dstInfo.IsDir() {
		return nil, fmt.Errorf("destination %q is not a directory", opts.DestDir)
	}

	// Plan all sources first so progress totals are accurate.
	plans := make([]remoteSourcePlan, 0, len(opts.Sources))
	var total int64
	var totalFiles int
	for _, src := range opts.Sources {
		sp, err := planRemote(ctx, src, opts.DestDir)
		if err != nil {
			return nil, err
		}
		for _, it := range sp.items {
			if it.isDir {
				continue
			}
			total += it.size
			totalFiles++
		}
		plans = append(plans, sp)
	}

	ps := m.newProgress(opts.OpID, opts.Op, total, totalFiles)
	ps.emit(true)
	r := &copyRun{opts: opts, ps: ps}
	r.uniquify = func(dst, preferred string) string {
		return r.uniqueRemoteName(ctx, dst, preferred)
	}

	for _, sp := range plans {
		if err := ps.wait(ctx); err != nil {
			ps.finish(err)
			return r.skipped, err
		}
		if err := r.runRemoteSource(ctx, sp); err != nil {
			ps.finish(err)
			return r.skipped, err
		}
	}
	ps.finish(nil)
	return r.skipped, nil
}

// runRemoteSource transfers one planned source (see runRemote). Moving
// removes the source at the end unless any of its files was skipped.
func (r *copyRun) runRemoteSource(ctx context.Context, sp remoteSourcePlan) error {
	// Staging root used when a move overwrites an existing directory: the tree
	// is transferred next to the target and swapped in only after every file
	// arrived, so a skipped or failed file never destroys the existing target.
	staging := ""
	// Renamed destination used when the user keeps both trees: the transfer
	// goes to the uniquified name instead of merging into the existing one.
	renameDst := ""
	// Root conflict: a copy merges into an existing directory (like the
	// local pipeline's MkdirAll); a move prompts on any existing target
	// (file or directory), matching moveDir.
	if sp.isDir {
		if st, err := vfs.StatInfo(ctx, sp.dst); err == nil && (st.IsDir() || r.opts.Op == "move") {
			if r.opts.Op == "move" {
				d, rerr := r.resolveConflict(ctx, r.opts.Mode, sp.dst, st, ConflictInfo{
					Path:        sp.dst,
					SourceSize:  sp.total,
					DestSize:    st.Size(),
					DestModTime: st.ModTime(),
				}, true)
				if rerr != nil {
					return rerr
				}
				if d.skip {
					r.skipRemotePlan(sp)
					return nil
				}
				if d.overwrite {
					staging = stagingRemoteName(ctx, sp.dst)
				} else if d.dst != sp.dst {
					renameDst = d.dst
				}
			}
		} else if err != nil && !vfs.IsRemote(sp.dst) {
			// Local destinations are created by MkdirAll below; a
			// stat error other than "missing" is worth surfacing,
			// but keep going for remote roots (network stat of the
			// freshly-listed parent is redundant).
			if !os.IsNotExist(err) {
				return err
			}
		}
	}

	items := sp.items
	if staging != "" || renameDst != "" {
		// Rebase every destination onto the staging root or the renamed
		// destination; the relative layout stays, only the root moves.
		target := staging
		if renameDst != "" {
			target = renameDst
		}
		items = make([]remoteItem, len(sp.items))
		for i, it := range sp.items {
			rel := strings.TrimLeft(strings.TrimPrefix(it.dst, sp.dst), `/\`)
			nd := target
			if rel != "" {
				nd = vfs.Join(target, rel)
			}
			rebased := it
			rebased.dst = nd
			items[i] = rebased
		}
	}
	cleanupStaging := staging != ""
	defer func() {
		if cleanupStaging {
			_ = vfs.RemoveAll(context.Background(), staging)
		}
	}()

	// Directories first (parents before children).
	anySkipped := false
	for _, it := range items {
		if !it.isDir {
			continue
		}
		if err := vfs.Mkdir(ctx, it.dst); err != nil && !remoteExists(ctx, it.dst) {
			skipped, ferr := r.fail(ctx, it.dst, 0, 0, err)
			if ferr != nil {
				return ferr
			}
			if skipped {
				anySkipped = true
			}
		}
	}

	// File-by-file transfer with conflict resolution.
	for _, it := range items {
		if err := r.ps.wait(ctx); err != nil {
			return err
		}
		if it.isDir {
			continue
		}
		skipped, err := r.transferRemote(ctx, it)
		if err != nil {
			return err
		}
		anySkipped = anySkipped || skipped
	}

	if staging != "" {
		if anySkipped {
			// Skipped entries stay in the source; the staged partial copy is
			// dropped by the deferred cleanup and the target stays as it was.
			return nil
		}
		if err := vfs.RemoveAll(ctx, sp.dst); err != nil {
			// Removal may be partial; keep the fully staged new tree rather
			// than discarding it too.
			cleanupStaging = false
			return fmt.Errorf("cannot remove existing target (new content kept at %s): %w", staging, err)
		}
		if err := vfs.Rename(ctx, staging, sp.dst); err != nil {
			// The old target is already gone; keep the staged new tree instead
			// of discarding it as well.
			cleanupStaging = false
			return fmt.Errorf("cannot move replacement into place (new content kept at %s): %w", staging, err)
		}
		cleanupStaging = false
	}

	// Moving removes the source once it is fully copied.
	if r.opts.Op == "move" && !anySkipped {
		if err := vfs.RemoveAll(ctx, sp.src); err != nil {
			return err
		}
	}
	return nil
}

// stagingRemoteName returns a free hidden sibling path of dst (local or remote)
// used to stage overwriting transfers before the swap.
func stagingRemoteName(ctx context.Context, dst string) string {
	dir, base := vfs.Parent(dst), vfs.Base(dst)
	for i := 0; ; i++ {
		name := fmt.Sprintf(".%s.gcmv.tmp", base)
		if i > 0 {
			name = fmt.Sprintf(".%s.gcmv-%d.tmp", base, i)
		}
		candidate := vfs.Join(dir, name)
		if !remoteExists(ctx, candidate) {
			return candidate
		}
	}
}

// skipRemotePlan advances progress past a whole skipped source and records
// it in the skipped list.
func (r *copyRun) skipRemotePlan(sp remoteSourcePlan) {
	doneBytes := r.ps.p.Done
	for _, it := range sp.items {
		if it.isDir {
			continue
		}
		if r.ps.p.Done+it.size <= r.ps.p.Total || r.ps.p.Total == 0 {
			r.ps.p.Done += it.size
		} else {
			r.ps.p.Done = r.ps.p.Total
		}
		r.ps.fileCount++
	}
	_ = doneBytes
	r.ps.p.Files = r.ps.fileCount
	r.ps.p.File = sp.src
	r.skipped = append(r.skipped, sp.src)
	r.ps.emit(true)
}

// remoteExists reports whether a virtual path exists (used to tolerate
// "already exists" answers from remote MkdirAll implementations).
func remoteExists(ctx context.Context, p string) bool {
	_, err := vfs.StatInfo(ctx, p)
	return err == nil
}

// planRemote enumerates one source into transfer items rooted at dstDir.
func planRemote(ctx context.Context, src, dstDir string) (remoteSourcePlan, error) {
	info, err := walkStat(ctx, src)
	if err != nil {
		return remoteSourcePlan{}, err
	}
	base := vfs.Base(src)
	rootDst := vfs.Join(dstDir, base)
	sp := remoteSourcePlan{src: src, dst: rootDst, isDir: info.IsDir()}
	if !info.IsDir() {
		size := itemSize(src, info)
		sp.items = []remoteItem{{
			src:     src,
			dst:     rootDst,
			size:    size,
			modTime: info.ModTime(),
		}}
		sp.total = size
		return sp, nil
	}
	prefix := strings.TrimRight(src, "/\\")
	err = walkRemote(ctx, src, func(p string, fi fs.FileInfo) error {
		if p == src {
			return nil
		}
		rel := strings.TrimLeft(strings.TrimPrefix(p, prefix), "/\\")
		size := itemSize(p, fi)
		sp.items = append(sp.items, remoteItem{
			src:     p,
			dst:     vfs.Join(rootDst, rel),
			isDir:   fi.IsDir(),
			size:    size,
			modTime: fi.ModTime(),
		})
		if !fi.IsDir() {
			sp.total += size
		}
		return nil
	})
	if err != nil {
		return remoteSourcePlan{}, err
	}
	// The source root itself becomes the destination directory.
	sp.items = append(sp.items, remoteItem{dst: rootDst, isDir: true})
	return sp, nil
}

// walkStat returns the FileInfo used while walking a tree: local paths are
// stated without following symbolic links (os.Lstat), like the local pipeline
// does, so a link to a directory is never descended into. Following links
// would recurse forever on link cycles and duplicate linked trees instead of
// transferring the link itself. Remote and in-archive paths go through vfs.
func walkStat(ctx context.Context, p string) (fs.FileInfo, error) {
	if !vfs.IsRemote(p) && !vfs.IsVirtual(p) {
		return os.Lstat(p)
	}
	return vfs.StatInfo(ctx, p)
}

// itemSize returns the byte count used for progress accounting. A symbolic
// link is transferred by content when it points at a regular file, so the
// target's size is reported; a link to a directory or a broken link reports 0
// and fails with a clear error at transfer time (a linked directory tree is
// never duplicated).
func itemSize(p string, fi fs.FileInfo) int64 {
	if fi.Mode()&fs.ModeSymlink == 0 || vfs.IsRemote(p) {
		return fi.Size()
	}
	if st, err := os.Stat(p); err == nil && st.Mode().IsRegular() {
		return st.Size()
	}
	return 0
}

// walkRemote walks a virtual path (local, in-archive or remote), calling fn
// for the root and every descendant, depth-first. Hidden entries are
// included so local trees transfer completely, matching os.WalkDir in the
// local pipeline.
func walkRemote(ctx context.Context, root string, fn func(p string, fi fs.FileInfo) error) error {
	info, err := walkStat(ctx, root)
	if err != nil {
		return err
	}
	if err := fn(root, info); err != nil {
		return err
	}
	if !info.IsDir() {
		return nil
	}
	entries, err := vfs.ListDir(ctx, root, true)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if err := walkRemote(ctx, vfs.Join(root, e.Name), fn); err != nil {
			return err
		}
	}
	return nil
}

// transferRemote copies one file, resolving conflicts, and reports whether
// the file was skipped (so a move keeps its source).
func (r *copyRun) transferRemote(ctx context.Context, it remoteItem) (bool, error) {
	dst := it.dst
	overwrite := false
	if st, err := vfs.StatInfo(ctx, dst); err == nil {
		if st.IsDir() {
			return r.fail(ctx, it.src, it.size, 1, fmt.Errorf("cannot overwrite directory %q with a file", dst))
		}
		d, rerr := r.resolveConflict(ctx, r.opts.Mode, dst, st, ConflictInfo{
			Path:          dst,
			SourceSize:    it.size,
			SourceModTime: it.modTime,
			DestSize:      st.Size(),
			DestModTime:   st.ModTime(),
		}, false)
		if rerr != nil {
			return false, rerr
		}
		if d.skip {
			r.accountSkip(it.src, it.size, 1)
			return true, nil
		}
		dst = d.dst
		overwrite = d.overwrite
	}

	// An overwrite is written to a temporary sibling first; the existing target
	// is removed only once the new content is complete, so a read failure or a
	// cancellation never destroys the target.
	writeDst := dst
	staging := ""
	if overwrite {
		staging = stagingRemoteName(ctx, dst)
		writeDst = staging
	}
	rc, _, err := vfs.OpenFile(ctx, it.src)
	if err != nil {
		return r.fail(ctx, it.src, it.size, 1, err)
	}
	defer rc.Close()
	wc, err := vfs.Create(ctx, writeDst, it.size)
	if err != nil {
		return r.fail(ctx, it.src, it.size, 1, err)
	}
	if err := copyWithProgress(ctx, wc, rc, it.src, r.ps); err != nil {
		wc.Close()
		// A half-written target is removed so a retry starts clean.
		_ = vfs.Remove(ctx, writeDst)
		return r.fail(ctx, it.src, it.size, 1, err)
	}
	if err := wc.Close(); err != nil {
		_ = vfs.Remove(ctx, writeDst)
		return r.fail(ctx, it.src, it.size, 1, err)
	}
	if staging != "" {
		// Writers truncate, but an explicit remove keeps the "overwrite"
		// semantics honest for every protocol.
		if err := vfs.Remove(ctx, dst); err != nil && !errors.Is(err, fs.ErrNotExist) && !os.IsNotExist(err) {
			_ = vfs.Remove(ctx, staging)
			return r.fail(ctx, it.src, it.size, 1, err)
		}
		if err := vfs.Rename(ctx, staging, dst); err != nil {
			_ = vfs.Remove(ctx, staging)
			return r.fail(ctx, it.src, it.size, 1, err)
		}
	}
	r.ps.fileDone(it.src)
	return false, nil
}

// uniqueRemoteName returns a path next to dst that does not exist yet,
// mirroring the local "name (n).ext" pattern. It works for local and remote
// destinations through the vfs layer.
func (r *copyRun) uniqueRemoteName(ctx context.Context, dst, preferred string) string {
	dir := vfs.Parent(dst)
	name := vfs.Base(dst)
	if p := strings.TrimSpace(preferred); p != "" {
		name = path.Base(p)
		if candidate := vfs.Join(dir, name); !remoteExists(ctx, candidate) {
			return candidate
		}
	}
	ext := path.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for i := 1; ; i++ {
		candidate := vfs.Join(dir, fmt.Sprintf("%s (%d)%s", stem, i, ext))
		if !remoteExists(ctx, candidate) {
			return candidate
		}
	}
}

// ------------------------------------------------------------- delete

// deleteRemote handles deletes that involve network locations. Recycling is
// not possible there, so remote paths are removed permanently while local
// paths in the same request keep their recycle behavior.
func (m *Manager) deleteRemote(req DeleteRequest) ([]string, error) {
	ctx, cancel := m.track(req.OpID)
	defer m.untrack(req.OpID, cancel)

	// Pre-scan for progress totals.
	type treeCount struct {
		files int
		bytes int64
	}
	counts := make([]treeCount, len(req.Paths))
	var total int64
	var totalFiles int
	for i, p := range req.Paths {
		files, bytes := countVirtualTree(ctx, p)
		counts[i] = treeCount{files: files, bytes: bytes}
		totalFiles += files
		total += bytes
	}

	ps := m.newProgress(req.OpID, "delete", total, totalFiles)
	ps.emit(true)

	decide := req.OnError
	if decide == nil {
		decide = func(context.Context, string, error) DeleteChoice { return DeleteAbort }
	}
	skipAll := false
	var skipped []string
	decideRecorded := func(c context.Context, p string, cerr error) DeleteChoice {
		if skipAll {
			if !vfs.IsRemote(p) {
				skipped = append(skipped, p)
			}
			return DeleteSkip
		}
		choice := decide(c, p, cerr)
		if choice == DeleteSkipAll {
			skipAll = true
		}
		if (choice == DeleteSkip || choice == DeleteSkipAll) && !vfs.IsRemote(p) {
			skipped = append(skipped, p)
		}
		return choice
	}

	var err error
	for i, p := range req.Paths {
		if werr := ps.wait(ctx); werr != nil {
			err = werr
			break
		}
		if vfs.IsRemote(p) {
			if serr := removeRemoteTree(ctx, p, ps, decideRecorded); serr != nil {
				if errors.Is(serr, errSkipTree) {
					skipped = append(skipped, p)
					continue
				}
				err = serr
				break
			}
			continue
		}
		// Local paths in a mixed request keep the recycle option.
		if req.Recycle {
			if rerr := recycle([]string{p}); rerr != nil {
				err = rerr
				break
			}
			ps.p.Done += counts[i].bytes
			ps.fileCount += counts[i].files
			ps.p.Files = ps.fileCount
			ps.emit(false)
			continue
		}
		if _, perr := removeTree(ctx, p, ps, decideRecorded); perr != nil {
			err = perr
			break
		}
	}
	ps.finish(err)
	return skipped, err
}

// errSkipTree signals that a remote subtree was left in place by decision.
var errSkipTree = errors.New("tree skipped")

// removeRemoteTree deletes a remote path recursively with progress.
func removeRemoteTree(ctx context.Context, p string, ps *progressState, decide func(context.Context, string, error) DeleteChoice) error {
	if err := ps.wait(ctx); err != nil {
		return err
	}
	info, err := vfs.StatInfo(ctx, p)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) || errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if decide(ctx, p, err) != DeleteAbort {
			skipVirtualTree(ctx, p, ps)
			return errSkipTree
		}
		return err
	}
	if info.IsDir() {
		entries, err := vfs.ListDir(ctx, p, true)
		if err != nil {
			if decide(ctx, p, err) != DeleteAbort {
				skipVirtualTree(ctx, p, ps)
				return errSkipTree
			}
			return err
		}
		anySkipped := false
		for _, e := range entries {
			serr := removeRemoteTree(ctx, vfs.Join(p, e.Name), ps, decide)
			if errors.Is(serr, errSkipTree) {
				anySkipped = true
				continue
			}
			if serr != nil {
				return serr
			}
		}
		if anySkipped {
			return errSkipTree
		}
		if err := vfs.Remove(ctx, p); err != nil {
			if decide(ctx, p, err) != DeleteAbort {
				return errSkipTree
			}
			return err
		}
		return nil
	}
	if err := vfs.Remove(ctx, p); err != nil {
		if decide(ctx, p, err) != DeleteAbort {
			skipVirtualTree(ctx, p, ps)
			return errSkipTree
		}
		return err
	}
	ps.p.Done += info.Size()
	ps.fileDone(p)
	return nil
}

// skipVirtualTree advances progress past a remote path that will not be
// deleted so the bar can still complete.
func skipVirtualTree(ctx context.Context, p string, ps *progressState) {
	files, bytes := countVirtualTree(ctx, p)
	ps.p.Done += bytes
	ps.fileCount += files
	ps.p.Files = ps.fileCount
	ps.p.File = p
	ps.emit(true)
}

// countVirtualTree counts files and bytes under a virtual path (local or
// remote) using the vfs layer. Like countTree, symlinks are counted as files
// with no bytes and are never followed, so the totals match what the delete
// walk actually removes.
func countVirtualTree(ctx context.Context, p string) (files int, bytes int64) {
	err := walkRemote(ctx, p, func(_ string, fi fs.FileInfo) error {
		if !fi.IsDir() {
			files++
			if fi.Mode().IsRegular() {
				bytes += fi.Size()
			}
		}
		return nil
	})
	if err != nil {
		return 0, 0
	}
	return files, bytes
}
