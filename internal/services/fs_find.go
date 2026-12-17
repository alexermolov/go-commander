package services

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"go-commander/internal/vfs"
)

const (
	findBatchSize     = 64
	findFlushInterval = 100 * time.Millisecond
)

var findSeq atomic.Uint64

// FindRequest describes a recursive search for files.
type FindRequest struct {
	Root           string   `json:"root"`
	Roots          []string `json:"roots"`
	Mask           string   `json:"mask"`
	Text           string   `json:"text"`
	Recursive      bool     `json:"recursive"`
	CaseSensitive  bool     `json:"caseSensitive"`
	Regex          bool     `json:"regex"`
	MinSize        int64    `json:"minSize"`
	MaxSize        int64    `json:"maxSize"`
	MinDate        int64    `json:"minDate"` // unix millis
	MaxDate        int64    `json:"maxDate"` // unix millis
	SearchArchives bool     `json:"searchArchives"`
	Limit          int      `json:"limit"` // 0 = unlimited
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
	Total     int    `json:"total"`
}

// FindStart validates the request and starts a background search. Hits are
// streamed through "find:results" events and the end is signalled by
// "find:done".
func (s *FS) FindStart(req FindRequest) FindStartResult {
	roots := req.Roots
	if len(roots) == 0 {
		roots = []string{req.Root}
	}
	if len(roots) == 0 {
		return FindStartResult{Error: "no search root specified"}
	}

	validated := make([]string, 0, len(roots))
	for _, r := range roots {
		if vfs.IsRemote(r) {
			return FindStartResult{Error: fmt.Sprintf("search on network locations is not supported: %s", r)}
		}
		realPath, inner, _ := vfs.Resolve(r)
		if inner != "" {
			return FindStartResult{Error: fmt.Sprintf("search inside archives is not supported as a root: %s", r)}
		}
		info, err := os.Stat(realPath)
		if err != nil {
			return FindStartResult{Error: err.Error()}
		}
		if !info.IsDir() {
			return FindStartResult{Error: fmt.Sprintf("search root is not a directory: %s", realPath)}
		}
		validated = append(validated, realPath)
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
		st := &findState{
			s:         s,
			ctx:       ctx,
			searchID:  searchID,
			req:       req,
			batch:     make([]FoundEntry, 0, findBatchSize),
			lastFlush: time.Now(),
		}
		st.run(validated)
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

type findState struct {
	s         *FS
	ctx       context.Context
	searchID  string
	req       FindRequest
	batch     []FoundEntry
	lastFlush time.Time
	total     int
	truncated bool
	canceled  bool
}

func (st *findState) run(roots []string) {
	defer func() {
		st.s.mu.Lock()
		delete(st.s.searches, st.searchID)
		st.s.mu.Unlock()
	}()

	nameMatcher := newNameMatcher(st.req)
	contentNeedle := st.req.Text
	var walkErr error

	for _, root := range roots {
		if st.ctx.Err() != nil {
			st.canceled = true
			break
		}
		walkErr = st.walkDir(root, nameMatcher, contentNeedle)
		if walkErr != nil {
			if errors.Is(walkErr, context.Canceled) || st.canceled {
				st.canceled = true
				walkErr = nil
			} else {
				break
			}
		}
	}

	st.flush()

	done := FindDone{SearchID: st.searchID, Truncated: st.truncated, Canceled: st.canceled, Total: st.total}
	if walkErr != nil {
		done.Error = walkErr.Error()
	}
	st.s.emit("find:done", done)
}

func (st *findState) walkDir(root string, nameMatcher nameMatcher, contentNeedle string) error {
	return filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if st.ctx.Err() != nil {
			st.canceled = true
			return fs.SkipAll
		}
		if err != nil {
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if p == root {
			return nil
		}

		info, ierr := d.Info()
		if ierr != nil {
			return nil
		}

		if !st.matchesFilters(info) {
			if d.IsDir() && !st.req.Recursive {
				return fs.SkipDir
			}
			return nil
		}

		matched := nameMatcher.match(d.Name())
		if matched && contentNeedle != "" {
			matched = !d.IsDir() && fileContainsText(st.ctx, p, contentNeedle, st.req.CaseSensitive)
		}

		if matched {
			if !st.addEntry(FoundEntry{Path: p, Entry: vfs.EntryFrom(p, info)}) {
				return fs.SkipAll
			}
		}

		if st.req.SearchArchives && !d.IsDir() && vfs.IsEnterableName(d.Name()) {
			if aerr := st.walkArchive(p, nameMatcher, contentNeedle); aerr != nil {
				// silently skip unreadable archives
			}
		}

		if d.IsDir() && !st.req.Recursive {
			return fs.SkipDir
		}
		return nil
	})
}

func (st *findState) walkArchive(archivePath string, nameMatcher nameMatcher, contentNeedle string) error {
	fsys, err := vfs.FileSystemFor(st.ctx, archivePath)
	if err != nil {
		return err
	}
	return fs.WalkDir(fsys, ".", func(innerPath string, d fs.DirEntry, err error) error {
		if st.ctx.Err() != nil {
			st.canceled = true
			return fs.SkipAll
		}
		if err != nil {
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if innerPath == "." {
			return nil
		}

		info, ierr := d.Info()
		if ierr != nil {
			return nil
		}

		if !st.matchesFilters(info) {
			return nil
		}

		matched := nameMatcher.match(d.Name())
		if matched && contentNeedle != "" {
			if !d.IsDir() {
				f, ferr := fsys.Open(innerPath)
				if ferr == nil {
					matched = readerContainsText(st.ctx, f, contentNeedle, st.req.CaseSensitive)
					f.Close()
				} else {
					matched = false
				}
			} else {
				matched = false
			}
		}

		if matched {
			virtualPath := filepath.Join(archivePath, filepath.FromSlash(innerPath))
			if !st.addEntry(FoundEntry{Path: virtualPath, Entry: entryFromArchiveInfo(d.Name(), info)}) {
				return fs.SkipAll
			}
		}
		return nil
	})
}

func (st *findState) matchesFilters(info fs.FileInfo) bool {
	if info == nil {
		return false
	}
	if !info.IsDir() {
		if st.req.MinSize > 0 && info.Size() < st.req.MinSize {
			return false
		}
		if st.req.MaxSize >= 0 && info.Size() > st.req.MaxSize {
			return false
		}
	}
	mt := info.ModTime().UnixMilli()
	if st.req.MinDate > 0 && mt < st.req.MinDate {
		return false
	}
	if st.req.MaxDate > 0 && mt > st.req.MaxDate {
		return false
	}
	return true
}

func (st *findState) addEntry(entry FoundEntry) bool {
	if st.req.Limit > 0 && st.total >= st.req.Limit {
		st.truncated = true
		return false
	}
	st.batch = append(st.batch, entry)
	st.total++
	if len(st.batch) >= findBatchSize || time.Since(st.lastFlush) >= findFlushInterval {
		st.flush()
	}
	return true
}

func (st *findState) flush() {
	if len(st.batch) == 0 {
		return
	}
	st.s.emit("find:results", FindBatch{SearchID: st.searchID, Entries: st.batch})
	st.batch = make([]FoundEntry, 0, findBatchSize)
	st.lastFlush = time.Now()
}

type nameMatcher interface {
	match(name string) bool
}

type globMatcher struct {
	patterns      []string
	caseSensitive bool
}

func (m *globMatcher) match(name string) bool {
	return matchAny(m.patterns, name, m.caseSensitive)
}

type regexMatcher struct {
	re *regexp.Regexp
}

func (m *regexMatcher) match(name string) bool {
	return m.re.MatchString(name)
}

func newNameMatcher(req FindRequest) nameMatcher {
	if req.Regex {
		pat := req.Mask
		if pat == "" {
			pat = ".*"
		}
		if !req.CaseSensitive {
			pat = "(?i:" + pat + ")"
		}
		if re, err := regexp.Compile(pat); err == nil {
			return &regexMatcher{re: re}
		}
		// fall back to literal match
		return &regexMatcher{re: regexp.MustCompile(regexp.QuoteMeta(pat))}
	}
	return &globMatcher{patterns: parseMask(req.Mask), caseSensitive: req.CaseSensitive}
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

// fileContainsText reports whether the file at path contains needle.
func fileContainsText(ctx context.Context, path, needle string, caseSensitive bool) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	return readerContainsText(ctx, f, needle, caseSensitive)
}

// readerContainsText reports whether r contains needle.
func readerContainsText(ctx context.Context, r io.Reader, needle string, caseSensitive bool) bool {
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
		n, rerr := r.Read(buf[carry:])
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

func entryFromArchiveInfo(name string, info fs.FileInfo) vfs.Entry {
	return vfs.Entry{
		Name:      name,
		Size:      info.Size(),
		Mode:      info.Mode().String(),
		ModTime:   info.ModTime().UnixMilli(),
		IsDir:     info.IsDir(),
		IsArchive: false,
		IsSymlink: false,
		Real:      false,
		Ext:       strings.ToLower(strings.TrimPrefix(filepath.Ext(name), ".")),
	}
}
