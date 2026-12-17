package services

import (
	"bufio"
	"encoding/base64"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"

	"go-commander/internal/fsops"
	"go-commander/internal/textview"
	"go-commander/internal/vfs"
)

// Viewer is the bound service backing the built-in file viewer/editor.
type Viewer struct {
	service

	// mgr runs archive edits when saving into an archive.
	mgr *fsops.Manager
}

// NewViewer creates the viewer service with an operations manager for saving
// into archives (progress events are emitted like any other operation).
func NewViewer() *Viewer {
	v := &Viewer{}
	v.mgr = fsops.NewManager(func(p fsops.Progress) {
		v.emit("op:progress", p)
	})
	return v
}

// ReadRequest describes a viewer read request.
type ReadRequest struct {
	Path  string `json:"path"`
	Limit int64  `json:"limit"`
}

// Read loads file content with encoding detection. Images and PDFs are returned
// as base64 data URLs so the viewer can render them; this also works for files
// that live inside archives.
func (s *Viewer) Read(req ReadRequest) (textview.Result, error) {
	rc, info, err := vfs.OpenFile(s.context(), req.Path)
	if err != nil {
		return textview.Result{}, err
	}
	defer rc.Close()

	// The probe must be large enough for SVG detection, which scans up to
	// 1024 bytes past a possible XML prologue.
	br := bufio.NewReaderSize(rc, 1024)
	probe, _ := br.Peek(1024)
	if mime, ok := textview.SniffImage(probe); ok {
		return readImage(br, info, mime)
	}
	if textview.SniffPDF(probe) {
		return readDocument(br, info, "application/pdf")
	}

	res, err := textview.Read(br, info.Size(), req.Limit)
	if err != nil {
		return textview.Result{}, err
	}
	return *res, nil
}

// imageInlineLimit caps how large an image may be to be sent to the viewer as a
// data URL. Larger images are reported without content so the UI can offer to
// open them with the system application instead.
const imageInlineLimit = 64 << 20 // 64 MiB

// documentInlineLimit caps documents (PDF) streamed to the viewer as a data
// URL. Base64 inflates the payload by ~33%, so this stays well below the image
// cap; larger documents are reported without content for external opening.
const documentInlineLimit = 50 << 20 // 50 MiB

func readImage(r io.Reader, info fs.FileInfo, mime string) (textview.Result, error) {
	res := textview.Result{Kind: "image", Mime: mime, Size: info.Size()}
	if info.Size() > imageInlineLimit {
		res.Truncated = true
		return res, nil
	}
	data, err := io.ReadAll(io.LimitReader(r, imageInlineLimit+1))
	if err != nil {
		return textview.Result{}, err
	}
	res.Content = "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)
	return res, nil
}

func readDocument(r io.Reader, info fs.FileInfo, mime string) (textview.Result, error) {
	res := textview.Result{Kind: "pdf", Mime: mime, Size: info.Size()}
	if info.Size() > documentInlineLimit {
		res.Truncated = true
		return res, nil
	}
	data, err := io.ReadAll(io.LimitReader(r, documentInlineLimit+1))
	if err != nil {
		return textview.Result{}, err
	}
	res.Content = "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)
	return res, nil
}

// Write saves content to a real file, to a file inside an editable archive
// (zip and the tar family; the archive is rewritten with the entry replaced)
// or to a network location. Missing parent directories are created so "Save
// as" can target a new location.
func (s *Viewer) Write(vpath, content string) string {
	if vfs.IsVirtual(vpath) {
		return s.writeVirtual(vpath, []byte(content))
	}
	if vfs.IsRemote(vpath) {
		return s.writeRemote(vpath, []byte(content))
	}
	if err := os.MkdirAll(filepath.Dir(vpath), 0o755); err != nil {
		return err.Error()
	}
	if err := os.WriteFile(vpath, []byte(content), 0o644); err != nil {
		return err.Error()
	}
	return ""
}

// writeVirtual saves content into a file inside an archive by rewriting the
// archive with the entry replaced (creating it when missing). Editing nested
// archives and read-only formats (7z, rar) fails with a descriptive error.
func (s *Viewer) writeVirtual(vpath string, content []byte) string {
	archive, inner, err := vfs.EditTarget(vpath)
	if err != nil {
		return err.Error()
	}
	if inner == "" {
		return "cannot write to the archive root"
	}
	dir, err := os.MkdirTemp("", "go-commander-save-")
	if err != nil {
		return err.Error()
	}
	defer os.RemoveAll(dir)
	// The temp file keeps the target's name so the add lands on the entry.
	tmp := filepath.Join(dir, filepath.Base(inner))
	if err := os.WriteFile(tmp, content, 0o644); err != nil {
		return err.Error()
	}
	if err := s.mgr.ArchiveEdit(fsops.ArchiveEditRequest{
		OpID:    "viewer-save",
		Archive: archive,
		Adds:    []fsops.ArchiveAdd{{Source: tmp, DestDir: path.Dir(inner)}},
		Mode:    "overwrite",
	}); err != nil {
		return err.Error()
	}
	return ""
}

// writeRemote saves content to a path on a network location through the vfs
// layer, creating missing parent directories first.
func (s *Viewer) writeRemote(vpath string, content []byte) string {
	ctx := s.context()
	if dir := vfs.Parent(vpath); dir != "" {
		if err := vfs.Mkdir(ctx, dir); err != nil {
			return err.Error()
		}
	}
	wc, err := vfs.Create(ctx, vpath, int64(len(content)))
	if err != nil {
		return err.Error()
	}
	if _, err := wc.Write(content); err != nil {
		wc.Close()
		return err.Error()
	}
	if err := wc.Close(); err != nil {
		return err.Error()
	}
	return ""
}

// SaveCopy copies the raw bytes of srcPath (which may live inside an archive
// or on a network location) to a real or remote destination file. It backs the
// viewer's "Save copy" / "Save as" actions, letting archive entries be
// exported to disk instead of only being opened through a short-lived
// temporary file.
func (s *Viewer) SaveCopy(srcPath, destPath string) string {
	if vfs.IsVirtual(destPath) {
		return fsops.ErrVirtual.Error()
	}
	ctx := s.context()
	rc, info, err := vfs.OpenFile(ctx, srcPath)
	if err != nil {
		return err.Error()
	}
	defer rc.Close()

	size := int64(-1)
	if info != nil {
		size = info.Size()
	}
	if vfs.IsRemote(destPath) {
		if dir := vfs.Parent(destPath); dir != "" {
			if err := vfs.Mkdir(ctx, dir); err != nil {
				return err.Error()
			}
		}
		wc, err := vfs.Create(ctx, destPath, size)
		if err != nil {
			return err.Error()
		}
		if _, err := io.Copy(wc, rc); err != nil {
			wc.Close()
			return err.Error()
		}
		if err := wc.Close(); err != nil {
			return err.Error()
		}
		return ""
	}
	if err := os.MkdirAll(filepath.Dir(destPath), 0o755); err != nil {
		return err.Error()
	}
	out, err := os.Create(destPath)
	if err != nil {
		return err.Error()
	}
	if _, err := io.Copy(out, rc); err != nil {
		out.Close()
		return err.Error()
	}
	if err := out.Close(); err != nil {
		return err.Error()
	}
	return ""
}
