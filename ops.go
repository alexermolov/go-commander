package main

import (
	"context"
	"errors"

	"go-commander/internal/fsops"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// Ops is the bound service running file operations.
type Ops struct {
	ctx context.Context
	mgr *fsops.Manager
}

// NewOps creates the operations service.
func NewOps() *Ops {
	o := &Ops{}
	o.mgr = fsops.NewManager(func(p fsops.Progress) {
		if o.ctx != nil {
			runtime.EventsEmit(o.ctx, "op:progress", p)
		}
	})
	return o
}

func (s *Ops) startup(ctx context.Context) { s.ctx = ctx }

// RunRequest describes a copy or move request.
type RunRequest struct {
	OpID    string   `json:"opId"`
	Op      string   `json:"op"` // "copy" | "move"
	Sources []string `json:"sources"`
	DestDir string   `json:"destDir"`
	Mode    string   `json:"mode"` // "ask" | "overwrite" | "skip"
}

// OpResult is the result of any operation.
type OpResult struct {
	Ok       bool   `json:"ok"`
	Conflict string `json:"conflict,omitempty"`
	Error    string `json:"error,omitempty"`
	Canceled bool   `json:"canceled"`
}

func resultFromErr(err error) OpResult {
	if err == nil {
		return OpResult{Ok: true}
	}
	var conflict *fsops.ConflictError
	if errors.As(err, &conflict) {
		return OpResult{Conflict: conflict.Path}
	}
	if errors.Is(err, context.Canceled) {
		return OpResult{Canceled: true}
	}
	return OpResult{Error: err.Error()}
}

// Run executes a copy or move operation.
func (s *Ops) Run(req RunRequest) OpResult {
	err := s.mgr.Run(fsops.CopyOptions{
		OpID:    req.OpID,
		Op:      req.Op,
		Sources: req.Sources,
		DestDir: req.DestDir,
		Mode:    req.Mode,
	})
	return resultFromErr(err)
}

// Cancel cancels a running operation.
func (s *Ops) Cancel(opID string) bool {
	return s.mgr.Cancel(opID)
}

// DeleteRequest describes a delete request.
type DeleteRequest struct {
	OpID    string   `json:"opId"`
	Paths   []string `json:"paths"`
	Recycle bool     `json:"recycle"`
}

// Delete removes the given paths.
func (s *Ops) Delete(req DeleteRequest) OpResult {
	return resultFromErr(s.mgr.Delete(fsops.DeleteRequest{
		OpID:    req.OpID,
		Paths:   req.Paths,
		Recycle: req.Recycle,
	}))
}

// Mkdir creates a directory.
func (s *Ops) Mkdir(path string) OpResult {
	return resultFromErr(s.mgr.Mkdir(path))
}

// Rename renames a path.
func (s *Ops) Rename(oldPath, newPath string) OpResult {
	return resultFromErr(s.mgr.Rename(oldPath, newPath))
}

// RenamePair maps an existing path to its new name.
type RenamePair struct {
	Old string `json:"old"`
	New string `json:"new"`
}

// RenameBatch renames several paths as a single validated operation.
func (s *Ops) RenameBatch(pairs []RenamePair) OpResult {
	ps := make([]fsops.RenamePair, 0, len(pairs))
	for _, p := range pairs {
		ps = append(ps, fsops.RenamePair{Old: p.Old, New: p.New})
	}
	return resultFromErr(s.mgr.RenameBatch(ps))
}

// ArchiveRequest describes an archive-creation request.
type ArchiveRequest struct {
	OpID     string   `json:"opId"`
	Sources  []string `json:"sources"`
	DestPath string   `json:"destPath"`
	Mode     string   `json:"mode"` // "ask" | "overwrite"
}

// Archive packs the given sources into a new archive file.
func (s *Ops) Archive(req ArchiveRequest) OpResult {
	return resultFromErr(s.mgr.Archive(fsops.ArchiveRequest{
		OpID:     req.OpID,
		Sources:  req.Sources,
		DestPath: req.DestPath,
		Mode:     req.Mode,
	}))
}
