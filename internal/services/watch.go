package services

import (
	"go-commander/internal/vfs"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
)

// watchDebounce collapses a burst of file system events (a copy or extraction
// creates many files in quick succession) into a single change report per
// directory, so panels refresh once instead of on every event.
const watchDebounce = 300 * time.Millisecond

// FsChangedEvent is emitted through the "fs:changed" event when the contents of
// a watched directory change on disk.
type FsChangedEvent struct {
	Dir string `json:"dir"`
}

// dirWatcher keeps fsnotify watches on a set of directories and reports their
// changes through onDir, debounced per directory.
type dirWatcher struct {
	onDir func(dir string)

	mu      sync.Mutex
	w       *fsnotify.Watcher
	watched map[string]string      // normalized path -> actual watched path
	timers  map[string]*time.Timer // normalized path -> pending report
	closed  bool
}

// newDirWatcher starts a watcher that reports changes via onDir. If the
// underlying fsnotify watcher cannot be created, the returned watcher silently
// ignores every Set call.
func newDirWatcher(onDir func(dir string)) *dirWatcher {
	dw := &dirWatcher{
		onDir:   onDir,
		watched: make(map[string]string),
		timers:  make(map[string]*time.Timer),
	}
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return dw
	}
	dw.w = w
	go dw.loop()
	return dw
}

func (dw *dirWatcher) loop() {
	for {
		select {
		case ev, ok := <-dw.w.Events:
			if !ok {
				return
			}
			dw.schedule(ev.Name)
		case _, ok := <-dw.w.Errors:
			if !ok {
				return
			}
			// Watch errors are non-fatal: the next Set re-establishes watches.
		}
	}
}

// schedule records a change under the watched directory that contains name and
// (re)arms its debounce timer.
func (dw *dirWatcher) schedule(name string) {
	key := normalizeWatchPath(filepath.Dir(name))
	dw.mu.Lock()
	defer dw.mu.Unlock()
	if dw.closed {
		return
	}
	actual, ok := dw.watched[key]
	if !ok {
		return
	}
	if t := dw.timers[key]; t != nil {
		t.Reset(watchDebounce)
		return
	}
	dw.timers[key] = time.AfterFunc(watchDebounce, func() { dw.fire(key, actual) })
}

// fire reports a directory once its debounce timer elapses, unless the watch
// was removed or the watcher closed in the meantime.
func (dw *dirWatcher) fire(key, dir string) {
	dw.mu.Lock()
	if dw.closed {
		dw.mu.Unlock()
		return
	}
	delete(dw.timers, key)
	_, still := dw.watched[key]
	dw.mu.Unlock()
	if still {
		dw.onDir(dir)
	}
}

// set replaces the watched set with the given directories. Directories that no
// longer exist (or are not directories) are ignored.
func (dw *dirWatcher) set(paths []string) {
	if dw.w == nil {
		return
	}
	dw.mu.Lock()
	defer dw.mu.Unlock()
	if dw.closed {
		return
	}

	want := make(map[string]string, len(paths))
	for _, p := range paths {
		if p == "" {
			continue
		}
		// Network locations have no OS-level change notification; panels
		// refresh them manually (F2).
		if vfs.IsRemote(p) {
			continue
		}
		clean := filepath.Clean(p)
		if st, err := os.Stat(clean); err != nil || !st.IsDir() {
			continue
		}
		want[normalizeWatchPath(clean)] = clean
	}

	for key, actual := range dw.watched {
		if _, keep := want[key]; keep {
			continue
		}
		_ = dw.w.Remove(actual)
		if t := dw.timers[key]; t != nil {
			t.Stop()
		}
		delete(dw.timers, key)
		delete(dw.watched, key)
	}

	for key, actual := range want {
		if _, ok := dw.watched[key]; ok {
			continue
		}
		if err := dw.w.Add(actual); err != nil {
			continue
		}
		dw.watched[key] = actual
	}
}

// close stops the watcher and releases all resources.
func (dw *dirWatcher) close() {
	dw.mu.Lock()
	if dw.closed || dw.w == nil {
		dw.mu.Unlock()
		return
	}
	dw.closed = true
	timers := dw.timers
	dw.timers = nil
	w := dw.w
	dw.mu.Unlock()

	for _, t := range timers {
		if t != nil {
			t.Stop()
		}
	}
	_ = w.Close()
}

// normalizeWatchPath returns a case- and separator-insensitive key for
// comparing real paths, so a directory reported by fsnotify matches the one the
// frontend requested regardless of casing or trailing separators.
func normalizeWatchPath(p string) string {
	p = filepath.Clean(p)
	if goruntime.GOOS == "windows" {
		p = strings.ToLower(p)
	}
	return p
}
