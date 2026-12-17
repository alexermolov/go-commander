package services

import (
	"archive/zip"
	"io"
	"os"
	"path/filepath"
	"testing"
)

// makeZip creates a zip archive at path containing the given files.
func makeZip(t *testing.T, path string, files map[string]string) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestSaveCopyRealFile(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src.txt")
	if err := os.WriteFile(src, []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, "copy.txt")

	v := &Viewer{}
	if msg := v.SaveCopy(src, dest); msg != "" {
		t.Fatalf("SaveCopy: %s", msg)
	}
	got, err := os.ReadFile(dest)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "hello" {
		t.Fatalf("content = %q, want %q", got, "hello")
	}
}

func TestSaveCopyFromArchive(t *testing.T) {
	dir := t.TempDir()
	archive := filepath.Join(dir, "pack.zip")
	makeZip(t, archive, map[string]string{"inner.txt": "archived"})

	// Virtual path into the archive: <archive>\inner.txt
	src := archive + string(filepath.Separator) + "inner.txt"
	dest := filepath.Join(dir, "out", "inner.txt")

	v := &Viewer{}
	if msg := v.SaveCopy(src, dest); msg != "" {
		t.Fatalf("SaveCopy: %s", msg)
	}
	got, err := os.ReadFile(dest)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "archived" {
		t.Fatalf("content = %q, want %q", got, "archived")
	}
}

func TestSaveCopyRejectsVirtualDest(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src.txt")
	if err := os.WriteFile(src, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, "pack.zip") + string(filepath.Separator) + "inner.txt"

	v := &Viewer{}
	if msg := v.SaveCopy(src, dest); msg == "" {
		t.Fatal("expected an error when the destination is inside an archive")
	}
}

// TestWriteVirtualZip saves edited content into a file inside a zip: an
// existing entry is replaced and a missing one is created.
func TestWriteVirtualZip(t *testing.T) {
	dir := t.TempDir()
	archive := filepath.Join(dir, "pack.zip")
	makeZip(t, archive, map[string]string{
		"docs/guide.txt": "Guide v1",
		"keep.txt":       "keep",
	})

	v := NewViewer()
	if msg := v.Write(archive+`\docs\guide.txt`, "Guide v2"); msg != "" {
		t.Fatalf("Write: %s", msg)
	}
	if msg := v.Write(archive+`\docs\new.txt`, "created"); msg != "" {
		t.Fatalf("Write new: %s", msg)
	}

	zr, err := zip.OpenReader(archive)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	got := make(map[string]string)
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, _ := io.ReadAll(rc)
		rc.Close()
		got[f.Name] = string(data)
	}
	if got["docs/guide.txt"] != "Guide v2" {
		t.Errorf("docs/guide.txt = %q, want Guide v2", got["docs/guide.txt"])
	}
	if got["docs/new.txt"] != "created" {
		t.Errorf("docs/new.txt = %q, want created", got["docs/new.txt"])
	}
	if got["keep.txt"] != "keep" {
		t.Errorf("keep.txt = %q, want keep", got["keep.txt"])
	}
}

// TestWriteVirtualReadOnly checks that saving into a nested or read-only
// archive reports a descriptive error.
func TestWriteVirtualReadOnly(t *testing.T) {
	dir := t.TempDir()
	archive := filepath.Join(dir, "pack.zip")
	makeZip(t, archive, map[string]string{"inner.zip": "bytes"})

	v := NewViewer()
	if msg := v.Write(archive+`\inner.zip\file.txt`, "x"); msg == "" {
		t.Error("expected nested-archive error")
	}
}
