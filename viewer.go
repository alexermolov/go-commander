package main

import (
	"context"
	"os"

	"go-commander/internal/fsops"
	"go-commander/internal/textview"
	"go-commander/internal/vfs"
)

// Viewer is the bound service backing the built-in file viewer/editor.
type Viewer struct {
	ctx context.Context
}

func (s *Viewer) startup(ctx context.Context) { s.ctx = ctx }

func (s *Viewer) context() context.Context {
	if s.ctx != nil {
		return s.ctx
	}
	return context.Background()
}

// ReadRequest describes a viewer read request.
type ReadRequest struct {
	Path  string `json:"path"`
	Limit int64  `json:"limit"`
}

// Read loads file content with encoding detection.
func (s *Viewer) Read(req ReadRequest) (textview.Result, error) {
	rc, info, err := vfs.OpenFile(s.context(), req.Path)
	if err != nil {
		return textview.Result{}, err
	}
	defer rc.Close()
	res, err := textview.Read(rc, info.Size(), req.Limit)
	if err != nil {
		return textview.Result{}, err
	}
	return *res, nil
}

// Write saves content to a real file (editing is not supported inside
// archives).
func (s *Viewer) Write(vpath, content string) string {
	if vfs.IsVirtual(vpath) {
		return fsops.ErrVirtual.Error()
	}
	if err := os.WriteFile(vpath, []byte(content), 0o644); err != nil {
		return err.Error()
	}
	return ""
}
