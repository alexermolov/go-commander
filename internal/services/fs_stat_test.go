package services

import (
	"os"
	"path/filepath"
	"testing"
)

func TestFSStatRecursiveSize(t *testing.T) {
	root := t.TempDir()
	sub := filepath.Join(root, "sub")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("12345"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sub, "b.txt"), []byte("123"), 0o644); err != nil {
		t.Fatal(err)
	}

	fs := &FS{}
	info := fs.Stat(root)
	if info.Error != "" {
		t.Fatalf("unexpected error: %s", info.Error)
	}
	if !info.IsDir {
		t.Fatal("expected a directory")
	}
	if info.Size != 8 {
		t.Fatalf("size = %d, want 8", info.Size)
	}
	if info.Files != 2 {
		t.Fatalf("files = %d, want 2", info.Files)
	}
	if info.Folders != 1 {
		t.Fatalf("folders = %d, want 1", info.Folders)
	}

	file := fs.Stat(filepath.Join(root, "a.txt"))
	if file.Error != "" {
		t.Fatalf("unexpected error: %s", file.Error)
	}
	if file.IsDir || file.Name != "a.txt" || file.Size != 5 || file.Files != 1 {
		t.Fatalf("unexpected file info: %+v", file)
	}
}
