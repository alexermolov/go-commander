package services

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go-commander/internal/fsops"
	"go-commander/internal/remote"
	"go-commander/internal/vfs"
)

// FS is the bound service exposing file system browsing.
type FS struct {
	service

	mu       sync.Mutex
	searches map[string]context.CancelFunc
	watcher  *dirWatcher
	// tempDirs tracks directories extracted from archives for OpenWith and
	// ContextMenu so they can be removed when the app shuts down.
	tempDirs []string

	// pwMu guards pwPending: password prompts awaiting the user's answer.
	pwMu      sync.Mutex
	pwPending map[string]chan string
	pwSeq     atomic.Int64
}

// startup stores the Wails context, starts the directory watcher and installs
// the archive-password prompt into the vfs layer.
func (s *FS) startup(ctx context.Context) {
	s.service.startup(ctx)
	s.pwPending = make(map[string]chan string)
	vfs.AskPassword = s.askPassword
	s.watcher = newDirWatcher(func(dir string) {
		s.emit("fs:changed", FsChangedEvent{Dir: dir})
	})
}

// close stops the directory watcher, removes archive files extracted during
// the session and the temp copies of nested archives, if any.
func (s *FS) close() {
	if s.watcher != nil {
		s.watcher.close()
	}
	vfs.CloseNestedCache()
	s.mu.Lock()
	dirs := s.tempDirs
	s.tempDirs = nil
	s.mu.Unlock()
	for _, dir := range dirs {
		_ = os.RemoveAll(dir)
	}
}

// Watch updates the set of directories watched for external changes. Changes
// are reported to the frontend through the debounced "fs:changed" event so
// panels can refresh themselves without a manual F2. An empty list clears all
// watches.
func (s *FS) Watch(paths []string) string {
	if s.watcher == nil {
		return ""
	}
	s.watcher.set(paths)
	return ""
}

// PasswordPromptEvent is emitted when a password-protected archive (7z, rar)
// needs a password to continue reading.
type PasswordPromptEvent struct {
	ID   string `json:"id"`
	Name string `json:"name"` // archive file name to show in the prompt
}

// askPassword prompts the user for an archive password through the
// "fs:password" event and blocks until the answer arrives through
// ResolvePassword. An empty answer means the user cancelled the prompt.
// It is installed into the vfs layer at startup.
func (s *FS) askPassword(ctx context.Context, realPath string) (string, bool) {
	if s.ctx == nil {
		return "", false
	}
	id := fmt.Sprintf("pw-%d-%d", s.pwSeq.Add(1), time.Now().UnixNano())
	ch := make(chan string, 1)
	s.pwMu.Lock()
	if s.pwPending == nil {
		s.pwPending = make(map[string]chan string)
	}
	s.pwPending[id] = ch
	s.pwMu.Unlock()
	defer func() {
		s.pwMu.Lock()
		delete(s.pwPending, id)
		s.pwMu.Unlock()
	}()
	s.emit("fs:password", PasswordPromptEvent{ID: id, Name: filepath.Base(realPath)})
	select {
	case pw := <-ch:
		if pw == "" {
			return "", false
		}
		return pw, true
	case <-ctx.Done():
		return "", false
	}
}

// ResolvePassword delivers the password entered by the user for a pending
// prompt; an empty password cancels it. It reports whether a pending prompt
// was waiting.
func (s *FS) ResolvePassword(id, password string) bool {
	s.pwMu.Lock()
	ch, ok := s.pwPending[id]
	s.pwMu.Unlock()
	if !ok {
		return false
	}
	select {
	case ch <- password:
		return true
	default:
		return false
	}
}

// ListResult is returned by List.
type ListResult struct {
	Path    string      `json:"path"`
	Entries []vfs.Entry `json:"entries"`
	Error   string      `json:"error,omitempty"`
}

// List lists a directory (real or inside an archive). Hidden and system
// entries are included only when showHidden is true.
func (s *FS) List(vpath string, showHidden bool) ListResult {
	entries, err := vfs.ListDir(s.context(), vpath, showHidden)
	res := ListResult{Path: vpath, Entries: entries}
	if err != nil {
		res.Error = err.Error()
		res.Entries = []vfs.Entry{}
	}
	return res
}

// SizeResult is the total size and object counts of one or more paths.
type SizeResult struct {
	Size    int64  `json:"size"`
	Files   int64  `json:"files"`
	Folders int64  `json:"folders"`
	Paths   int64  `json:"paths"`
	Error   string `json:"error,omitempty"`
}

// Size computes the recursive size of each path and sums the result. It powers
// the Space/Ctrl+L "calculate occupied space" action and mirrors what the
// properties dialog reports.
func (s *FS) Size(paths []string) SizeResult {
	var out SizeResult
	for _, p := range paths {
		info := s.Stat(p)
		if info.Error != "" {
			if out.Error == "" {
				out.Error = info.Error
			}
			continue
		}
		out.Size += info.Size
		out.Files += info.Files
		out.Folders += info.Folders
		out.Paths++
	}
	return out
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

// Drives lists available volumes. Connected MTP (Android) devices and saved
// network locations are appended as pseudo-drives so panels can navigate to
// them like any other root.
func (s *FS) Drives() []fsops.Drive {
	drives := fsops.Drives()
	for _, dev := range remote.MTPDevices() {
		drives = append(drives, fsops.Drive{
			Path:  dev.Path,
			Label: dev.Name,
			Kind:  "mtp",
		})
	}
	for _, loc := range remote.Default().Locations() {
		drives = append(drives, fsops.Drive{
			Path:  loc.InitialPath(),
			Label: loc.Label(),
			Kind:  "remote",
		})
	}
	return drives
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
// archives or downloading them from network locations into a temporary
// directory when needed. The extracted copy is kept for the lifetime of the
// session and removed on shutdown, so an application launched on it can read
// it for as long as Commander is running (a fixed TTL could delete it out from
// under a long-running external app).
func (s *FS) materialize(vpath string) (string, error) {
	if !vfs.IsVirtual(vpath) && !vfs.IsRemote(vpath) {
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
	s.mu.Lock()
	s.tempDirs = append(s.tempDirs, dir)
	s.mu.Unlock()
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
	return target, nil
}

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

// PathInfo describes a file or folder for the properties dialog.
type PathInfo struct {
	Path       string `json:"path"`
	Name       string `json:"name"`
	IsDir      bool   `json:"isDir"`
	IsSymlink  bool   `json:"isSymlink"`
	IsArchive  bool   `json:"isArchive"`
	Virtual    bool   `json:"virtual"`
	Size       int64  `json:"size"` // recursive for directories
	Files      int64  `json:"files"`
	Folders    int64  `json:"folders"`
	ModTime    int64  `json:"modTime"` // unix millis
	Mode       string `json:"mode"`
	Attributes string `json:"attributes,omitempty"`
	Ext        string `json:"ext"`
	Error      string `json:"error,omitempty"`
}

// Stat returns detailed information about a path, including the recursive size
// and entry counts of directories. Paths inside archives report sizes from the
// archive index and have no Windows attributes.
func (s *FS) Stat(vpath string) PathInfo {
	if vfs.IsRemote(vpath) {
		return s.statRemote(vpath)
	}
	info := PathInfo{
		Path:    vpath,
		Virtual: vfs.IsVirtual(vpath),
		Name:    filepath.Base(strings.TrimRight(vpath, `/\\`)),
	}
	realPath, _, isReal := vfs.Resolve(vpath)
	if isReal {
		s.fillReal(&info, realPath)
	} else {
		s.fillVirtual(&info, vpath)
	}
	if info.Name == "" || info.Name == "." {
		info.Name = realPath
	}
	info.IsArchive = !info.IsDir && vfs.IsEnterableName(info.Name)
	return info
}

// statRemote builds PathInfo for a network location path through the vfs
// layer. Directory sizes and counts are computed by recursive listing (there
// is no cheap recursive stat over the wire).
func (s *FS) statRemote(vpath string) PathInfo {
	info := PathInfo{
		Path: vpath,
		Name: vfs.Base(vpath),
	}
	st, err := vfs.StatInfo(s.context(), vpath)
	if err != nil {
		info.Error = err.Error()
		return info
	}
	info.IsDir = st.IsDir()
	info.ModTime = st.ModTime().UnixMilli()
	info.Mode = st.Mode().String()
	info.Ext = strings.ToLower(strings.TrimPrefix(path.Ext(st.Name()), "."))
	if !st.IsDir() {
		info.Size = st.Size()
		info.Files = 1
		// Remote archives are not enterable (the vfs layer reports a clear
		// error), so they are not flagged as archives.
		return info
	}
	s.fillRemoteTree(&info, vpath)
	return info
}

// fillRemoteTree adds recursive size and entry counts to info by walking a
// remote directory tree. Read errors are recorded but do not stop the walk.
func (s *FS) fillRemoteTree(info *PathInfo, vpath string) {
	ctx := s.context()
	entries, err := vfs.ListDir(ctx, vpath, true)
	if err != nil {
		if info.Error == "" {
			info.Error = err.Error()
		}
		return
	}
	for _, e := range entries {
		if e.IsDir {
			info.Folders++
			s.fillRemoteTree(info, vfs.Join(vpath, e.Name))
			continue
		}
		info.Files++
		info.Size += e.Size
	}
}

func (s *FS) fillReal(info *PathInfo, realPath string) {
	lst, err := os.Lstat(realPath)
	if err != nil {
		info.Error = err.Error()
		return
	}
	info.IsSymlink = lst.Mode()&os.ModeSymlink != 0
	st := lst
	if info.IsSymlink {
		if target, terr := os.Stat(realPath); terr == nil {
			st = target
		}
	}
	info.IsDir = st.IsDir()
	info.ModTime = st.ModTime().UnixMilli()
	info.Mode = st.Mode().String()
	info.Ext = strings.ToLower(strings.TrimPrefix(filepath.Ext(realPath), "."))
	info.Attributes = vfs.Attributes(realPath)
	if !st.IsDir() {
		info.Size = st.Size()
		info.Files = 1
		return
	}
	// Walk a resolved root so a symlinked folder still contributes its contents.
	walkRoot := realPath
	if info.IsSymlink {
		if resolved, rerr := filepath.EvalSymlinks(realPath); rerr == nil {
			walkRoot = resolved
		}
	}
	walkErr := filepath.WalkDir(walkRoot, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if p == walkRoot {
			return nil
		}
		if d.IsDir() {
			info.Folders++
			return nil
		}
		if fi, ierr := d.Info(); ierr == nil {
			info.Files++
			info.Size += fi.Size()
		}
		return nil
	})
	if walkErr != nil && info.Error == "" {
		info.Error = walkErr.Error()
	}
}

func (s *FS) fillVirtual(info *PathInfo, vpath string) {
	// Enter the final component when it names an archive and the path ends
	// with a separator (stat'ing an archive root as a directory).
	enterRoot := strings.HasSuffix(vpath, "/") || strings.HasSuffix(vpath, `\`)
	fsys, root, err := vfs.OpenVirtual(s.context(), vpath, enterRoot)
	if err != nil {
		info.Error = err.Error()
		return
	}
	st, err := fs.Stat(fsys, root)
	if err != nil {
		info.Error = err.Error()
		return
	}
	info.IsDir = st.IsDir()
	info.ModTime = st.ModTime().UnixMilli()
	info.Mode = st.Mode().String()
	info.Ext = strings.ToLower(strings.TrimPrefix(path.Ext(root), "."))
	if !st.IsDir() {
		info.Size = st.Size()
		info.Files = 1
		return
	}
	walkErr := fs.WalkDir(fsys, root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if p == root {
			return nil
		}
		if d.IsDir() {
			info.Folders++
			return nil
		}
		if fi, ierr := d.Info(); ierr == nil {
			info.Files++
			info.Size += fi.Size()
		}
		return nil
	})
	if walkErr != nil && info.Error == "" {
		info.Error = walkErr.Error()
	}
}
