package fsops

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mholt/archives"
)

func newManager(t *testing.T) (*Manager, *[]Progress) {
	t.Helper()
	var events []Progress
	m := NewManager(func(p Progress) { events = append(events, p) })
	return m, &events
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestCopyFile(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, src, "content")
	os.MkdirAll(dstDir, 0o755)

	m, events := newManager(t)
	err := m.Run(CopyOptions{OpID: "op1", Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dstDir, "a.txt"))
	if err != nil || string(data) != "content" {
		t.Fatalf("copied = %q, err = %v", data, err)
	}
	if len(*events) == 0 || !(*events)[len(*events)-1].Finished {
		t.Errorf("expected finished progress event, got %d events", len(*events))
	}
}

func TestCopyTree(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "proj")
	writeFile(t, filepath.Join(src, "a.txt"), "A")
	writeFile(t, filepath.Join(src, "sub", "b.txt"), "B")
	dstDir := filepath.Join(root, "dst")
	os.MkdirAll(dstDir, 0o755)

	m, _ := newManager(t)
	if err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir}); err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"proj/a.txt", "proj/sub/b.txt"} {
		if _, err := os.Stat(filepath.Join(dstDir, filepath.FromSlash(rel))); err != nil {
			t.Errorf("missing %s: %v", rel, err)
		}
	}
}

func TestCopyConflictAsk(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, src, "new")
	writeFile(t, filepath.Join(dstDir, "a.txt"), "old")

	m, _ := newManager(t)
	err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "ask"})
	var conflict *ConflictError
	if err == nil || !asConflict(err, &conflict) {
		t.Fatalf("expected ConflictError, got %v", err)
	}
	data, _ := os.ReadFile(filepath.Join(dstDir, "a.txt"))
	if string(data) != "old" {
		t.Errorf("target modified: %q", data)
	}
}

func asConflict(err error, target **ConflictError) bool {
	c, ok := err.(*ConflictError)
	if ok {
		*target = c
	}
	return ok
}

func TestCopyConflictOverwriteAndSkip(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, src, "new")
	writeFile(t, filepath.Join(dstDir, "a.txt"), "old")

	m, _ := newManager(t)
	if err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "skip"}); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(filepath.Join(dstDir, "a.txt"))
	if string(data) != "old" {
		t.Errorf("skip mode modified target: %q", data)
	}

	if err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"}); err != nil {
		t.Fatal(err)
	}
	data, _ = os.ReadFile(filepath.Join(dstDir, "a.txt"))
	if string(data) != "new" {
		t.Errorf("overwrite mode did not replace: %q", data)
	}
}

func TestMoveFile(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, src, "x")
	os.MkdirAll(dstDir, 0o755)

	m, _ := newManager(t)
	if err := m.Run(CopyOptions{Op: "move", Sources: []string{src}, DestDir: dstDir}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Error("source still exists")
	}
	if data, _ := os.ReadFile(filepath.Join(dstDir, "a.txt")); string(data) != "x" {
		t.Error("target content wrong")
	}
}

func TestMoveRefusesVirtual(t *testing.T) {
	m, _ := newManager(t)
	err := m.Run(CopyOptions{Op: "move", Sources: []string{`C:\x\a.zip\inner.txt`}, DestDir: t.TempDir()})
	if err != ErrVirtual {
		t.Fatalf("err = %v, want ErrVirtual", err)
	}
}

func TestCopyFromArchive(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "src")
	writeFile(t, filepath.Join(src, "a.txt"), "A")
	writeFile(t, filepath.Join(src, "docs", "b.txt"), "B")
	pack := filepath.Join(root, "pack.zip")
	f, err := os.Create(pack)
	if err != nil {
		t.Fatal(err)
	}
	files, err := archives.FilesFromDisk(context.Background(), nil, map[string]string{
		src + string(filepath.Separator): "",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := (archives.Zip{}).Archive(context.Background(), f, files); err != nil {
		t.Fatal(err)
	}
	f.Close()

	dstDir := filepath.Join(root, "out")
	os.MkdirAll(dstDir, 0o755)
	m, _ := newManager(t)

	// Extract a single file from the archive.
	if err := m.Run(CopyOptions{Op: "copy", Sources: []string{pack + `\docs\b.txt`}, DestDir: dstDir}); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(dstDir, "b.txt")); err != nil || string(data) != "B" {
		t.Fatalf("extracted single = %q, err = %v", data, err)
	}

	// Extract a directory subtree from the archive.
	if err := m.Run(CopyOptions{Op: "copy", Sources: []string{pack + `\docs`}, DestDir: dstDir, Mode: "overwrite"}); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(dstDir, "docs", "b.txt")); err != nil || string(data) != "B" {
		t.Fatalf("extracted dir = %q, err = %v", data, err)
	}
}

func TestDeleteAndMkdir(t *testing.T) {
	root := t.TempDir()
	m, _ := newManager(t)
	dir := filepath.Join(root, "newdir")
	if err := m.Mkdir(filepath.Join(dir, "nested")); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(dir, "nested", "f.txt"), "x")

	if err := m.Delete(DeleteRequest{Paths: []string{dir}}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Error("dir still exists")
	}
}

func TestRename(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a.txt")
	writeFile(t, a, "x")
	m, _ := newManager(t)
	if err := m.Rename(a, filepath.Join(root, "b.txt")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "b.txt")); err != nil {
		t.Error("rename target missing")
	}
	if err := m.Rename(filepath.Join(root, "b.txt"), a); err != nil {
		t.Fatal(err)
	}
	// Renaming onto an existing target must fail.
	if err := m.Rename(a, a); err == nil || !strings.Contains(err.Error(), "exists") {
		t.Errorf("expected exists error, got %v", err)
	}
}

func TestRenameBatchSwap(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a.txt")
	b := filepath.Join(root, "b.txt")
	writeFile(t, a, "A")
	writeFile(t, b, "B")

	m, _ := newManager(t)
	if err := m.RenameBatch([]RenamePair{{Old: a, New: b}, {Old: b, New: a}}); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(a); string(data) != "B" {
		t.Errorf("a = %q, want B", data)
	}
	if data, _ := os.ReadFile(b); string(data) != "A" {
		t.Errorf("b = %q, want A", data)
	}
}

func TestRenameBatchTargetConflict(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a.txt")
	existing := filepath.Join(root, "taken.txt")
	writeFile(t, a, "A")
	writeFile(t, existing, "X")

	m, _ := newManager(t)
	err := m.RenameBatch([]RenamePair{{Old: a, New: existing}})
	if err == nil || !strings.Contains(err.Error(), "exists") {
		t.Fatalf("expected exists error, got %v", err)
	}
	// Nothing should have been renamed.
	if data, _ := os.ReadFile(a); string(data) != "A" {
		t.Error("source changed on failed batch")
	}
}

func TestRenameBatchSequence(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a.txt")
	b := filepath.Join(root, "b.txt")
	writeFile(t, a, "A")
	writeFile(t, b, "B")

	m, _ := newManager(t)
	// a -> b and b -> c where c does not exist: order matters to a naive impl.
	c := filepath.Join(root, "c.txt")
	if err := m.RenameBatch([]RenamePair{{Old: a, New: b}, {Old: b, New: c}}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(a); !os.IsNotExist(err) {
		t.Error("a still exists")
	}
	if data, _ := os.ReadFile(b); string(data) != "A" {
		t.Errorf("b = %q, want A", data)
	}
	if data, _ := os.ReadFile(c); string(data) != "B" {
		t.Errorf("c = %q, want B", data)
	}
}

func TestDrives(t *testing.T) {
	drives := Drives()
	if len(drives) == 0 {
		t.Fatal("no drives")
	}
	for _, d := range drives {
		if d.Path == "" {
			t.Errorf("empty drive path: %+v", d)
		}
	}
}
