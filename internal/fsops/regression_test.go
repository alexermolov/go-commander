package fsops

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMoveProgressCountsBytesOnRename(t *testing.T) {
	root := t.TempDir()
	srcDir := filepath.Join(root, "src")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, filepath.Join(srcDir, "a.txt"), "hello")
	writeFile(t, filepath.Join(srcDir, "sub", "b.txt"), "world!!")
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		t.Fatal(err)
	}

	m, events := newManager(t)
	if _, err := m.Run(CopyOptions{OpID: "move-dir", Op: "move", Sources: []string{srcDir}, DestDir: dstDir, Mode: "ask"}); err != nil {
		t.Fatalf("move dir: %v", err)
	}
	if len(*events) == 0 {
		t.Fatal("no progress events emitted")
	}
	last := (*events)[len(*events)-1]
	if !last.Finished || last.Done != last.Total || last.Done == 0 {
		t.Fatalf("last event = %+v; want finished with Done==Total>0", last)
	}
}

func TestCopyDirProgressCountsOnlyFiles(t *testing.T) {
	root := t.TempDir()
	srcDir := filepath.Join(root, "src")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, filepath.Join(srcDir, "a.txt"), "hello")
	writeFile(t, filepath.Join(srcDir, "sub", "b.txt"), "world!!")
	writeFile(t, filepath.Join(srcDir, "sub", "deeper", "c.txt"), "x")
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		t.Fatal(err)
	}

	m, events := newManager(t)
	if _, err := m.Run(CopyOptions{OpID: "copy-dir", Op: "copy", Sources: []string{srcDir}, DestDir: dstDir, Mode: "ask"}); err != nil {
		t.Fatalf("copy dir: %v", err)
	}
	if len(*events) == 0 {
		t.Fatal("no progress events emitted")
	}
	last := (*events)[len(*events)-1]
	// Directories are not files: the totals must count only file entries,
	// otherwise Files never reaches TotalFs and the UI stalls below 100%.
	if !last.Finished || last.TotalFs != 3 || last.Files != last.TotalFs {
		t.Fatalf("last event = %+v; want finished with Files==TotalFs==3", last)
	}
	if last.Done != last.Total {
		t.Fatalf("last event = %+v; want Done==Total", last)
	}
}

func TestCopyConflictSkipAdvancesProgress(t *testing.T) {
	root := t.TempDir()
	srcDir := filepath.Join(root, "src")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, filepath.Join(srcDir, "a.txt"), "new")
	writeFile(t, filepath.Join(dstDir, "a.txt"), "old")

	m, events := newManager(t)
	skipped, err := m.Run(CopyOptions{OpID: "copy-skip", Op: "copy", Sources: []string{filepath.Join(srcDir, "a.txt")}, DestDir: dstDir, Mode: "skip"})
	if err != nil {
		t.Fatalf("copy skip: %v", err)
	}
	if len(skipped) != 1 {
		t.Fatalf("skipped = %v; want 1 entry", skipped)
	}
	if len(*events) == 0 {
		t.Fatal("no progress events emitted")
	}
	last := (*events)[len(*events)-1]
	if !last.Finished || last.Done != last.Total || last.Files != 1 {
		t.Fatalf("last event = %+v; want finished, Done==Total, Files==1", last)
	}
	data, err := os.ReadFile(filepath.Join(dstDir, "a.txt"))
	if err != nil || string(data) != "old" {
		t.Fatalf("target = %q, err = %v; want unchanged old content", data, err)
	}
}

func TestRenameBatchUnchangedPairDoesNotFreeTarget(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a")
	b := filepath.Join(root, "b")
	writeFile(t, a, "A")
	writeFile(t, b, "B")

	m, _ := newManager(t)
	err := m.RenameBatch([]RenamePair{{Old: a, New: b}, {Old: b, New: b}})
	if err == nil || !strings.Contains(err.Error(), "exists") {
		t.Fatalf("err = %v; want target already exists", err)
	}
	for path, want := range map[string]string{a: "A", b: "B"} {
		data, rerr := os.ReadFile(path)
		if rerr != nil || string(data) != want {
			t.Fatalf("%s = %q, err = %v; want %q", path, data, rerr, want)
		}
	}
}

func TestRenameBatchDuplicateSource(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a")
	b := filepath.Join(root, "b")
	c := filepath.Join(root, "c")
	writeFile(t, a, "A")

	m, _ := newManager(t)
	err := m.RenameBatch([]RenamePair{{Old: a, New: b}, {Old: a, New: c}})
	if err == nil || !strings.Contains(err.Error(), "duplicate source") {
		t.Fatalf("err = %v; want duplicate source", err)
	}
	data, rerr := os.ReadFile(a)
	if rerr != nil || string(data) != "A" {
		t.Fatalf("a = %q, err = %v; want unchanged", data, rerr)
	}
}

func TestRenameBatchRollbackCycle(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a")
	b := filepath.Join(root, "b")
	c := filepath.Join(root, "c")
	writeFile(t, a, "A")
	writeFile(t, b, "B")
	writeFile(t, c, "C")

	orig := osRename
	failed := false
	osRename = func(oldpath, newpath string) error {
		if !failed && newpath == a && strings.Contains(filepath.Base(oldpath), ".gcrename-") {
			failed = true
			return fmt.Errorf("injected failure")
		}
		return orig(oldpath, newpath)
	}
	t.Cleanup(func() { osRename = orig })

	m, _ := newManager(t)
	err := m.RenameBatch([]RenamePair{{Old: a, New: b}, {Old: b, New: c}, {Old: c, New: a}})
	if err == nil {
		t.Fatal("expected error from injected failure")
	}
	for path, want := range map[string]string{a: "A", b: "B", c: "C"} {
		data, rerr := os.ReadFile(path)
		if rerr != nil || string(data) != want {
			t.Fatalf("%s = %q, err = %v; want %q after rollback", path, data, rerr, want)
		}
	}
	entries, rerr := os.ReadDir(root)
	if rerr != nil {
		t.Fatal(rerr)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".gcrename-") {
			t.Fatalf("leftover temp file: %s", e.Name())
		}
	}
}

// walkRemote must not follow local symbolic links: the local pipeline stays on
// Lstat semantics (links are entries, never descended into), and following a
// link cycle would recurse forever.
func TestWalkRemoteDoesNotFollowLocalSymlinks(t *testing.T) {
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "proj", "a.txt"), "A")
	if err := os.Symlink(filepath.Join(root, "proj"), filepath.Join(root, "proj", "loop")); err != nil {
		if strings.Contains(err.Error(), "privilege") {
			t.Skip("symlinks require privileges: ", err)
		}
		t.Fatal(err)
	}

	var visited []string
	err := walkRemote(context.Background(), root, func(p string, fi fs.FileInfo) error {
		visited = append(visited, p)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// root, proj, proj/a.txt, proj/loop — the link is a leaf, never a directory.
	if len(visited) != 4 {
		t.Fatalf("visited %d paths (%v); want 4 (link treated as a leaf)", len(visited), visited)
	}
	for _, p := range visited {
		if strings.Contains(filepath.ToSlash(p), "loop/") {
			t.Fatalf("descended into the symlink: %s", p)
		}
	}
}

// countVirtualTree (remote delete pre-scan) must agree with countTree for
// local paths: symlinks count as one file with no bytes and are not followed.
func TestCountVirtualTreeMatchesCountTreeOnSymlinks(t *testing.T) {
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "dir", "a.txt"), "aaaa")
	if err := os.Symlink(filepath.Join(root, "dir"), filepath.Join(root, "dir", "link")); err != nil {
		if strings.Contains(err.Error(), "privilege") {
			t.Skip("symlinks require privileges: ", err)
		}
		t.Fatal(err)
	}

	f1, b1 := countTree(filepath.Join(root, "dir"))
	f2, b2 := countVirtualTree(context.Background(), filepath.Join(root, "dir"))
	if f1 != f2 || b1 != b2 {
		t.Fatalf("countTree=(%d,%d), countVirtualTree=(%d,%d); want equal", f1, b1, f2, b2)
	}
}

// A failed swap must not discard the staged replacement after the old target
// was already removed: the copied content has to survive somewhere.
func TestMoveFileOverwriteKeepsStagingWhenSwapFails(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, src, "new content")
	writeFile(t, filepath.Join(dstDir, "a.txt"), "old content")

	orig := osRename
	osRename = func(oldpath, newpath string) error { return os.ErrPermission }
	t.Cleanup(func() { osRename = orig })

	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{Op: "move", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"})
	if err == nil {
		t.Fatal("expected an error when the swap rename fails")
	}
	staging := filepath.Join(dstDir, ".a.txt.gcmv.tmp")
	data, rerr := os.ReadFile(staging)
	if rerr != nil || string(data) != "new content" {
		t.Fatalf("staged content = %q (err %v); want it kept after the failed swap", data, rerr)
	}
	if data, rerr := os.ReadFile(src); rerr != nil || string(data) != "new content" {
		t.Fatalf("source changed: %q (err %v)", data, rerr)
	}
}

// The same hold for a whole directory replacement: a partial RemoveAll of the
// old target must not throw away the fully staged new tree.
func TestMoveDirOverwriteKeepsStagingWhenSwapFails(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "proj")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, filepath.Join(src, "new.txt"), "new")
	writeFile(t, filepath.Join(dstDir, "proj", "old.txt"), "old")

	orig := osRename
	osRename = func(oldpath, newpath string) error { return os.ErrPermission }
	t.Cleanup(func() { osRename = orig })

	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{Op: "move", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"})
	if err == nil {
		t.Fatal("expected an error when the swap rename fails")
	}
	staging := filepath.Join(dstDir, ".proj.gcmv.tmp", "new.txt")
	data, rerr := os.ReadFile(staging)
	if rerr != nil || string(data) != "new" {
		t.Fatalf("staged tree content = %q (err %v); want it kept after the failed swap", data, rerr)
	}
}

// Copying a symbolic link must not modify the timestamps of the file it points
// to (os.Chtimes follows the link).
func TestCopySymlinkDoesNotTouchTargetTimes(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "target.txt")
	writeFile(t, target, "hello")
	old := time.Date(2000, 1, 2, 3, 4, 5, 0, time.UTC)
	if err := os.Chtimes(target, old, old); err != nil {
		t.Fatal(err)
	}
	src := filepath.Join(root, "link")
	if err := os.Symlink(target, src); err != nil {
		if strings.Contains(err.Error(), "privilege") {
			t.Skip("symlinks require privileges: ", err)
		}
		t.Fatal(err)
	}
	dstDir := filepath.Join(root, "dst")
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		t.Fatal(err)
	}

	m, _ := newManager(t)
	if _, err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"}); err != nil {
		t.Fatalf("copy symlink: %v", err)
	}
	st, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	if !st.ModTime().Equal(old) {
		t.Fatalf("target mtime = %v; want unchanged %v", st.ModTime(), old)
	}
}
