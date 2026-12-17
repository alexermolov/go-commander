package services

import (
	"context"
	"errors"
	"sync"

	"go-commander/internal/fsops"
)

// Ops is the bound service running file operations.
type Ops struct {
	service

	mgr *fsops.Manager

	mu      sync.Mutex
	pending map[string]chan string // opID -> channel awaiting a delete decision
}

// NewOps creates the operations service.
func NewOps() *Ops {
	o := &Ops{pending: make(map[string]chan string)}
	o.mgr = fsops.NewManager(func(p fsops.Progress) {
		o.emit("op:progress", p)
	})
	return o
}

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
	Ok       bool     `json:"ok"`
	Conflict string   `json:"conflict,omitempty"`
	Error    string   `json:"error,omitempty"`
	Canceled bool     `json:"canceled"`
	Skipped  []string `json:"skipped,omitempty"`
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

// Delete removes the given paths. When a path cannot be removed (for example
// it is locked), the UI is asked whether to skip it via the "op:deleteError"
// event and Ops.ResolveDeleteError.
func (s *Ops) Delete(req DeleteRequest) OpResult {
	skipped, err := s.mgr.Delete(fsops.DeleteRequest{
		OpID:    req.OpID,
		Paths:   req.Paths,
		Recycle: req.Recycle,
		OnError: func(ctx context.Context, path string, err error) fsops.DeleteChoice {
			return s.promptDeleteError(ctx, req.OpID, path, err)
		},
	})
	res := resultFromErr(err)
	res.Skipped = skipped
	return res
}

// DeleteErrorEvent is emitted when a path cannot be removed during a delete.
type DeleteErrorEvent struct {
	OpID  string `json:"opId"`
	Path  string `json:"path"`
	Error string `json:"error"`
}

// promptDeleteError emits a delete-error event and blocks until the frontend
// responds through ResolveDeleteError. It aborts when there is no UI or the
// operation is cancelled.
func (s *Ops) promptDeleteError(ctx context.Context, opID, path string, err error) fsops.DeleteChoice {
	if s.ctx == nil || opID == "" {
		return fsops.DeleteAbort
	}
	ch := make(chan string, 1)
	s.mu.Lock()
	s.pending[opID] = ch
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.pending, opID)
		s.mu.Unlock()
	}()
	s.emit("op:deleteError", DeleteErrorEvent{
		OpID:  opID,
		Path:  path,
		Error: err.Error(),
	})
	select {
	case choice := <-ch:
		switch choice {
		case "skip":
			return fsops.DeleteSkip
		case "skipall":
			return fsops.DeleteSkipAll
		default:
			return fsops.DeleteAbort
		}
	case <-ctx.Done():
		return fsops.DeleteAbort
	}
}

// ResolveDeleteError delivers the user's decision for a running delete. choice
// is "skip", "skipall" or "cancel". It reports whether a pending prompt was
// waiting.
func (s *Ops) ResolveDeleteError(opID, choice string) bool {
	s.mu.Lock()
	ch, ok := s.pending[opID]
	s.mu.Unlock()
	if !ok {
		return false
	}
	select {
	case ch <- choice:
		return true
	default:
		return false
	}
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

// ExtractRequest describes an archive-extraction request.
type ExtractRequest struct {
	OpID    string   `json:"opId"`
	Sources []string `json:"sources"`
	DestDir string   `json:"destDir"`
	Mode    string   `json:"mode"`   // "ask" | "overwrite" | "skip"
	Folder  bool     `json:"folder"` // wrap contents in a folder named after the archive
}

// Extract unpacks archives into a destination directory.
func (s *Ops) Extract(req ExtractRequest) OpResult {
	return resultFromErr(s.mgr.Extract(fsops.ExtractRequest{
		OpID:    req.OpID,
		Sources: req.Sources,
		DestDir: req.DestDir,
		Mode:    req.Mode,
		Folder:  req.Folder,
	}))
}
