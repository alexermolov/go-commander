package vfs

import (
	"archive/zip"
	"compress/gzip"
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mholt/archives"
)

// makeNestedZip creates outer.zip containing a real inner.zip (with
// docs/guide.txt) plus a regular file, and returns the path to outer.zip.
func makeNestedZip(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	inner := filepath.Join(root, "inner.zip")
	{
		f, err := os.Create(inner)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		zw := zip.NewWriter(f)
		w, err := zw.Create("docs/guide.txt")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte("inner guide")); err != nil {
			t.Fatal(err)
		}
		w, err = zw.Create("readme.txt")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte("inner readme")); err != nil {
			t.Fatal(err)
		}
		if err := zw.Close(); err != nil {
			t.Fatal(err)
		}
	}
	outer := filepath.Join(root, "outer.zip")
	{
		f, err := os.Create(outer)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		zw := zip.NewWriter(f)
		innerData, err := os.ReadFile(inner)
		if err != nil {
			t.Fatal(err)
		}
		for name, data := range map[string][]byte{
			"inner.zip": innerData,
			"plain.txt": []byte("plain"),
		} {
			w, err := zw.Create(name)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := w.Write(data); err != nil {
				t.Fatal(err)
			}
		}
		if err := zw.Close(); err != nil {
			t.Fatal(err)
		}
	}
	return outer
}

func TestNestedArchiveListAndOpen(t *testing.T) {
	outer := makeNestedZip(t)

	// The nested archive is listed as an enterable entry in the outer one.
	entries, err := ListDir(context.Background(), outer+`\`)
	if err != nil {
		t.Fatalf("ListDir(outer): %v", err)
	}
	var marked bool
	for _, e := range entries {
		if e.Name == "inner.zip" {
			marked = e.IsArchive && !e.IsDir
		}
	}
	if !marked {
		t.Errorf("inner.zip not marked as archive: %v", entries)
	}

	// Entering the nested archive (trailing separator) lists its root.
	entries, err = ListDir(context.Background(), outer+`\inner.zip\`)
	if err != nil {
		t.Fatalf("ListDir(inner root): %v", err)
	}
	names := strings.Join(listNames(entries), ",")
	if !strings.Contains(names, "docs") || !strings.Contains(names, "readme.txt") {
		t.Errorf("inner root listing = [%s], missing entries", names)
	}

	// Listing a directory inside the nested archive.
	entries, err = ListDir(context.Background(), outer+`\inner.zip\docs`)
	if err != nil {
		t.Fatalf("ListDir(inner docs): %v", err)
	}
	if got := strings.Join(listNames(entries), ","); got != "guide.txt" {
		t.Errorf("inner docs listing = [%s], want [guide.txt]", got)
	}

	// Opening a file inside the nested archive.
	rc, _, err := OpenFile(context.Background(), outer+`\inner.zip\docs\guide.txt`)
	if err != nil {
		t.Fatalf("OpenFile(nested file): %v", err)
	}
	defer rc.Close()
	data, err := io.ReadAll(rc)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "inner guide" {
		t.Errorf("nested content = %q, want %q", data, "inner guide")
	}

	// Stat of the nested archive root (trailing separator) is a directory.
	e, err := Stat(context.Background(), outer+`\inner.zip\`)
	if err != nil {
		t.Fatalf("Stat(inner root): %v", err)
	}
	if !e.IsDir || e.Name != "inner.zip" {
		t.Errorf("stat of nested root = %+v", e)
	}

	// Stat without the trailing separator describes the file itself.
	e, err = Stat(context.Background(), outer+`\inner.zip`)
	if err != nil {
		t.Fatalf("Stat(inner file): %v", err)
	}
	if e.IsDir || e.Name != "inner.zip" {
		t.Errorf("stat of nested file = %+v", e)
	}
}

// TestNestedDirNamedLikeArchive checks that a directory inside an archive
// whose name merely looks like an archive is listed as a plain folder, both
// with and without a trailing separator.
func TestNestedDirNamedLikeArchive(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "src")
	if err := os.MkdirAll(filepath.Join(src, "weird.zip"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "weird.zip", "f.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	pack := makeArchive(t, src, "pack.zip", archives.Zip{})

	entries, err := ListDir(context.Background(), pack+`\`)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.Name == "weird.zip" && (!e.IsDir || e.IsArchive) {
			t.Errorf("weird.zip should be a plain dir: %+v", e)
		}
	}
	entries, err = ListDir(context.Background(), pack+`\weird.zip\`)
	if err != nil {
		t.Fatalf("ListDir(weird.zip\\): %v", err)
	}
	if len(entries) != 1 || entries[0].Name != "f.txt" {
		t.Errorf("weird.zip listing = %v", listNames(entries))
	}
}

// TestNestedGzEntry enters a single-file compressed entry (file.gz) stored
// inside a zip; its root lists the decompressed file as the only entry.
func TestNestedGzEntry(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "src")
	if err := os.MkdirAll(src, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(src, "hello.txt"), []byte("gz hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Build a .gz of hello.txt with stdlib gzip, then store it in a zip.
	gzPath := filepath.Join(root, "note.gz")
	{
		f, err := os.Create(gzPath)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		zw := gzip.NewWriter(f)
		if _, err := zw.Write([]byte("gz hello")); err != nil {
			t.Fatal(err)
		}
		if err := zw.Close(); err != nil {
			t.Fatal(err)
		}
	}

	outer := filepath.Join(root, "with-gz.zip")
	{
		f, err := os.Create(outer)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		data, err := os.ReadFile(gzPath)
		if err != nil {
			t.Fatal(err)
		}
		zw := zip.NewWriter(f)
		w, err := zw.Create("note.gz")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
		if err := zw.Close(); err != nil {
			t.Fatal(err)
		}
	}

	entries, err := ListDir(context.Background(), outer+`\note.gz\`)
	if err != nil {
		t.Fatalf("ListDir(note.gz\\): %v", err)
	}
	// A single-file compressed entry lists the compressed file itself (the
	// format stores no inner name), decompressed on open.
	if len(entries) != 1 || entries[0].Name != "note.gz" {
		t.Fatalf("note.gz root = %v", listNames(entries))
	}
	rc, _, err := OpenFile(context.Background(), outer+`\note.gz\note.gz`)
	if err != nil {
		t.Fatalf("OpenFile(gz content): %v", err)
	}
	defer rc.Close()
	data, err := io.ReadAll(rc)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "gz hello" {
		t.Errorf("gz content = %q", data)
	}
}

// TestPasswordErrorDetection covers the message fragments produced by the
// readers in use for encrypted archives (7z, rar).
func TestPasswordErrorDetection(t *testing.T) {
	cases := []struct {
		msg  string
		want bool
	}{
		{"rardecode: archive encrypted, password required", true},
		{"rardecode: incorrect password", true},
		{"read archive: aes7z: no password set", true},
		{"sevenzip: error reading chunk: sevenzip: checksum error", true},
		{"not a valid 7-zip file", false},
		{"no such file or directory", false},
	}
	for _, c := range cases {
		err := &errorString{c.msg}
		if got := isPasswordError(err); got != c.want {
			t.Errorf("isPasswordError(%q) = %v, want %v", c.msg, got, c.want)
		}
	}
	if isPasswordError(nil) {
		t.Error("isPasswordError(nil) = true")
	}
}

type errorString struct{ msg string }

func (e *errorString) Error() string { return e.msg }

// TestEditTarget checks the archive/inner split for editing, including the
// rejection of nested archives.
func TestEditTarget(t *testing.T) {
	archive, inner, err := EditTarget(`C:\dir\pack.zip\docs\guide.txt`)
	if err != nil || archive != `C:\dir\pack.zip` || inner != "docs/guide.txt" {
		t.Errorf("EditTarget file = (%q, %q, %v)", archive, inner, err)
	}
	archive, inner, err = EditTarget(`C:\dir\pack.zip\docs`)
	if err != nil || archive != `C:\dir\pack.zip` || inner != "docs" {
		t.Errorf("EditTarget dir = (%q, %q, %v)", archive, inner, err)
	}
	// The archive root edits the archive itself.
	archive, inner, err = EditTarget(`C:\dir\pack.zip\`)
	if err != nil || archive != `C:\dir\pack.zip` || inner != "" {
		t.Errorf("EditTarget root = (%q, %q, %v)", archive, inner, err)
	}
	// A nested archive file is a valid target (it is an entry of pack.zip)...
	archive, inner, err = EditTarget(`C:\dir\pack.zip\nested.zip`)
	if err != nil || archive != `C:\dir\pack.zip` || inner != "nested.zip" {
		t.Errorf("EditTarget nested file = (%q, %q, %v)", archive, inner, err)
	}
	// ...but traversing into it is not.
	if _, _, err := EditTarget(`C:\dir\pack.zip\nested.zip\file.txt`); err == nil {
		t.Error("EditTarget(nested traversal) should fail")
	}
	// Real paths are rejected.
	if _, _, err := EditTarget(`C:\dir\pack.zip`); err == nil {
		t.Error("EditTarget(real path) should fail")
	}
}
