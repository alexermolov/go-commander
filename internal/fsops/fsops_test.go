package fsops

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/mholt/archives"

	"go-commander/internal/vfs"
)

func newManager(t *testing.T) (*Manager, *[]Progress) {
	t.Helper()
	var events []Progress
	m := NewManager(func(p Progress) { events = append(events, p) })
	return m, &events
}

// pauseRunning pauses a running operation, spinning on Pause (yielding between
// attempts) instead of polling with a fixed sleep. A fast copy can start and
// finish between sleeps, which would make the pause silently fail; spinning and
// watching done makes the race observable instead. It fails the test if the
// operation finishes before it can be paused.
func pauseRunning(t *testing.T, m *Manager, opID string, done <-chan error) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		if m.Pause(opID) {
			return
		}
		select {
		case err := <-done:
			t.Fatalf("operation finished before it could be paused: %v", err)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("could not pause the running operation")
		}
		runtime.Gosched()
	}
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
	_, err := m.Run(CopyOptions{OpID: "op1", Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "ask"})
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

// TestPauseResume parks a copy while it is transferring and lets it finish
// after Resume. The copy runs on a goroutine; the first progress event pauses
// it, so the byte counter must stop below the total until it is resumed.
func TestPauseResume(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "big.bin")
	dstDir := filepath.Join(root, "dst")
	if err := os.WriteFile(src, make([]byte, 32<<20), 0o644); err != nil { // 32 MiB > one 1 MiB chunk
		t.Fatal(err)
	}
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		t.Fatal(err)
	}

	m, _ := newManager(t)
	const opID = "pause-op"
	done := make(chan error, 1)
	go func() {
		_, err := m.Run(CopyOptions{OpID: opID, Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "ask"})
		done <- err
	}()

	// Pause as soon as the copy is running, however fast it transfers.
	pauseRunning(t, m, opID, done)

	// While paused the copy must not reach its total. It may already be past
	// the first chunk, so only wait for it to settle: no further progress for
	// a while means it is parked.
	settled := m.LastProgress(opID).Done
	for range 50 {
		time.Sleep(10 * time.Millisecond)
		if now := m.LastProgress(opID).Done; now != settled {
			settled = now
		}
	}
	// One extra window: the counter must not move while parked.
	time.Sleep(50 * time.Millisecond)
	if after := m.LastProgress(opID).Done; after != settled {
		t.Fatalf("progress advanced while paused: %d -> %d", settled, after)
	}

	if !m.Resume(opID) {
		t.Fatal("Resume should report the paused operation")
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("copy did not finish after resume")
	}
	info, err := os.Stat(filepath.Join(dstDir, "big.bin"))
	if err != nil || info.Size() != int64(32<<20) {
		t.Fatalf("copied size = %d, err = %v", info.Size(), err)
	}
}

// TestPauseCancel verifies that cancelling a paused copy wakes it up instead
// of deadlocking on the pause gate.
func TestPauseCancel(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "big.bin")
	dstDir := filepath.Join(root, "dst")
	if err := os.WriteFile(src, make([]byte, 32<<20), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		t.Fatal(err)
	}

	m, _ := newManager(t)
	const opID = "pause-cancel"
	done := make(chan error, 1)
	go func() {
		_, err := m.Run(CopyOptions{OpID: opID, Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "ask"})
		done <- err
	}()

	pauseRunning(t, m, opID, done)
	if !m.Cancel(opID) {
		t.Fatal("Cancel should report the running operation")
	}
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("cancelled copy should report an error")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("cancel did not wake the paused copy")
	}
}

func TestCopySkipOnError(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "proj")
	writeFile(t, filepath.Join(src, "a.txt"), "A")
	writeFile(t, filepath.Join(src, "b.txt"), "B")
	dstDir := filepath.Join(root, "dst")
	// A directory occupying the target name makes copying a.txt fail, which
	// stands in for a locked file.
	if err := os.MkdirAll(filepath.Join(dstDir, "proj", "a.txt"), 0o755); err != nil {
		t.Fatal(err)
	}

	m, _ := newManager(t)
	var prompted []string
	skipped, err := m.Run(CopyOptions{
		Op:      "copy",
		Sources: []string{src},
		DestDir: dstDir,
		Mode:    "ask",
		OnError: func(_ context.Context, path string, _ error) CopyChoice {
			prompted = append(prompted, path)
			return CopySkip
		},
	})
	if err != nil {
		t.Fatalf("skip should not fail the operation: %v", err)
	}
	if len(prompted) != 1 {
		t.Fatalf("prompted = %v, want one failure", prompted)
	}
	if len(skipped) != 1 {
		t.Fatalf("skipped = %v, want one path", skipped)
	}
	// The healthy sibling is still copied.
	if data, err := os.ReadFile(filepath.Join(dstDir, "proj", "b.txt")); err != nil || string(data) != "B" {
		t.Fatalf("b.txt = %q, err = %v", data, err)
	}
}

func TestCopyAbortOnError(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "proj")
	writeFile(t, filepath.Join(src, "a.txt"), "A")
	dstDir := filepath.Join(root, "dst")
	if err := os.MkdirAll(filepath.Join(dstDir, "proj", "a.txt"), 0o755); err != nil {
		t.Fatal(err)
	}

	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{
		Op:      "copy",
		Sources: []string{src},
		DestDir: dstDir,
		Mode:    "ask",
		OnError: func(context.Context, string, error) CopyChoice { return CopyAbort },
	})
	if err == nil {
		t.Fatal("abort should surface the error")
	}
}

func TestMoveFile(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, src, "x")
	os.MkdirAll(dstDir, 0o755)

	m, _ := newManager(t)
	if _, err := m.Run(CopyOptions{Op: "move", Sources: []string{src}, DestDir: dstDir}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Error("source still exists")
	}
	if data, _ := os.ReadFile(filepath.Join(dstDir, "a.txt")); string(data) != "x" {
		t.Error("target content wrong")
	}
}

// TestMoveDirIntoItself verifies that moving a directory into its own subtree
// is refused instead of deleting the freshly transferred copy together with
// the source when the source tree is removed.
func TestMoveDirIntoItself(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "proj")
	writeFile(t, filepath.Join(src, "a.txt"), "A")
	inner := filepath.Join(src, "sub")
	if err := os.MkdirAll(inner, 0o755); err != nil {
		t.Fatal(err)
	}

	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{Op: "move", Sources: []string{src}, DestDir: inner})
	if err == nil {
		t.Fatal("moving a folder into itself must be refused")
	}
	if data, rerr := os.ReadFile(filepath.Join(src, "a.txt")); rerr != nil || string(data) != "A" {
		t.Errorf("source must stay intact, got %v %q", rerr, data)
	}
}

// TestMoveDirOntoItself verifies that moving a directory onto itself (both
// panels in the same folder) is refused; the overwrite path would otherwise
// delete the source before attempting the transfer.
func TestMoveDirOntoItself(t *testing.T) {
	root := t.TempDir()
	srcDir := filepath.Join(root, "proj")
	src := filepath.Join(srcDir, "inner")
	writeFile(t, filepath.Join(src, "a.txt"), "A")

	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{Op: "move", Sources: []string{src}, DestDir: srcDir, Mode: "overwrite"})
	if err == nil {
		t.Fatal("moving a folder onto itself must be refused")
	}
	if data, rerr := os.ReadFile(filepath.Join(src, "a.txt")); rerr != nil || string(data) != "A" {
		t.Errorf("source must stay intact, got %v %q", rerr, data)
	}
}

// TestCopyFileOntoItself verifies that copying a file onto itself is refused;
// the overwrite path would otherwise remove the source before reading it.
func TestCopyFileOntoItself(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	writeFile(t, src, "data")

	m, _ := newManager(t)
	for _, mode := range []string{"ask", "overwrite"} {
		if _, err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: root, Mode: mode}); err == nil {
			t.Fatalf("copying a file onto itself (mode %q) must be refused", mode)
		}
	}
	if data, rerr := os.ReadFile(src); rerr != nil || string(data) != "data" {
		t.Errorf("source must stay intact, got %v %q", rerr, data)
	}
}

// TestMoveDirOverwriteSwapsSafely verifies the same-volume overwrite path:
// the source is moved aside, the old target is dropped and the source is
// renamed into place, with nothing left behind.
func TestMoveDirOverwriteSwapsSafely(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "proj")
	writeFile(t, filepath.Join(src, "new.txt"), "new")
	dstDir := filepath.Join(root, "dst")
	old := filepath.Join(dstDir, "proj")
	writeFile(t, filepath.Join(old, "old.txt"), "old")

	m, _ := newManager(t)
	if _, err := m.Run(CopyOptions{Op: "move", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"}); err != nil {
		t.Fatal(err)
	}
	if data, rerr := os.ReadFile(filepath.Join(old, "new.txt")); rerr != nil || string(data) != "new" {
		t.Errorf("target must hold the moved tree, got %v %q", rerr, data)
	}
	if _, serr := os.Stat(filepath.Join(old, "old.txt")); !os.IsNotExist(serr) {
		t.Error("old target content must be replaced")
	}
	if _, serr := os.Stat(src); !os.IsNotExist(serr) {
		t.Error("source must be gone")
	}
	entries, _ := os.ReadDir(dstDir)
	if len(entries) != 1 || entries[0].Name() != "proj" {
		t.Errorf("staging leftovers in destination: %v", entries)
	}
}

// TestMoveFileOverwriteSwapsSafely verifies the same-volume overwrite path
// for a single file: the existing target is only removed once the source is
// staged next to it.
func TestMoveFileOverwriteSwapsSafely(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	writeFile(t, src, "new")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, filepath.Join(dstDir, "a.txt"), "old")

	m, _ := newManager(t)
	if _, err := m.Run(CopyOptions{Op: "move", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"}); err != nil {
		t.Fatal(err)
	}
	if data, rerr := os.ReadFile(filepath.Join(dstDir, "a.txt")); rerr != nil || string(data) != "new" {
		t.Errorf("target must hold the moved file, got %v %q", rerr, data)
	}
	if _, serr := os.Stat(src); !os.IsNotExist(serr) {
		t.Error("source must be gone")
	}
}

// withFailingAsideRename forces the initial rename of src aside to fail,
// standing in for a cross-volume move or a directory locked by another
// process. Later renames (the staging swap) run for real.
func withFailingAsideRename(t *testing.T, src string) {
	t.Helper()
	orig := osRename
	osRename = func(oldpath, newpath string) error {
		if oldpath == src {
			return fmt.Errorf("simulated lock: %s is busy", oldpath)
		}
		return orig(oldpath, newpath)
	}
	t.Cleanup(func() { osRename = orig })
}

// TestMoveDirOverwriteStagedCopy verifies the cross-volume overwrite path:
// the tree is copied into a staging directory and swapped into place only
// after the copy completed.
func TestMoveDirOverwriteStagedCopy(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "proj")
	writeFile(t, filepath.Join(src, "new.txt"), "new")
	dstDir := filepath.Join(root, "dst")
	old := filepath.Join(dstDir, "proj")
	writeFile(t, filepath.Join(old, "old.txt"), "old")
	withFailingAsideRename(t, src)

	m, _ := newManager(t)
	if _, err := m.Run(CopyOptions{Op: "move", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"}); err != nil {
		t.Fatal(err)
	}
	if data, rerr := os.ReadFile(filepath.Join(old, "new.txt")); rerr != nil || string(data) != "new" {
		t.Errorf("target must hold the moved tree, got %v %q", rerr, data)
	}
	if _, serr := os.Stat(filepath.Join(old, "old.txt")); !os.IsNotExist(serr) {
		t.Error("old target content must be replaced")
	}
	if _, serr := os.Stat(src); !os.IsNotExist(serr) {
		t.Error("source must be gone")
	}
	entries, _ := os.ReadDir(dstDir)
	if len(entries) != 1 || entries[0].Name() != "proj" {
		t.Errorf("staging leftovers in destination: %v", entries)
	}
}

// TestMoveDirOverwriteSkipKeepsBothTrees reproduces the reported data loss:
// the source is locked (the aside rename fails), a file cannot be copied and
// the user chooses to skip it. Neither the source tree nor the existing
// target may be destroyed, and the staging directory must be cleaned up.
func TestMoveDirOverwriteSkipKeepsBothTrees(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "proj")
	writeFile(t, filepath.Join(src, "keep.txt"), "keep")
	dstDir := filepath.Join(root, "dst")
	old := filepath.Join(dstDir, "proj")
	writeFile(t, filepath.Join(old, "old.txt"), "old")
	withFailingAsideRename(t, src)

	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{
		Op:      "move",
		Sources: []string{src},
		DestDir: dstDir,
		Mode:    "ask",
		OnConflict: func(context.Context, ConflictInfo) ConflictChoice {
			// Sabotage the source while the root conflict is resolved: the
			// already-planned file becomes a directory, so reading it fails
			// the way a locked file would.
			os.Remove(filepath.Join(src, "keep.txt"))
			if err := os.MkdirAll(filepath.Join(src, "keep.txt"), 0o755); err != nil {
				t.Errorf("sabotage: %v", err)
			}
			return ConflictChoice{Action: ConflictOverwrite}
		},
		OnError: func(context.Context, string, error) CopyChoice { return CopySkip },
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, serr := os.Stat(filepath.Join(src, "keep.txt")); serr != nil {
		t.Errorf("source tree must stay intact: %v", serr)
	}
	if data, rerr := os.ReadFile(filepath.Join(old, "old.txt")); rerr != nil || string(data) != "old" {
		t.Errorf("existing target must stay intact, got %v %q", rerr, data)
	}
	entries, _ := os.ReadDir(dstDir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".proj.gcmv") {
			t.Errorf("staging leftover in destination: %s", e.Name())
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
	_, err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "ask"})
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
	if _, err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "skip"}); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(filepath.Join(dstDir, "a.txt"))
	if string(data) != "old" {
		t.Errorf("skip mode modified target: %q", data)
	}

	if _, err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"}); err != nil {
		t.Fatal(err)
	}
	data, _ = os.ReadFile(filepath.Join(dstDir, "a.txt"))
	if string(data) != "new" {
		t.Errorf("overwrite mode did not replace: %q", data)
	}
}

func TestMoveRefusesVirtual(t *testing.T) {
	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{Op: "move", Sources: []string{`C:\x\a.zip\inner.txt`}, DestDir: t.TempDir()})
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
	if _, err := m.Run(CopyOptions{Op: "copy", Sources: []string{pack + `\docs\b.txt`}, DestDir: dstDir}); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(dstDir, "b.txt")); err != nil || string(data) != "B" {
		t.Fatalf("extracted single = %q, err = %v", data, err)
	}

	// Extract a directory subtree from the archive.
	if _, err := m.Run(CopyOptions{Op: "copy", Sources: []string{pack + `\docs`}, DestDir: dstDir, Mode: "overwrite"}); err != nil {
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

	if _, err := m.Delete(DeleteRequest{Paths: []string{dir}}); err != nil {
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

func TestExtractZip(t *testing.T) {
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

	m, events := newManager(t)

	// Extract here: contents go straight into the destination.
	here := filepath.Join(root, "here")
	os.MkdirAll(here, 0o755)
	if err := m.Extract(ExtractRequest{Sources: []string{pack}, DestDir: here}); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(here, "a.txt")); err != nil || string(data) != "A" {
		t.Fatalf("a.txt = %q, err = %v", data, err)
	}
	if data, err := os.ReadFile(filepath.Join(here, "docs", "b.txt")); err != nil || string(data) != "B" {
		t.Fatalf("b.txt = %q, err = %v", data, err)
	}
	if len(*events) == 0 || !(*events)[len(*events)-1].Finished {
		t.Errorf("expected finished progress event")
	}

	// Extract all: contents are wrapped in a folder named after the archive.
	all := filepath.Join(root, "all")
	os.MkdirAll(all, 0o755)
	if err := m.Extract(ExtractRequest{Sources: []string{pack}, DestDir: all, Folder: true}); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(all, "pack", "docs", "b.txt")); err != nil || string(data) != "B" {
		t.Fatalf("pack/docs/b.txt = %q, err = %v", data, err)
	}

	// Conflicts surface as ConflictError in ask mode and leave targets intact.
	err = m.Extract(ExtractRequest{Sources: []string{pack}, DestDir: here, Mode: "ask"})
	var conflict *ConflictError
	if !asConflict(err, &conflict) {
		t.Fatalf("expected ConflictError, got %v", err)
	}
}

func TestExtractArchiveRoot(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "src")
	writeFile(t, filepath.Join(src, "a.txt"), "A")
	pack := filepath.Join(root, "pack.tar.gz")

	m, _ := newManager(t)
	if err := m.Archive(ArchiveRequest{Sources: []string{src}, DestPath: pack}); err != nil {
		t.Fatal(err)
	}

	out := filepath.Join(root, "out")
	os.MkdirAll(out, 0o755)
	// An explicit archive root (trailing separator) also extracts.
	if err := m.Extract(ExtractRequest{Sources: []string{pack + `\`}, DestDir: out, Folder: true}); err != nil {
		t.Fatal(err)
	}
	// The compound extension is stripped: pack.tar.gz -> pack.
	if _, err := os.Stat(filepath.Join(out, "pack", "src", "a.txt")); err != nil {
		t.Fatalf("missing extracted file: %v", err)
	}
}

func TestExtractRejectsNonArchive(t *testing.T) {
	root := t.TempDir()
	file := filepath.Join(root, "a.txt")
	writeFile(t, file, "A")
	m, _ := newManager(t)
	if err := m.Extract(ExtractRequest{Sources: []string{file}, DestDir: root}); err == nil {
		t.Fatal("expected error for a non-archive source")
	}
}

func TestArchiveZip(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "src")
	writeFile(t, filepath.Join(src, "a.txt"), "A")
	writeFile(t, filepath.Join(src, "sub", "b.txt"), "B")
	dest := filepath.Join(root, "pack.zip")

	m, events := newManager(t)
	if err := m.Archive(ArchiveRequest{OpID: "op1", Sources: []string{src}, DestPath: dest}); err != nil {
		t.Fatal(err)
	}
	if len(*events) == 0 || !(*events)[len(*events)-1].Finished {
		t.Errorf("expected finished progress event")
	}

	// Read the archive back through the virtual FS.
	entries, err := vfs.ListDir(context.Background(), dest+`\`)
	if err != nil {
		t.Fatal(err)
	}
	names := make(map[string]bool, len(entries))
	for _, e := range entries {
		names[e.Name] = true
	}
	if !names["src"] {
		t.Errorf("archive is missing the top folder, entries: %v", names)
	}
	if got := readFromArchive(t, dest, "src/sub/b.txt"); got != "B" {
		t.Errorf("b.txt = %q, want B", got)
	}
}

func TestArchiveTarGz(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a.txt")
	writeFile(t, a, "hello")
	dest := filepath.Join(root, "pack.tar.gz")

	m, _ := newManager(t)
	if err := m.Archive(ArchiveRequest{Sources: []string{a}, DestPath: dest}); err != nil {
		t.Fatal(err)
	}
	if got := readFromArchive(t, dest, "a.txt"); got != "hello" {
		t.Errorf("a.txt = %q, want hello", got)
	}
}

func TestArchiveConflict(t *testing.T) {
	root := t.TempDir()
	a := filepath.Join(root, "a.txt")
	dest := filepath.Join(root, "pack.zip")
	writeFile(t, a, "A")
	writeFile(t, dest, "existing")

	m, _ := newManager(t)
	err := m.Archive(ArchiveRequest{Sources: []string{a}, DestPath: dest, Mode: "ask"})
	var conflict *ConflictError
	if !asConflict(err, &conflict) {
		t.Fatalf("expected ConflictError, got %v", err)
	}
	if data, _ := os.ReadFile(dest); string(data) != "existing" {
		t.Errorf("archive overwritten despite ask: %q", data)
	}
}

func readFromArchive(t *testing.T, pack, inner string) string {
	t.Helper()
	rc, _, err := vfs.OpenFile(context.Background(), pack+`\`+inner)
	if err != nil {
		t.Fatal(err)
	}
	defer rc.Close()
	data, err := io.ReadAll(rc)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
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

func TestCopySymlink(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "target.txt")
	if err := os.WriteFile(target, []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	src := filepath.Join(root, "link")
	if err := os.Symlink(target, src); err != nil {
		if strings.Contains(err.Error(), "privilege") {
			t.Skip("symlinks require privileges: ", err)
		}
		t.Fatal(err)
	}

	dstDir := filepath.Join(root, "dst")
	os.MkdirAll(dstDir, 0o755)
	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"})
	if err != nil {
		t.Fatal(err)
	}

	dst := filepath.Join(dstDir, "link")
	st, err := os.Lstat(dst)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("expected symlink, got %v", st.Mode())
	}
	gotTarget, err := os.Readlink(dst)
	if err != nil {
		t.Fatal(err)
	}
	if gotTarget != target {
		t.Errorf("target = %q, want %q", gotTarget, target)
	}
}

func TestCopyBrokenSymlink(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "missing.txt")
	src := filepath.Join(root, "broken")
	if err := os.Symlink(target, src); err != nil {
		if strings.Contains(err.Error(), "privilege") {
			t.Skip("symlinks require privileges: ", err)
		}
		t.Fatal(err)
	}

	dstDir := filepath.Join(root, "dst")
	os.MkdirAll(dstDir, 0o755)
	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"})
	if err != nil {
		t.Fatal(err)
	}

	dst := filepath.Join(dstDir, "broken")
	st, err := os.Lstat(dst)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("expected symlink, got %v", st.Mode())
	}
	gotTarget, err := os.Readlink(dst)
	if err != nil {
		t.Fatal(err)
	}
	if gotTarget != target {
		t.Errorf("target = %q, want %q", gotTarget, target)
	}
}

func TestCopyPreservesDirModTime(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "src")
	os.MkdirAll(src, 0o755)
	sub := filepath.Join(src, "sub")
	os.MkdirAll(sub, 0o755)

	past := time.Now().Add(-2 * time.Hour).Truncate(time.Second)
	if err := os.Chtimes(sub, past, past); err != nil {
		t.Fatal(err)
	}

	dstDir := filepath.Join(root, "dst")
	os.MkdirAll(dstDir, 0o755)
	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"})
	if err != nil {
		t.Fatal(err)
	}

	dstSub := filepath.Join(dstDir, "src", "sub")
	st, err := os.Stat(dstSub)
	if err != nil {
		t.Fatal(err)
	}
	if !st.ModTime().Equal(past) {
		t.Errorf("mtime = %v, want %v", st.ModTime(), past)
	}
}

func TestCopyPreservesFileMode(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	if err := os.WriteFile(src, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(src, 0o444); err != nil {
		t.Fatal(err)
	}

	dstDir := filepath.Join(root, "dst")
	os.MkdirAll(dstDir, 0o755)
	m, _ := newManager(t)
	_, err := m.Run(CopyOptions{Op: "copy", Sources: []string{src}, DestDir: dstDir, Mode: "overwrite"})
	if err != nil {
		t.Fatal(err)
	}

	dst := filepath.Join(dstDir, "a.txt")
	st, err := os.Stat(dst)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o444 {
		t.Errorf("mode = %o, want %o", st.Mode().Perm(), 0o444)
	}
}

func TestCopyConflictInteractiveResumes(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "proj")
	writeFile(t, filepath.Join(src, "a.txt"), "newA")
	writeFile(t, filepath.Join(src, "b.txt"), "newB")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, filepath.Join(dstDir, "proj", "a.txt"), "oldA")

	m, _ := newManager(t)
	var prompted []string
	if _, err := m.Run(CopyOptions{
		Op:      "copy",
		Sources: []string{src},
		DestDir: dstDir,
		Mode:    "ask",
		OnConflict: func(_ context.Context, info ConflictInfo) ConflictChoice {
			prompted = append(prompted, info.Path)
			return ConflictChoice{Action: ConflictOverwrite}
		},
	}); err != nil {
		t.Fatal(err)
	}
	if len(prompted) != 1 {
		t.Fatalf("prompted = %v, want exactly one conflict", prompted)
	}
	// The conflicting file was overwritten and the sibling still copied, proving
	// the operation resumed from the conflict instead of restarting.
	if data, _ := os.ReadFile(filepath.Join(dstDir, "proj", "a.txt")); string(data) != "newA" {
		t.Errorf("a.txt = %q, want newA", data)
	}
	if data, _ := os.ReadFile(filepath.Join(dstDir, "proj", "b.txt")); string(data) != "newB" {
		t.Errorf("b.txt = %q, want newB", data)
	}
}

func TestCopyConflictRename(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, src, "new")
	writeFile(t, filepath.Join(dstDir, "a.txt"), "old")

	m, _ := newManager(t)
	if _, err := m.Run(CopyOptions{
		Op:      "copy",
		Sources: []string{src},
		DestDir: dstDir,
		Mode:    "ask",
		OnConflict: func(context.Context, ConflictInfo) ConflictChoice {
			return ConflictChoice{Action: ConflictRename}
		},
	}); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(filepath.Join(dstDir, "a.txt")); string(data) != "old" {
		t.Errorf("original changed: %q", data)
	}
	if data, _ := os.ReadFile(filepath.Join(dstDir, "a (1).txt")); string(data) != "new" {
		t.Errorf("renamed copy = %q, want new", data)
	}
}

func TestCopyConflictKeepNewer(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "a.txt")
	dst := filepath.Join(root, "dst", "a.txt")
	dstDir := filepath.Dir(dst)
	writeFile(t, src, "smaller")
	writeFile(t, dst, "much longer destination content")

	// Make the destination newer as well so the source is neither newer nor larger.
	now := time.Now()
	_ = os.Chtimes(src, now.Add(-time.Hour), now.Add(-time.Hour))
	_ = os.Chtimes(dst, now, now)

	m, _ := newManager(t)
	if _, err := m.Run(CopyOptions{
		Op:      "copy",
		Sources: []string{src},
		DestDir: dstDir,
		Mode:    "ask",
		OnConflict: func(context.Context, ConflictInfo) ConflictChoice {
			return ConflictChoice{Action: ConflictKeepNewer}
		},
	}); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(dst); string(data) != "much longer destination content" {
		t.Errorf("keep-newer overwrote with older/smaller source: %q", data)
	}

	// Now a newer/larger source should replace the target.
	writeFile(t, src, "newer and much larger source content")
	_ = os.Chtimes(src, now.Add(time.Hour), now.Add(time.Hour))
	if _, err := m.Run(CopyOptions{
		Op:      "copy",
		Sources: []string{src},
		DestDir: dstDir,
		Mode:    "ask",
		OnConflict: func(context.Context, ConflictInfo) ConflictChoice {
			return ConflictChoice{Action: ConflictKeepNewer}
		},
	}); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(dst); string(data) != "newer and much larger source content" {
		t.Errorf("keep-newer did not replace with newer source: %q", data)
	}
}

func TestCopyConflictSkipAllContinues(t *testing.T) {
	root := t.TempDir()
	src := filepath.Join(root, "proj")
	writeFile(t, filepath.Join(src, "a.txt"), "newA")
	writeFile(t, filepath.Join(src, "b.txt"), "newB")
	dstDir := filepath.Join(root, "dst")
	writeFile(t, filepath.Join(dstDir, "proj", "a.txt"), "oldA")

	m, _ := newManager(t)
	var calls int
	if _, err := m.Run(CopyOptions{
		Op:      "copy",
		Sources: []string{src},
		DestDir: dstDir,
		Mode:    "ask",
		OnConflict: func(context.Context, ConflictInfo) ConflictChoice {
			calls++
			return ConflictChoice{Action: ConflictSkipAll}
		},
	}); err != nil {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Fatalf("prompted %d times, want 1 (skip-all)", calls)
	}
	if data, _ := os.ReadFile(filepath.Join(dstDir, "proj", "a.txt")); string(data) != "oldA" {
		t.Errorf("a.txt = %q, want untouched oldA", data)
	}
	// Non-conflicting siblings still copy.
	if data, _ := os.ReadFile(filepath.Join(dstDir, "proj", "b.txt")); string(data) != "newB" {
		t.Errorf("b.txt = %q, want newB", data)
	}
}
