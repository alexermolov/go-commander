package services

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"

	"go-commander/internal/fsops"
	"go-commander/internal/vfs"
)

// FS is the bound service exposing file system browsing.
type FS struct {
	service

	mu       sync.Mutex
	searches map[string]context.CancelFunc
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
