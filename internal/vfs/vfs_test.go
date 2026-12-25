package vfs

import (
	"archive/zip"
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mholt/archives"
	"golang.org/x/text/encoding/charmap"
)

// buildTree creates a source tree on disk:
//
//	src/
//	  hello.txt          ("Hello, World!")
//	  readme.md          (utf-8 with cyrillic)
//	  data.bin           (binary)
//	  docs/
//	    guide.txt        ("Guide v1")
//	    nested.zip       (a nested archive file, regular entry)
func buildTree(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	src := filepath.Join(root, "src")
	docs := filepath.Join(src, "docs")
	if err := os.MkdirAll(docs, 0o755); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		filepath.Join(src, "hello.txt"):   "Hello, World!",
		filepath.Join(src, "readme.md"):   "# Пример файла\nСодержимое на русском.\n",
		filepath.Join(docs, "guide.txt"):  "Guide v1",
		filepath.Join(docs, "nested.zip"): "not a real zip, just bytes",
		filepath.Join(src, "data.bin"):    "\x00\x01\x02binary",
	}
	for path, content := range files {
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return src
}

// makeArchive packs the contents of src (without the wrapping dir) into
// <root>/name using the given archiver.
func makeArchive(t *testing.T, src string, name string, archiver archives.Archiver) string {
	t.Helper()
	out := filepath.Join(filepath.Dir(src), name)
	f, err := os.Create(out)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	files, err := archives.FilesFromDisk(context.Background(), nil, map[string]string{
		src + string(filepath.Separator): "", // contents only, no wrapper dir
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := archiver.Archive(context.Background(), f, files); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestSplitWindowsPaths(t *testing.T) {
	cases := []struct {
		in        string
		wantReal  string
		wantInner string
	}{
		{`C:\dir\pack.zip`, `C:\dir\pack.zip`, ``},
		{`C:\dir\pack.zip\`, `C:\dir\pack.zip`, `.`},
		{`C:\dir\pack.zip\docs`, `C:\dir\pack.zip`, `docs`},
		{`C:\dir\pack.zip\docs\guide.txt`, `C:\dir\pack.zip`, `docs/guide.txt`},
		{`C:\dir\sub\pack.tar.gz\inner\file.txt`, `C:\dir\sub\pack.tar.gz`, `inner/file.txt`},
		{`C:\dir\normal\file.txt`, `C:\dir\normal\file.txt`, ``},
		{`C:\dir\pack.7z\docs`, `C:\dir\pack.7z`, `docs`},
		{`C:\dir\PACK.ZIP\Docs`, `C:\dir\PACK.ZIP`, `Docs`},
	}
	for _, c := range cases {
		real, inner := Split(c.in)
		if real != c.wantReal || inner != c.wantInner {
			t.Errorf("Split(%q) = (%q, %q), want (%q, %q)", c.in, real, inner, c.wantReal, c.wantInner)
		}
	}
}

func TestIsEnterableName(t *testing.T) {
	for _, name := range []string{"a.zip", "b.7z", "c.rar", "d.tar", "e.tar.gz", "f.tgz", "g.tar.bz2", "h.tbz2", "i.txz", "j.ZIP", "k.jar"} {
		if !IsEnterableName(name) {
			t.Errorf("IsEnterableName(%q) = false, want true", name)
		}
	}
	for _, name := range []string{"a.txt", "b.doc", "c", "d.zipp", "e.tar.gz.txt"} {
		if IsEnterableName(name) {
			t.Errorf("IsEnterableName(%q) = true, want false", name)
		}
	}
}

func listNames(entries []Entry) []string {
	out := make([]string, 0, len(entries))
	for _, e := range entries {
		out = append(out, e.Name)
	}
	return out
}

func checkCommonList(t *testing.T, vpath string) []Entry {
	t.Helper()
	entries, err := ListDir(context.Background(), vpath)
	if err != nil {
		t.Fatalf("ListDir(%q): %v", vpath, err)
	}
	names := strings.Join(listNames(entries), ",")
	for _, want := range []string{"data.bin", "docs", "hello.txt", "readme.md"} {
		if !strings.Contains(names, want) {
			t.Errorf("ListDir(%q) = [%s], missing %q", vpath, names, want)
		}
	}
	for _, e := range entries {
		if e.Name == "docs" && !e.IsDir {
			t.Errorf("docs should be a dir in %q", vpath)
		}
	}
	return entries
}

func TestListRealDir(t *testing.T) {
	src := buildTree(t)
	checkCommonList(t, src)
}

func TestListArchives(t *testing.T) {
	src := buildTree(t)
	packs := []struct {
		file  string
		label string
	}{
		{makeArchive(t, src, "pack.zip", archives.Zip{}), "zip"},
		{makeArchive(t, src, "pack.tar.gz", archives.CompressedArchive{Compression: archives.Gz{}, Archival: archives.Tar{}}), "tar.gz"},
		{makeArchive(t, src, "pack.tar", archives.Tar{}), "tar"},
	}
	for _, p := range packs {
		t.Run(p.label, func(t *testing.T) {
			entries := checkCommonList(t, p.file+`\`)
			for _, e := range entries {
				if e.Name == "pack.zip" || e.Name == "nested.zip" {
					t.Errorf("unexpected entry %q", e.Name)
				}
			}
			// Inner dir listing.
			inner := p.file + `\docs`
			entries, err := ListDir(context.Background(), inner)
			if err != nil {
				t.Fatalf("ListDir(%q): %v", inner, err)
			}
			names := strings.Join(listNames(entries), ",")
			if !strings.Contains(names, "guide.txt") {
				t.Errorf("inner docs listing = [%s], missing guide.txt", names)
			}
			for _, e := range entries {
				if e.Name == "nested.zip" && !e.IsArchive {
					t.Errorf("nested archive entry must be marked enterable")
				}
			}
		})
	}
}

// TestList7zFixture checks the committed 7z fixture created by an external
// tool (7z support in mholt/archives is read-only).
func TestList7zFixture(t *testing.T) {
	pack, err := filepath.Abs("testdata/pack.7z")
	if err != nil {
		t.Fatal(err)
	}
	checkCommonList(t, pack+`\`)
	entries, err := ListDir(context.Background(), pack+`\docs`)
	if err != nil {
		t.Fatalf("ListDir(docs): %v", err)
	}
	names := strings.Join(listNames(entries), ",")
	if !strings.Contains(names, "guide.txt") {
		t.Errorf("docs listing = [%s]", names)
	}
	rc, _, err := OpenFile(context.Background(), pack+`\docs\guide.txt`)
	if err != nil {
		t.Fatal(err)
	}
	defer rc.Close()
	data, _ := io.ReadAll(rc)
	if string(data) != "Guide v1" {
		t.Errorf("7z content = %q", data)
	}
}

func TestOpenInnerFile(t *testing.T) {
	src := buildTree(t)
	pack := makeArchive(t, src, "pack.zip", archives.Zip{})
	rc, info, err := OpenFile(context.Background(), pack+`\docs\guide.txt`)
	if err != nil {
		t.Fatalf("OpenFile: %v", err)
	}
	defer rc.Close()
	data, err := io.ReadAll(rc)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "Guide v1" {
		t.Errorf("content = %q, want %q", data, "Guide v1")
	}
	if info.Name() != "guide.txt" {
		t.Errorf("info.Name() = %q", info.Name())
	}
	// UTF-8 content round-trip.
	rc2, _, err := OpenFile(context.Background(), pack+`\readme.md`)
	if err != nil {
		t.Fatal(err)
	}
	defer rc2.Close()
	data2, _ := io.ReadAll(rc2)
	if !strings.Contains(string(data2), "Содержимое") {
		t.Errorf("utf-8 content mangled: %q", data2)
	}
}

func TestOpenRealFile(t *testing.T) {
	src := buildTree(t)
	rc, info, err := OpenFile(context.Background(), filepath.Join(src, "hello.txt"))
	if err != nil {
		t.Fatal(err)
	}
	defer rc.Close()
	data, _ := io.ReadAll(rc)
	if string(data) != "Hello, World!" {
		t.Errorf("content = %q", data)
	}
	if info.IsDir() {
		t.Error("hello.txt reported as dir")
	}
}

func TestDirThatLooksLikeArchive(t *testing.T) {
	root := t.TempDir()
	weird := filepath.Join(root, "weird.zip")
	if err := os.MkdirAll(filepath.Join(weird, "inner"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(weird, "inner", "f.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	entries, err := ListDir(context.Background(), weird+`\inner`)
	if err != nil {
		t.Fatalf("ListDir into dir-named-like-archive: %v", err)
	}
	if len(entries) != 1 || entries[0].Name != "f.txt" {
		t.Errorf("entries = %v", listNames(entries))
	}
}

func TestBrokenArchive(t *testing.T) {
	root := t.TempDir()
	bad := filepath.Join(root, "bad.zip")
	if err := os.WriteFile(bad, []byte("definitely not a zip file"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := ListDir(context.Background(), bad+`\`); err == nil {
		t.Error("expected error listing broken archive")
	}
}

// makeCP866Zip creates a ZIP whose entry names are stored in CP866 without the
// UTF-8 flag, mimicking archives produced by Windows tools in a Russian locale.
func makeCP866Zip(t *testing.T, name string, entries map[string]string) string {
	t.Helper()
	out := filepath.Join(t.TempDir(), name)
	f, err := os.Create(out)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zw := zip.NewWriter(f)
	enc := charmap.CodePage866.NewEncoder()
	for entry, content := range entries {
		raw, err := enc.String(entry)
		if err != nil {
			t.Fatal(err)
		}
		hdr := &zip.FileHeader{Name: raw, Method: zip.Store}
		hdr.NonUTF8 = true
		w, err := zw.CreateHeader(hdr)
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
	return out
}

// TestZipCP866Names verifies that non-UTF8 ZIP entry names (CP866, as written by
// Windows tools in a Russian locale) are decoded instead of shown as mojibake.
func TestZipCP866Names(t *testing.T) {
	pack := makeCP866Zip(t, "win.zip", map[string]string{
		"Документы/Отчёт.txt": "привет",
		"readme.txt":          "ok",
	})

	entries, err := ListDir(context.Background(), pack+`\`)
	if err != nil {
		t.Fatal(err)
	}
	names := strings.Join(listNames(entries), ",")
	if !strings.Contains(names, "Документы") || !strings.Contains(names, "readme.txt") {
		t.Errorf("root listing = [%s], missing cyrillic entry", names)
	}

	inner, err := ListDir(context.Background(), pack+`\Документы`)
	if err != nil {
		t.Fatalf("ListDir(Документы): %v", err)
	}
	if got := strings.Join(listNames(inner), ","); !strings.Contains(got, "Отчёт.txt") {
		t.Errorf("docs listing = [%s], missing Отчёт.txt", got)
	}

	rc, _, err := OpenFile(context.Background(), pack+`\Документы\Отчёт.txt`)
	if err != nil {
		t.Fatalf("OpenFile: %v", err)
	}
	defer rc.Close()
	data, _ := io.ReadAll(rc)
	if string(data) != "привет" {
		t.Errorf("content = %q, want привет", data)
	}
}

func TestStatVirtual(t *testing.T) {
	src := buildTree(t)
	pack := makeArchive(t, src, "pack.zip", archives.Zip{})
	e, err := Stat(context.Background(), pack+`\docs\guide.txt`)
	if err != nil {
		t.Fatal(err)
	}
	if e.IsDir || e.Name != "guide.txt" {
		t.Errorf("stat = %+v", e)
	}
	if !Exists(context.Background(), pack+`\docs`) {
		t.Error("Exists(docs) = false")
	}
	if Exists(context.Background(), pack+`\nope`) {
		t.Error("Exists(nope) = true")
	}
}

func TestSortEntriesNatural(t *testing.T) {
	entries := []Entry{
		{Name: "file10.txt"},
		{Name: "file2.txt"},
		{Name: "File1.txt"},
		{Name: "dir10", IsDir: true},
		{Name: "dir2", IsDir: true},
		{Name: ".git", IsDir: true},
		{Name: ".agent", IsDir: true},
		{Name: "1dir", IsDir: true},
		{Name: "adir", IsDir: true},
	}
	sortEntries(entries)
	got := strings.Join(listNames(entries), ",")
	want := ".agent,.git,1dir,adir,dir2,dir10,File1.txt,file2.txt,file10.txt"
	if got != want {
		t.Errorf("sortEntries order = %q, want %q", got, want)
	}
}

// TestZipBackslashPaths verifies that ZIP entries using backslash path separators
// (produced by some Windows archivers) are treated as nested directories.
func TestZipBackslashPaths(t *testing.T) {
	root := t.TempDir()
	out := filepath.Join(root, "bs.zip")
	f, err := os.Create(out)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	w, err := zw.Create(`pdl\test.pdl`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte("hello")); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	// Root listing should show "pdl" as a directory, not a flat file.
	entries, err := ListDir(context.Background(), out+`\`)
	if err != nil {
		t.Fatalf("ListDir root: %v", err)
	}
	var foundDir bool
	for _, e := range entries {
		if e.Name == "pdl" && e.IsDir {
			foundDir = true
		}
	}
	if !foundDir {
		t.Errorf("expected directory pdl in root, got: %v", listNames(entries))
	}

	// Inside "pdl" should be "test.pdl" as a regular file.
	entries, err = ListDir(context.Background(), out+`\pdl`)
	if err != nil {
		t.Fatalf("ListDir pdl: %v", err)
	}
	if len(entries) != 1 || entries[0].Name != "test.pdl" || entries[0].IsDir {
		t.Errorf("expected file test.pdl inside pdl, got: %v", listNames(entries))
	}

	// Opening the nested file must succeed and report the correct base name.
	rc, info, err := OpenFile(context.Background(), out+`\pdl\test.pdl`)
	if err != nil {
		t.Fatalf("OpenFile: %v", err)
	}
	defer rc.Close()
	data, err := io.ReadAll(rc)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "hello" {
		t.Errorf("content = %q, want hello", data)
	}
	if info.Name() != "test.pdl" {
		t.Errorf("info.Name() = %q, want test.pdl", info.Name())
	}
}
