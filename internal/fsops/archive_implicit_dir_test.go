package fsops

import (
	"path/filepath"
	"testing"
)

// TestArchiveEditRenameImplicitDir renames a directory that has no explicit
// zip entry (only "docs/a.txt" is stored, no "docs/" record).
func TestArchiveEditRenameImplicitDir(t *testing.T) {
	root := t.TempDir()
	pack := buildZip(t, filepath.Join(root, "pack.zip"), map[string]string{
		"docs/a.txt": "a",
		"keep.txt":   "k",
	})
	m, _ := newManager(t)
	err := m.ArchiveEdit(ArchiveEditRequest{
		Archive: pack,
		Renames: []RenamePair{{Old: "docs", New: "manuals"}},
	})
	if err != nil {
		t.Fatalf("rename implicit dir: %v", err)
	}
	got := zipContents(t, pack)
	if got["manuals/a.txt"] != "a" {
		t.Errorf("docs/a.txt not renamed to manuals/a.txt: %v", got)
	}
	if got["keep.txt"] != "k" {
		t.Errorf("keep.txt lost: %v", got)
	}
}
