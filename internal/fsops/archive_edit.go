package fsops

import (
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

// ArchiveEditRequest describes modifications to an existing archive. The
// archive is rewritten in full: surviving entries are copied, then deletes,
// renames, new directories and adds are applied. Only formats with a writer
// (zip and the tar family) can be edited; 7z and rar are read-only.
type ArchiveEditRequest struct {
	OpID    string
	Archive string       // real path of the archive to edit
	Deletes []string     // inner paths to remove (a directory removes everything under it)
	Renames []RenamePair // inner renames (files, directories or whole subtrees)
	NewDirs []string     // inner directories to create
	Adds    []ArchiveAdd // real files/directories to add or replace
	Mode    string       // conflict mode for adds: "ask" | "overwrite" | "skip"
}

// ArchiveAdd adds a real file or directory into the archive under DestDir
// (an inner path; "" or "." is the archive root), keeping the source's base
// name. An add whose target already exists replaces it ("overwrite"), is
// skipped ("skip") or triggers a conflict ("ask").
type ArchiveAdd struct {
	Source  string
	DestDir string
}

// editEntry is one entry of the archive being rebuilt.
type editEntry struct {
	name    string // slash-separated inner path
	dir     bool
	size    int64
	modTime time.Time
	open    func() (io.ReadCloser, error) // nil for directories
}

// ArchiveEdit rewrites the archive with the requested changes applied. The
// new archive is written to a temp file next to the original and renamed
// over it on success, so a failure leaves the original intact. Entry names
// are re-written as UTF-8 (archives with legacy-encoded names, such as CP866
// zip entry names, are normalized by an edit).
func (m *Manager) ArchiveEdit(req ArchiveEditRequest) error {
	archive := req.Archive
	if strings.TrimSpace(archive) == "" {
		return errors.New("archive path is empty")
	}
	if vfs.IsRemote(archive) {
		return errors.New("editing archives on network locations is not supported; copy the archive to a local folder first")
	}
	if vfs.IsVirtual(archive) {
		return errors.New("editing nested archives is not supported; extract the inner archive first")
	}
	if len(req.Deletes) == 0 && len(req.Renames) == 0 && len(req.NewDirs) == 0 && len(req.Adds) == 0 {
		return nil // nothing to do
	}
	st, err := os.Stat(archive)
	if err != nil {
		return err
	}
	if st.IsDir() {
		return fmt.Errorf("%q is a directory", archive)
	}

	ctx, cancel := m.track(req.OpID)
	defer m.untrack(req.OpID, cancel)

	format, _, err := archives.Identify(ctx, filepath.Base(archive), nil)
	if err != nil {
		return fmt.Errorf("unsupported archive format: %w", err)
	}
	archiver, ok := format.(archives.Archiver)
	if !ok {
		switch format.(type) {
		case archives.SevenZip:
			return errors.New("7z archives are read-only (no writer available); extract the files and repack them as zip")
		case archives.Rar:
			return errors.New("rar archives are read-only (no writer available); extract the files and repack them as zip")
		}
		return errors.New("this archive format cannot be edited here; only zip and tar archives can be edited")
	}

	fsys, err := vfs.FileSystemFor(ctx, archive)
	if err != nil {
		return fmt.Errorf("%s: %w", archive, err)
	}

	// Rebuild state: finals holds the entries of the new archive, idxOf maps
	// entry names to their index and removed marks indexes dropped by an
	// overwriting add.
	var finals []editEntry
	idxOf := make(map[string]int)
	removed := make(map[int]bool)
	put := func(e editEntry) {
		idxOf[e.name] = len(finals)
		finals = append(finals, e)
	}
	drop := func(name string) bool {
		if i, ok := idxOf[name]; ok {
			removed[i] = true
			delete(idxOf, name)
			return true
		}
		return false
	}

	// Walk the existing entries.
	type walkEntry struct {
		name    string
		dir     bool
		size    int64
		modTime time.Time
		open    func() (io.ReadCloser, error)
	}
	var existing []walkEntry
	exists := make(map[string]bool)
	err = fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if p == "." {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		name := strings.TrimSuffix(p, "/")
		we := walkEntry{name: name, dir: info.IsDir(), size: info.Size(), modTime: info.ModTime()}
		if !info.IsDir() {
			entryPath := p
			we.open = func() (io.ReadCloser, error) { return fsys.Open(entryPath) }
		}
		existing = append(existing, we)
		exists[name] = true
		return nil
	})
	if err != nil {
		return err
	}

	deletes := make(map[string]bool, len(req.Deletes))
	for _, d := range req.Deletes {
		if d = cleanInner(d); d != "" {
			deletes[d] = true
		}
	}
	renames := make(map[string]string, len(req.Renames))
	for _, r := range req.Renames {
		old, next := cleanInner(r.Old), cleanInner(r.New)
		if old == "" || next == "" || old == next {
			continue
		}
		renames[old] = next
	}

	deleted := func(name string) bool {
		if deletes[name] {
			return true
		}
		for d := range deletes {
			if strings.HasPrefix(name, d+"/") {
				return true
			}
		}
		return false
	}
	renamed := func(name string) (string, bool) {
		if next, ok := renames[name]; ok {
			return next, true
		}
		for old, next := range renames {
			if strings.HasPrefix(name, old+"/") {
				return next + name[len(old):], true
			}
		}
		return name, false
	}

	// Survivors: existing entries minus deletes, with renames applied.
	renamedSeen := make(map[string]bool, len(renames))
	for _, e := range existing {
		if deleted(e.name) {
			continue
		}
		name := e.name
		if next, ok := renamed(name); ok {
			renamedSeen[e.name] = true
			if deleted(next) {
				continue // renamed onto a deleted path: drop it
			}
			name = next
		}
		if _, dup := idxOf[name]; dup {
			return fmt.Errorf("duplicate entry %q after rename", name)
		}
		put(editEntry{name: name, dir: e.dir, size: e.size, modTime: e.modTime, open: e.open})
	}
	for old := range renames {
		if !renamedSeen[old] && !exists[old] {
			return fmt.Errorf("rename: entry %q not found in archive", old)
		}
	}

	// ensureDir adds a directory entry and its missing parents.
	ensureDir := func(dir string) {
		for dir != "" && dir != "." {
			if _, ok := idxOf[dir]; ok {
				return
			}
			put(editEntry{name: dir, dir: true, modTime: time.Now()})
			dir = path.Dir(dir)
		}
	}

	// New directories.
	for _, d := range req.NewDirs {
		d = cleanInner(d)
		if d == "" {
			continue
		}
		if i, ok := idxOf[d]; ok && !finals[i].dir {
			return fmt.Errorf("%q already exists and is not a directory", d)
		}
		ensureDir(d)
	}

	// addFile applies the conflict mode for one added file and records it.
	addFile := func(name string, e planEntry) error {
		if _, taken := idxOf[name]; taken {
			switch req.Mode {
			case "skip":
				return nil
			case "overwrite":
				drop(name)
			default:
				return &ConflictError{Path: archive + `\` + name}
			}
		}
		put(editEntry{name: name, size: e.size, modTime: e.modTime, open: e.open})
		return nil
	}

	// Adds: real sources planned with buildPlan and merged under DestDir.
	for _, add := range req.Adds {
		sp, err := buildPlan(ctx, add.Source)
		if err != nil {
			return err
		}
		destDir := cleanInner(add.DestDir)
		if sp.isDir {
			dirName := joinInner(destDir, sp.base)
			if i, ok := idxOf[dirName]; ok && !finals[i].dir {
				return fmt.Errorf("%q already exists and is not a directory", dirName)
			}
			ensureDir(dirName)
			for _, e := range sp.entries {
				if e.rel == "" {
					continue
				}
				name := joinInner(dirName, e.rel)
				if e.isDir {
					ensureDir(name)
					continue
				}
				if err := addFile(name, e); err != nil {
					return err
				}
			}
			continue
		}
		if len(sp.entries) == 0 {
			continue
		}
		if err := addFile(joinInner(destDir, sp.base), sp.entries[0]); err != nil {
			return err
		}
	}

	// Assemble the final entry list, accounting progress along the way.
	var total int64
	var totalFiles int
	for i, e := range finals {
		if removed[i] {
			continue // overwritten by an add
		}
		if !e.dir {
			total += e.size
			totalFiles++
		}
	}
	ps := m.newProgress(req.OpID, "archiveEdit", total, totalFiles)
	ps.emit(true)
	files := make([]archives.FileInfo, 0, len(finals))
	for i, e := range finals {
		if removed[i] {
			continue // overwritten by an add
		}
		files = append(files, archiveFileInfo(ctx, e.name, planEntry{
			isDir:   e.dir,
			size:    e.size,
			modTime: e.modTime,
			open:    e.open,
		}, ps))
	}

	tmp, err := os.CreateTemp(filepath.Dir(archive), ".gc-archedit-*")
	if err != nil {
		ps.finish(err)
		return err
	}
	tmpName := tmp.Name()
	err = archiver.Archive(ctx, tmp, files)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(tmpName, st.Mode().Perm())
	}
	if err == nil {
		err = os.Rename(tmpName, archive)
	}
	if err != nil {
		os.Remove(tmpName)
		ps.finish(err)
		return err
	}
	ps.finish(nil)
	return nil
}

// cleanInner normalizes an inner archive path: slash-separated, cleaned,
// without a trailing slash; "" and "." become "" (the archive root).
func cleanInner(p string) string {
	p = strings.Trim(p, "/\\")
	if p == "" || p == "." {
		return ""
	}
	return path.Clean(filepath.ToSlash(p))
}

// joinInner joins an inner directory ("" = root) and a name.
func joinInner(dir, name string) string {
	if dir == "" {
		return name
	}
	return dir + "/" + name
}
