package fsops

import (
	"archive/zip"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mholt/archives"

	"go-commander/internal/vfs"
)

// buildZip creates a zip with the given entries (name -> content) and returns
// its path.
func buildZip(t *testing.T, path string, entries map[string]string) string {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zw := zip.NewWriter(f)
	for name, content := range entries {
		if strings.HasSuffix(name, "/") {
			if _, err := zw.Create(name); err != nil {
				t.Fatal(err)
			}
			continue
		}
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
	return path
}

// zipContents reads all file entries of a zip (name -> content).
func zipContents(t *testing.T, path string) map[string]string {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	out := make(map[string]string)
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			out[strings.TrimSuffix(f.Name, "/")+"/"] = ""
			continue
		}
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(rc)
		rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		out[f.Name] = string(data)
	}
	return out
}

func TestArchiveEditDeleteAddRename(t *testing.T) {
	root := t.TempDir()
	pack := buildZip(t, filepath.Join(root, "pack.zip"), map[string]string{
		"docs/guide.txt": "Guide v1",
		"docs/old.txt":   "old",
		"readme.md":      "# readme",
	})
	writeFile(t, filepath.Join(root, "new", "extra.txt"), "extra")
	writeFile(t, filepath.Join(root, "new", "sub", "deep.txt"), "deep")

	m, _ := newManager(t)
	err := m.ArchiveEdit(ArchiveEditRequest{
		OpID:    "edit1",
		Archive: pack,
		Deletes: []string{"docs/old.txt"},
		Renames: []RenamePair{{Old: "readme.md", New: "README.md"}},
		NewDirs: []string{"empty"},
		Adds: []ArchiveAdd{
			{Source: filepath.Join(root, "new"), DestDir: "docs"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	got := zipContents(t, pack)
	if _, ok := got["docs/old.txt"]; ok {
		t.Errorf("docs/old.txt should be deleted: %v", got)
	}
	if got["README.md"] != "# readme" {
		t.Errorf("readme.md should be renamed to README.md: %v", got)
	}
	if got["docs/new/extra.txt"] != "extra" {
		t.Errorf("docs/new/extra.txt missing: %v", got)
	}
	if got["docs/new/sub/deep.txt"] != "deep" {
		t.Errorf("docs/new/sub/deep.txt missing: %v", got)
	}
	if got["docs/guide.txt"] != "Guide v1" {
		t.Errorf("docs/guide.txt lost: %v", got)
	}
	if _, ok := got["empty"]; !ok && !hasDir(got, "empty") {
		t.Errorf("empty dir missing: %v", got)
	}
}

func hasDir(contents map[string]string, name string) bool {
	_, ok := contents[name+"/"]
	return ok
}

// TestArchiveEditDeleteDir verifies that deleting a directory removes
// everything under it.
func TestArchiveEditDeleteDir(t *testing.T) {
	root := t.TempDir()
	pack := buildZip(t, filepath.Join(root, "pack.zip"), map[string]string{
		"docs/a.txt": "a",
		"docs/b.txt": "b",
		"keep.txt":   "k",
	})
	m, _ := newManager(t)
	if err := m.ArchiveEdit(ArchiveEditRequest{Archive: pack, Deletes: []string{"docs"}}); err != nil {
		t.Fatal(err)
	}
	got := zipContents(t, pack)
	if len(got) != 1 || got["keep.txt"] != "k" {
		t.Errorf("after deleting docs: %v", got)
	}
}

// TestArchiveEditReplaceFile checks adding a file whose target exists: ask
// conflicts, overwrite replaces, skip keeps the original.
func TestArchiveEditReplaceFile(t *testing.T) {
	root := t.TempDir()
	pack := buildZip(t, filepath.Join(root, "pack.zip"), map[string]string{
		"readme.txt": "original",
	})
	writeFile(t, filepath.Join(root, "readme.txt"), "replacement")

	m, _ := newManager(t)
	// ask -> conflict
	err := m.ArchiveEdit(ArchiveEditRequest{
		Archive: pack,
		Adds:    []ArchiveAdd{{Source: filepath.Join(root, "readme.txt"), DestDir: ""}},
		Mode:    "ask",
	})
	var conflict *ConflictError
	if !errors.As(err, &conflict) {
		t.Fatalf("ask mode should conflict, got %v", err)
	}
	if conflict.Path != pack+`\readme.txt` {
		t.Errorf("conflict path = %q", conflict.Path)
	}

	// skip -> original kept
	if err := m.ArchiveEdit(ArchiveEditRequest{
		Archive: pack,
		Adds:    []ArchiveAdd{{Source: filepath.Join(root, "readme.txt"), DestDir: ""}},
		Mode:    "skip",
	}); err != nil {
		t.Fatal(err)
	}
	if got := zipContents(t, pack)["readme.txt"]; got != "original" {
		t.Errorf("skip kept %q, want original", got)
	}

	// overwrite -> replaced
	if err := m.ArchiveEdit(ArchiveEditRequest{
		Archive: pack,
		Adds:    []ArchiveAdd{{Source: filepath.Join(root, "readme.txt"), DestDir: ""}},
		Mode:    "overwrite",
	}); err != nil {
		t.Fatal(err)
	}
	if got := zipContents(t, pack)["readme.txt"]; got != "replacement" {
		t.Errorf("overwrite produced %q, want replacement", got)
	}
}

// TestArchiveEditTar covers editing a compressed tar archive.
func TestArchiveEditTar(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "src")
	writeFile(t, filepath.Join(src, "a.txt"), "A")
	writeFile(t, filepath.Join(src, "b.txt"), "B")
	tarPath := filepath.Join(root, "pack.tar.gz")
	{
		f, err := os.Create(tarPath)
		if err != nil {
			t.Fatal(err)
		}
		files, err := archives.FilesFromDisk(context.Background(), nil, map[string]string{
			src + string(filepath.Separator): "",
		})
		if err != nil {
			t.Fatal(err)
		}
		archiver := archives.CompressedArchive{Compression: archives.Gz{}, Archival: archives.Tar{}}
		if err := archiver.Archive(context.Background(), f, files); err != nil {
			t.Fatal(err)
		}
		f.Close()
	}
	writeFile(t, filepath.Join(root, "c.txt"), "C")

	m, _ := newManager(t)
	err := m.ArchiveEdit(ArchiveEditRequest{
		OpID:    "tarEdit",
		Archive: tarPath,
		Deletes: []string{"b.txt"},
		Adds:    []ArchiveAdd{{Source: filepath.Join(root, "c.txt"), DestDir: ""}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !vfs.Exists(context.Background(), tarPath+`\a.txt`) {
		t.Error("a.txt lost after tar edit")
	}
	if vfs.Exists(context.Background(), tarPath+`\b.txt`) {
		t.Error("b.txt should be deleted")
	}
	if !vfs.Exists(context.Background(), tarPath+`\c.txt`) {
		t.Error("c.txt not added")
	}
}

// TestArchiveEditReadOnlyFormat verifies that 7z archives report a clear
// read-only error instead of being corrupted.
func TestArchiveEditReadOnlyFormat(t *testing.T) {
	pack, err := filepath.Abs("../vfs/testdata/pack.7z")
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(pack)
	if err != nil {
		t.Fatal(err)
	}
	m, _ := newManager(t)
	err = m.ArchiveEdit(ArchiveEditRequest{Archive: pack, Deletes: []string{"docs/guide.txt"}})
	if err == nil || !strings.Contains(err.Error(), "read-only") {
		t.Fatalf("err = %v, want read-only error", err)
	}
	after, _ := os.ReadFile(pack)
	if string(before) != string(after) {
		t.Error("7z archive must not be modified")
	}
}

// TestArchiveEditMissingSource checks that a missing add source fails the
// edit without touching the archive.
func TestArchiveEditMissingSource(t *testing.T) {
	root := t.TempDir()
	pack := buildZip(t, filepath.Join(root, "pack.zip"), map[string]string{
		"keep.txt": "k",
	})
	m, _ := newManager(t)
	err := m.ArchiveEdit(ArchiveEditRequest{
		Archive: pack,
		Adds:    []ArchiveAdd{{Source: filepath.Join(root, "missing.txt"), DestDir: ""}},
	})
	if err == nil {
		t.Fatal("missing source should fail")
	}
	if got := zipContents(t, pack)["keep.txt"]; got != "k" {
		t.Errorf("archive damaged by failed edit: %v", got)
	}
}

// TestArchiveEditRenameNotFound verifies rename validation.
func TestArchiveEditRenameNotFound(t *testing.T) {
	root := t.TempDir()
	pack := buildZip(t, filepath.Join(root, "pack.zip"), map[string]string{
		"a.txt": "a",
	})
	m, _ := newManager(t)
	err := m.ArchiveEdit(ArchiveEditRequest{
		Archive: pack,
		Renames: []RenamePair{{Old: "nope.txt", New: "x.txt"}},
	})
	if err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("err = %v, want not-found error", err)
	}
}

// TestArchiveEditVirtualAndNested rejects virtual and nested archives.
func TestArchiveEditVirtualAndNested(t *testing.T) {
	root := t.TempDir()
	pack := buildZip(t, filepath.Join(root, "pack.zip"), map[string]string{
		"inner.zip": "not a real zip",
	})
	m, _ := newManager(t)
	err := m.ArchiveEdit(ArchiveEditRequest{
		Archive: pack + `\inner.zip`,
		Deletes: []string{"x"},
	})
	if err == nil || !strings.Contains(err.Error(), "nested") {
		t.Fatalf("err = %v, want nested error", err)
	}
}

// TestExtractNestedArchive extracts from inside a nested archive through the
// copy pipeline (buildPlan + OpenVirtual).
func TestExtractNestedArchive(t *testing.T) {
	outer := makeOuterWithInner(t)
	dst := t.TempDir()
	m, _ := newManager(t)
	err := m.Extract(ExtractRequest{
		OpID:    "ex1",
		Sources: []string{outer + `\inner.zip\`},
		DestDir: dst,
		Mode:    "overwrite",
	})
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dst, "docs", "guide.txt"))
	if err != nil || string(data) != "inner guide" {
		t.Fatalf("extracted = %q, err = %v", data, err)
	}
}

// makeOuterWithInner builds outer.zip containing a real inner.zip with
// docs/guide.txt and readme.txt.
func makeOuterWithInner(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	innerPath := filepath.Join(root, "inner.zip")
	buildZip(t, innerPath, map[string]string{
		"docs/guide.txt": "inner guide",
		"readme.txt":     "readme",
	})
	data, err := os.ReadFile(innerPath)
	if err != nil {
		t.Fatal(err)
	}
	return buildZip(t, filepath.Join(root, "outer.zip"), map[string]string{
		"inner.zip": string(data),
	})
}
