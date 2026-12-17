package fsops

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"go-commander/internal/vfs"
)

// ExtractRequest unpacks archives (or paths inside them) into a real
// destination directory. It reuses the copy pipeline, so conflict handling,
// progress reporting and cancellation behave exactly like a copy.
type ExtractRequest struct {
	OpID    string
	Sources []string // archive files, archive roots or paths inside archives
	DestDir string
	Mode    string // "ask" | "overwrite" | "skip"
	Folder  bool   // wrap each archive's contents in a folder named after it
	// OnConflict resolves per-file conflicts in "ask" mode; see CopyOptions.
	OnConflict func(ctx context.Context, info ConflictInfo) ConflictChoice
}

// Extract runs an extraction. With Folder set, each archive's contents are
// placed into a subfolder named after the archive ("extract all"); otherwise
// they are merged directly into DestDir ("extract here").
func (m *Manager) Extract(req ExtractRequest) error {
	if req.DestDir == "" {
		return errors.New("destination is empty")
	}
	if len(req.Sources) == 0 {
		return errors.New("no sources")
	}
	if st, err := os.Stat(req.DestDir); err != nil || !st.IsDir() {
		return fmt.Errorf("destination %q is not a directory", req.DestDir)
	}
	// Extraction unpacks into a real directory; a network destination would
	// need the remote copy pipeline. Copy the archive to the network location
	// after extracting locally instead.
	if vfs.IsRemote(req.DestDir) {
		return errors.New("extracting to network locations is not supported; extract locally and copy the result")
	}
	for _, src := range req.Sources {
		if vfs.IsRemote(src) {
			return errors.New("extracting archives stored on network locations is not supported; copy the archive to a local folder first")
		}
		if !vfs.IsVirtual(src) && !vfs.IsEnterableName(src) {
			return fmt.Errorf("%s: not an archive", src)
		}
	}

	ctx, cancel := m.track(req.OpID)
	defer m.untrack(req.OpID, cancel)

	plans := make([]*sourcePlan, 0, len(req.Sources))
	var total int64
	var totalFiles int
	for _, src := range req.Sources {
		sp, err := buildPlan(ctx, extractionRoot(src))
		if err != nil {
			return err
		}
		if sp.isDir {
			_, inner := vfs.Split(src)
			atArchiveRoot := inner == "" || inner == "."
			switch {
			case !req.Folder:
				sp.base = "" // merge contents into the destination
			case atArchiveRoot:
				sp.base = archiveStem(sp.base)
			}
		}
		plans = append(plans, sp)
		total += sp.total
		totalFiles += len(sp.entries)
	}

	ps := m.newProgress(req.OpID, "extract", total, totalFiles)
	ps.emit(true)

	r := &copyRun{opts: CopyOptions{
		OpID:       req.OpID,
		Op:         "copy",
		DestDir:    req.DestDir,
		Mode:       req.Mode,
		OnConflict: req.OnConflict,
	}, ps: ps}
	r.uniquify = uniqueName
	err := r.runPlans(ctx, plans)
	ps.finish(err)
	return err
}

// extractionRoot turns a selected path into a source buildPlan can walk. A real
// archive file becomes its archive root by appending a separator; a path that
// already traverses into an archive is used as is (with a trailing separator,
// which Split ignores).
func extractionRoot(vpath string) string {
	return strings.TrimRight(vpath, `/\`) + string(filepath.Separator)
}

// compoundArchiveExts are multi-part archive suffixes whose stem strips the
// whole suffix (e.g. "backup.tar.gz" -> "backup").
var compoundArchiveExts = []string{
	".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst",
	".tar.lz4", ".tar.lz", ".tar.sz", ".tar.s2",
}

// archiveStem returns a folder name for an archive: "pack.zip" -> "pack",
// "backup.tar.gz" -> "backup".
func archiveStem(name string) string {
	lower := strings.ToLower(name)
	for _, ext := range compoundArchiveExts {
		if strings.HasSuffix(lower, ext) && len(name) > len(ext) {
			return name[:len(name)-len(ext)]
		}
	}
	if ext := filepath.Ext(name); ext != "" && len(name) > len(ext) {
		return name[:len(name)-len(ext)]
	}
	return name
}
