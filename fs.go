package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go-commander/internal/fsops"
	"go-commander/internal/vfs"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// FS is the bound service exposing file system browsing.
type FS struct {
	ctx context.Context

	mu       sync.Mutex
	searches map[string]context.CancelFunc
}

func (s *FS) startup(ctx context.Context) { s.ctx = ctx }

func (s *FS) context() context.Context {
	if s.ctx != nil {
		return s.ctx
	}
	return context.Background()
}

// ListResult is returned by List.
type ListResult struct {
	Path    string      `json:"path"`
	Entries []vfs.Entry `json:"entries"`
	Error   string      `json:"error,omitempty"`
}

// List lists a directory (real or inside an archive).
func (s *FS) List(vpath string) ListResult {
	entries, err := vfs.ListDir(s.context(), vpath)
	res := ListResult{Path: vpath, Entries: entries}
	if err != nil {
		res.Error = err.Error()
		res.Entries = []vfs.Entry{}
	}
	return res
}

// SplitInfo describes a virtual path breakdown for the UI.
type SplitInfo struct {
	Real    string `json:"real"`
	Inner   string `json:"inner"`
	Virtual bool   `json:"virtual"`
}

// Split splits a virtual path into real and in-archive parts.
func (s *FS) Split(vpath string) SplitInfo {
	realPath, inner, _ := vfs.Resolve(vpath)
	return SplitInfo{Real: realPath, Inner: inner, Virtual: vfs.IsVirtual(vpath)}
}

// Drives lists available volumes.
func (s *FS) Drives() []fsops.Drive {
	return fsops.Drives()
}

// HomeDir returns the current user's home directory.
func (s *FS) HomeDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return string(filepath.Separator)
	}
	return home
}

// OpenWith opens the file with the system default application. Files inside
// archives are extracted to a temporary directory first.
func (s *FS) OpenWith(vpath string) string {
	target, err := s.materialize(vpath)
	if err != nil {
		return err.Error()
	}
	if err := fsops.ShellOpen(target); err != nil {
		return err.Error()
	}
	return ""
}

// materialize returns a real filesystem path for vpath, extracting files from
// archives into a temporary directory when needed. The temporary copy is
// removed after a delay so applications launched on it have time to read it.
func (s *FS) materialize(vpath string) (string, error) {
	if !vfs.IsVirtual(vpath) {
		return vpath, nil
	}
	rc, info, err := vfs.OpenFile(s.context(), vpath)
	if err != nil {
		return "", err
	}
	defer rc.Close()
	dir, err := os.MkdirTemp("", "go-commander-")
	if err != nil {
		return "", err
	}
	target := filepath.Join(dir, filepath.Base(info.Name()))
	out, err := os.Create(target)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(out, rc); err != nil {
		out.Close()
		return "", err
	}
	if err := out.Close(); err != nil {
		return "", err
	}
	time.AfterFunc(tempExtractTTL, func() { os.RemoveAll(dir) })
	return target, nil
}

// tempExtractTTL is how long an extracted archive file lives in a temporary
// directory before being removed.
const tempExtractTTL = 10 * time.Minute

// ContextMenu opens the native system context menu for a file or folder at the
// given client-area coordinates. Files inside archives are extracted first.
func (s *FS) ContextMenu(vpath string, x, y int) string {
	target, err := s.materialize(vpath)
	if err != nil {
		return err.Error()
	}
	if err := fsops.ShowShellContextMenu(target, x, y); err != nil {
		return err.Error()
	}
	return ""
}

// Exists reports whether a virtual path exists.
func (s *FS) Exists(vpath string) bool {
	return vfs.Exists(s.context(), vpath)
}

// findMaxResults caps the number of search hits returned to the UI.
const findMaxResults = 5000

// FindRequest describes a recursive search for files by name mask and,
// optionally, by text inside file contents.
type FindRequest struct {
	Root          string `json:"root"`
	Mask          string `json:"mask"`
	Text          string `json:"text"`
	Recursive     bool   `json:"recursive"`
	CaseSensitive bool   `json:"caseSensitive"`
}

// FoundEntry is a search hit: a normal entry plus its full path.
type FoundEntry struct {
	Path string `json:"path"`
	vfs.Entry
}

// FindStartResult is returned immediately when a search starts.
type FindStartResult struct {
	SearchID string `json:"searchId"`
	Error    string `json:"error,omitempty"`
}

// FindBatch is a chunk of search hits emitted during a running search.
type FindBatch struct {
	SearchID string       `json:"searchId"`
	Entries  []FoundEntry `json:"entries"`
}

// FindDone signals the end of a search.
type FindDone struct {
	SearchID  string `json:"searchId"`
	Error     string `json:"error,omitempty"`
	Truncated bool   `json:"truncated"`
	Canceled  bool   `json:"canceled"`
}

const (
	findBatchSize     = 64
	findFlushInterval = 100 * time.Millisecond
)

var findSeq atomic.Uint64

// FindStart validates the request and starts a background search. Hits are
// streamed through "find:results" events and the end is signalled by
// "find:done". Searching inside archives is not supported.
func (s *FS) FindStart(req FindRequest) FindStartResult {
	realPath, inner, _ := vfs.Resolve(req.Root)
	if inner != "" {
		return FindStartResult{Error: "search inside archives is not supported"}
	}
	info, err := os.Stat(realPath)
	if err != nil {
		return FindStartResult{Error: err.Error()}
	}
	if !info.IsDir() {
		return FindStartResult{Error: "search root is not a directory"}
	}

	ctx, cancel := context.WithCancel(s.context())
	searchID := fmt.Sprintf("find-%d", findSeq.Add(1))

	s.mu.Lock()
	if s.searches == nil {
		s.searches = make(map[string]context.CancelFunc)
	}
	s.searches[searchID] = cancel
	s.mu.Unlock()

	go func() {
		defer cancel()
		s.runFind(ctx, searchID, req, realPath)
	}()

	return FindStartResult{SearchID: searchID}
}

// FindCancel stops a running search. It reports whether a search was found.
func (s *FS) FindCancel(searchID string) bool {
	s.mu.Lock()
	cancel := s.searches[searchID]
	s.mu.Unlock()
	if cancel == nil {
		return false
	}
	cancel()
	return true
}

func (s *FS) emit(name string, payload any) {
	if s.ctx != nil {
		runtime.EventsEmit(s.ctx, name, payload)
	}
}

func (s *FS) runFind(ctx context.Context, searchID string, req FindRequest, realPath string) {
	defer func() {
		s.mu.Lock()
		delete(s.searches, searchID)
		s.mu.Unlock()
	}()

	patterns := parseMask(req.Mask)
	batch := make([]FoundEntry, 0, findBatchSize)
	lastFlush := time.Now()
	total := 0
	truncated := false
	canceled := false

	flush := func() {
		if len(batch) == 0 {
			return
		}
		s.emit("find:results", FindBatch{SearchID: searchID, Entries: batch})
		batch = make([]FoundEntry, 0, findBatchSize)
		lastFlush = time.Now()
	}

	walkErr := filepath.WalkDir(realPath, func(p string, d fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			canceled = true
			return fs.SkipAll
		}
		if err != nil {
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if p == realPath {
			return nil
		}
		matched := matchAny(patterns, d.Name(), req.CaseSensitive)
		if matched && req.Text != "" {
			// A content search only applies to regular files.
			matched = !d.IsDir() && fileContainsText(ctx, p, req.Text, req.CaseSensitive)
		}
		if matched {
			if fi, ierr := d.Info(); ierr == nil {
				batch = append(batch, FoundEntry{Path: p, Entry: vfs.EntryFrom(d.Name(), fi)})
				total++
				if len(batch) >= findBatchSize || time.Since(lastFlush) >= findFlushInterval {
					flush()
				}
				if total >= findMaxResults {
					truncated = true
					flush()
					return fs.SkipAll
				}
			}
		}
		if d.IsDir() && !req.Recursive {
			return fs.SkipDir
		}
		return nil
	})

	flush()

	done := FindDone{SearchID: searchID, Truncated: truncated, Canceled: canceled}
	if walkErr != nil {
		if errors.Is(walkErr, context.Canceled) || canceled {
			done.Canceled = true
		} else {
			done.Error = walkErr.Error()
		}
	}
	s.emit("find:done", done)
}

// parseMask splits a mask ("*.go;*.ts" or comma-separated) into patterns. An
// empty mask matches everything.
func parseMask(mask string) []string {
	parts := strings.FieldsFunc(mask, func(r rune) bool { return r == ';' || r == ',' })
	patterns := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			patterns = append(patterns, p)
		}
	}
	if len(patterns) == 0 {
		return []string{"*"}
	}
	return patterns
}

const findTextChunk = 64 * 1024

// fileContainsText reports whether the file at path contains needle. The file
// is streamed in chunks so large files do not have to fit in memory, and NUL
// bytes are treated as a signal to skip binary files.
func fileContainsText(ctx context.Context, path, needle string, caseSensitive bool) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()

	needleBytes := []byte(needle)
	if !caseSensitive {
		needleBytes = bytes.ToLower(needleBytes)
	}
	overlap := len(needleBytes) - 1
	if overlap < 0 {
		overlap = 0
	}

	buf := make([]byte, findTextChunk+overlap)
	carry := 0
	for {
		if ctx.Err() != nil {
			return false
		}
		n, rerr := f.Read(buf[carry:])
		if n > 0 {
			chunk := buf[:carry+n]
			if bytes.IndexByte(chunk, 0) >= 0 {
				return false
			}
			hay := chunk
			if !caseSensitive {
				hay = bytes.ToLower(chunk)
			}
			if bytes.Contains(hay, needleBytes) {
				return true
			}
			// Keep the tail so matches spanning a chunk boundary are found.
			if len(chunk) > overlap {
				copy(buf, chunk[len(chunk)-overlap:])
				carry = overlap
			} else {
				carry = len(chunk)
			}
		}
		if rerr != nil {
			return false
		}
	}
}

// matchAny reports whether name matches any of the glob patterns.
func matchAny(patterns []string, name string, caseSensitive bool) bool {
	for _, pat := range patterns {
		p, n := pat, name
		if !caseSensitive {
			p, n = strings.ToLower(p), strings.ToLower(n)
		}
		if ok, err := filepath.Match(p, n); err == nil && ok {
			return true
		}
	}
	return false
}
