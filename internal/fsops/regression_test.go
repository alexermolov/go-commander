package fsops

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
