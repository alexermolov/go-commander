package services

import (
	"archive/zip"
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
