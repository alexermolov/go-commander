package fsops

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTmpCopyFromArchive(t *testing.T) {
	root := t.TempDir()
	pack := buildZip(t, filepath.Join(root, "pack.zip"), map[string]string{
		"docs/guide.txt": "guide",
		"readme.md":      "readme",
		"sub/b.txt":      "bee",
	})
	dst := filepath.Join(root, "dst")
	os.MkdirAll(dst, 0o755)
	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{
		OpID:    "c1",
		Op:      "copy",
		Sources: []string{pack + `\docs\guide.txt`, pack + `\readme.md`, pack + `\sub`},
		DestDir: dst,
		Mode:    "overwrite",
	})
	if err != nil {
		t.Fatalf("copy from archive failed: %v", err)
	}
	for _, n := range []string{"guide.txt", "readme.md", "sub/b.txt"} {
		if _, err := os.Stat(filepath.Join(dst, filepath.FromSlash(n))); err != nil {
			t.Errorf("missing %s: %v", n, err)
		}
	}
}
