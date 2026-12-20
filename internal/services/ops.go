package services

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"time"

	"go-commander/internal/fsops"
)

// Ops is the bound service running file operations. Long operations are
// queued and run one at a time; the queue state is emitted as "op:queue"
// snapshots, while per-operation progress keeps arriving on "op:progress".
type Ops struct {
	service

	mgr *fsops.Manager

	mu      sync.Mutex
	pending map[string]chan string // opID -> channel awaiting an error decision
	// conflicts maps an opID to the channel awaiting a conflict decision.
	conflicts map[string]chan copyConflictResponse

	// The operation queue: entries run sequentially on a single worker.
	// Finished entries stay listed (with their result) until removed so the
	// UI can report what happened.
	queue    []*queuedEntry
	qRunning bool // a worker goroutine is alive
}

// NewOps creates the operations service.
func NewOps() *Ops {
	o := &Ops{
		pending:   make(map[string]chan string),
		conflicts: make(map[string]chan copyConflictResponse),
	}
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

// ----------------------------------------------------------- operation queue

// QueuedOp is one entry of the queue snapshot emitted to the UI. State is
// "queued", "running" or a finished state: "done", "error", "canceled" or
// "conflict" (an existing target stopped an archive operation; RetryOp can
// re-run it in overwrite mode).
type QueuedOp struct {
	OpID   string    `json:"opId"`
	Kind   string    `json:"kind"` // "copy" | "move" | "delete" | "extract" | "archive" | "archiveEdit"
	State  string    `json:"state"`
	Source string    `json:"source,omitempty"` // first source path, for display
	Dest   string    `json:"dest,omitempty"`   // destination path, for display
	Count  int       `json:"count"`            // number of involved paths
	Added  int64     `json:"added"`            // enqueue time, unix milliseconds
	Result *OpResult `json:"result,omitempty"` // set once finished
}

// queuedEntry is the internal queue record: the snapshot plus the executor.
type queuedEntry struct {
	q         QueuedOp
	run       func() OpResult // performs the operation (prompts included)
	mode      func(string)    // replaces the conflict mode (archive ops)
	retryable bool            // the operation can be retried after a conflict
}

// enqueue appends an entry and returns its queue position (1-based, 0 when it
// starts immediately).
func (s *Ops) enqueue(e *queuedEntry) int {
	s.mu.Lock()
	s.queue = append(s.queue, e)
	pending := 0
	for _, q := range s.queue {
		if q.q.State == "queued" {
			pending++
		}
	}
	start := !s.qRunning
	s.qRunning = true
	s.mu.Unlock()
	if start {
		go s.queueWorker()
	}
	s.emitQueue()
	return pending
}

// dequeueNext marks the next queued entry as running. It returns nil when the
// queue holds no pending work, shutting the worker down.
func (s *Ops) dequeueNext() *queuedEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, e := range s.queue {
		if e.q.State == "queued" {
			e.q.State = "running"
			return e
		}
	}
	s.qRunning = false
	return nil
}

// queueWorker runs queued entries sequentially until the queue drains.
func (s *Ops) queueWorker() {
	for {
		e := s.dequeueNext()
		if e == nil {
			return
		}
		s.emitQueue()
		res := e.run()
		s.mu.Lock()
		if res.Canceled {
			e.q.State = "canceled"
		} else if res.Conflict != "" {
			e.q.State = "conflict"
		} else if res.Error != "" {
			e.q.State = "error"
		} else {
			e.q.State = "done"
		}
		e.q.Result = &res
		s.mu.Unlock()
		s.emitQueue()
	}
}

// emitQueue sends the current queue snapshot to the UI.
func (s *Ops) emitQueue() {
	s.emit("op:queue", s.queueSnapshot())
}

// queueSnapshot copies the visible state of every queue entry.
func (s *Ops) queueSnapshot() []QueuedOp {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]QueuedOp, 0, len(s.queue))
	for _, e := range s.queue {
		out = append(out, e.q)
	}
	return out
}

// QueueState returns the current queue snapshot.
func (s *Ops) QueueState() []QueuedOp {
	return s.queueSnapshot()
}

// PauseOp suspends the running operation with the given id until ResumeOp.
func (s *Ops) PauseOp(opID string) bool {
	return s.mgr.Pause(opID)
}

// ResumeOp continues a paused operation.
func (s *Ops) ResumeOp(opID string) bool {
	return s.mgr.Resume(opID)
}

// CancelOp aborts the operation with the given id. A running operation is
// cancelled (its result reports the cancellation); a queued one is marked
// cancelled right away. Queue entries are never removed, so the UI keeps the
// record until it is dismissed.
func (s *Ops) CancelOp(opID string) bool {
	s.mu.Lock()
	var e *queuedEntry
	for _, q := range s.queue {
		if q.q.OpID == opID {
			e = q
			break
		}
	}
	if e != nil && e.q.State == "queued" {
		e.q.State = "canceled"
		res := OpResult{Canceled: true}
		e.q.Result = &res
		s.mu.Unlock()
		s.emitQueue()
		return true
	}
	s.mu.Unlock()
	return s.mgr.Cancel(opID)
}

// RetryOp re-runs an archive operation that stopped on an existing target,
// applying the given conflict mode ("overwrite"). It reports whether the
// operation was found and can be retried.
func (s *Ops) RetryOp(opID, mode string) bool {
	s.mu.Lock()
	var e *queuedEntry
	for _, q := range s.queue {
		if q.q.OpID == opID {
			e = q
			break
		}
	}
	if e == nil || !e.retryable || e.q.State != "conflict" {
		s.mu.Unlock()
		return false
	}
	e.mode(mode)
	e.q.State = "queued"
	e.q.Result = nil
	start := !s.qRunning
	s.qRunning = true
	s.mu.Unlock()
	if start {
		go s.queueWorker()
	}
	s.emitQueue()
	return true
}

// RemoveOp drops a finished entry from the queue. It reports whether the
// entry was found and finished.
func (s *Ops) RemoveOp(opID string) bool {
	s.mu.Lock()
	found := false
	kept := s.queue[:0]
	for _, q := range s.queue {
		if q.q.OpID == opID && q.q.State != "queued" && q.q.State != "running" {
			found = true
			continue
		}
		kept = append(kept, q)
	}
	s.queue = kept
	s.mu.Unlock()
	if found {
		s.emitQueue()
	}
	return found
}

// ClearFinished drops every finished entry from the queue, leaving pending
// and running work untouched.
func (s *Ops) ClearFinished() bool {
	s.mu.Lock()
	removed := false
	kept := s.queue[:0]
	for _, q := range s.queue {
		if q.q.State != "queued" && q.q.State != "running" {
			removed = true
			continue
		}
		kept = append(kept, q)
	}
	s.queue = kept
	s.mu.Unlock()
	if removed {
		s.emitQueue()
	}
	return removed
}

// queueDisplay picks a display path for a queue entry: the first source for
// single-path requests, the common parent for several.
func queueDisplay(paths []string) string {
	if len(paths) == 0 {
		return ""
	}
	if len(paths) == 1 {
		return paths[0]
	}
	return filepath.Dir(paths[0])
}

// runOp performs a copy or move operation. When a file cannot be copied (for
// example it is locked), the UI is asked whether to skip it via the
// "op:copyError" event and Ops.ResolveCopyError.
func (s *Ops) runOp(req RunRequest) OpResult {
	skipped, err := s.mgr.Run(fsops.CopyOptions{
		OpID:    req.OpID,
		Op:      req.Op,
		Sources: req.Sources,
		DestDir: req.DestDir,
		Mode:    req.Mode,
		OnError: func(ctx context.Context, path string, err error) fsops.CopyChoice {
			return s.promptCopyError(ctx, req.OpID, req.Op, path, err)
		},
		OnConflict: func(ctx context.Context, info fsops.ConflictInfo) fsops.ConflictChoice {
			return s.promptCopyConflict(ctx, req.OpID, info)
		},
	})
	res := resultFromErr(err)
	res.Skipped = skipped
	return res
}

// Run executes a copy or move synchronously and returns its result. New UI
// code should prefer QueueRun, which runs the operation in the queue.
func (s *Ops) Run(req RunRequest) OpResult {
	return s.runOp(req)
}

// QueueRun appends a copy or move to the operation queue and returns the
// queue snapshot. The result arrives with the "op:queue" event once the
// operation finishes.
func (s *Ops) QueueRun(req RunRequest) []QueuedOp {
	s.enqueue(&queuedEntry{
		q: QueuedOp{
			OpID:   req.OpID,
			Kind:   req.Op,
			Source: queueDisplay(req.Sources),
			Dest:   req.DestDir,
			Count:  len(req.Sources),
			Added:  time.Now().UnixMilli(),
			State:  "queued",
		},
		run: func() OpResult {
			return s.runOp(req)
		},
	})
	return s.queueSnapshot()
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

// deleteOp removes the given paths. When a path cannot be removed (for example
// it is locked), the UI is asked whether to skip it via the "op:deleteError"
// event and Ops.ResolveDeleteError.
func (s *Ops) deleteOp(req DeleteRequest) OpResult {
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

// Delete removes the given paths synchronously and returns the result. New UI
// code should prefer QueueDelete.
func (s *Ops) Delete(req DeleteRequest) OpResult {
	return s.deleteOp(req)
}

// QueueDelete appends a delete to the operation queue and returns the queue
// snapshot.
func (s *Ops) QueueDelete(req DeleteRequest) []QueuedOp {
	s.enqueue(&queuedEntry{
		q: QueuedOp{
			OpID:   req.OpID,
			Kind:   "delete",
			Source: queueDisplay(req.Paths),
			Count:  len(req.Paths),
			Added:  time.Now().UnixMilli(),
			State:  "queued",
		},
		run: func() OpResult {
			return s.deleteOp(req)
		},
	})
	return s.queueSnapshot()
}

// DeleteErrorEvent is emitted when a path cannot be removed during a delete.
type DeleteErrorEvent struct {
	OpID  string `json:"opId"`
	Path  string `json:"path"`
	Error string `json:"error"`
}

// CopyErrorEvent is emitted when a file cannot be copied or moved.
type CopyErrorEvent struct {
	OpID  string `json:"opId"`
	Op    string `json:"op,omitempty"` // "copy" | "move", for the prompt title
	Path  string `json:"path"`
	Error string `json:"error"`
}

// CopyConflictEvent is emitted when a copy/move/extract target already exists and
// the user must decide how to resolve it. Times are unix milliseconds (0 when
// unknown) so the frontend can compare size and date.
type CopyConflictEvent struct {
	OpID          string `json:"opId"`
	Path          string `json:"path"`
	SourceSize    int64  `json:"sourceSize"`
	SourceModTime int64  `json:"sourceModTime"`
	DestSize      int64  `json:"destSize"`
	DestModTime   int64  `json:"destModTime"`
}

// promptBlocking emits event and blocks until the frontend responds through
// resolvePending. It returns "" when there is no UI, the operation is cancelled
// or the user chose to abort.
func (s *Ops) promptBlocking(ctx context.Context, event, opID string, payload any) string {
	if s.ctx == nil || opID == "" {
		return ""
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
	s.emit(event, payload)
	select {
	case choice := <-ch:
		return choice
	case <-ctx.Done():
		return ""
	}
}

// promptDeleteError emits a delete-error event and blocks until the frontend
// responds through ResolveDeleteError. It aborts when there is no UI or the
// operation is cancelled.
func (s *Ops) promptDeleteError(ctx context.Context, opID, path string, err error) fsops.DeleteChoice {
	choice := s.promptBlocking(ctx, "op:deleteError", opID, DeleteErrorEvent{
		OpID:  opID,
		Path:  path,
		Error: err.Error(),
	})
	switch choice {
	case "skip":
		return fsops.DeleteSkip
	case "skipall":
		return fsops.DeleteSkipAll
	default:
		return fsops.DeleteAbort
	}
}

// promptCopyError emits a copy-error event and blocks until the frontend
// responds through ResolveCopyError. It aborts when there is no UI or the
// operation is cancelled.
func (s *Ops) promptCopyError(ctx context.Context, opID, op, path string, err error) fsops.CopyChoice {
	choice := s.promptBlocking(ctx, "op:copyError", opID, CopyErrorEvent{
		OpID:  opID,
		Op:    op,
		Path:  path,
		Error: err.Error(),
	})
	switch choice {
	case "skip":
		return fsops.CopySkip
	case "skipall":
		return fsops.CopySkipAll
	default:
		return fsops.CopyAbort
	}
}

// copyConflictResponse is the user's decision delivered by ResolveCopyConflict.
type copyConflictResponse struct {
	choice  string
	newName string
}

// promptCopyConflict emits a conflict event and blocks until the frontend
// responds through ResolveCopyConflict. It aborts when there is no UI or the
// operation is cancelled.
func (s *Ops) promptCopyConflict(ctx context.Context, opID string, info fsops.ConflictInfo) fsops.ConflictChoice {
	if s.ctx == nil || opID == "" {
		return fsops.ConflictChoice{Action: fsops.ConflictAbort}
	}
	ch := make(chan copyConflictResponse, 1)
	s.mu.Lock()
	s.conflicts[opID] = ch
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.conflicts, opID)
		s.mu.Unlock()
	}()
	s.emit("op:copyConflict", CopyConflictEvent{
		OpID:          opID,
		Path:          info.Path,
		SourceSize:    info.SourceSize,
		SourceModTime: unixMillis(info.SourceModTime),
		DestSize:      info.DestSize,
		DestModTime:   unixMillis(info.DestModTime),
	})
	select {
	case resp := <-ch:
		return conflictChoiceFromResponse(resp)
	case <-ctx.Done():
		return fsops.ConflictChoice{Action: fsops.ConflictAbort}
	}
}

// conflictChoiceFromResponse maps a frontend decision to a ConflictChoice.
func conflictChoiceFromResponse(resp copyConflictResponse) fsops.ConflictChoice {
	switch resp.choice {
	case "overwrite":
		return fsops.ConflictChoice{Action: fsops.ConflictOverwrite}
	case "overwriteall":
		return fsops.ConflictChoice{Action: fsops.ConflictOverwriteAll}
	case "skip":
		return fsops.ConflictChoice{Action: fsops.ConflictSkip}
	case "skipall":
		return fsops.ConflictChoice{Action: fsops.ConflictSkipAll}
	case "rename":
		return fsops.ConflictChoice{Action: fsops.ConflictRename, NewName: resp.newName}
	case "keepnewer":
		return fsops.ConflictChoice{Action: fsops.ConflictKeepNewer}
	case "keepnewerall":
		return fsops.ConflictChoice{Action: fsops.ConflictKeepNewerAll}
	default:
		return fsops.ConflictChoice{Action: fsops.ConflictAbort}
	}
}

// unixMillis converts t to unix milliseconds, reporting 0 for the zero time.
func unixMillis(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}

// resolvePending delivers the user's decision for a running operation. It
// reports whether a pending prompt was waiting.
func (s *Ops) resolvePending(opID, choice string) bool {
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

// ResolveDeleteError delivers the user's decision for a running delete. choice
// is "skip", "skipall" or "cancel". It reports whether a pending prompt was
// waiting.
func (s *Ops) ResolveDeleteError(opID, choice string) bool {
	return s.resolvePending(opID, choice)
}

// ResolveCopyError delivers the user's decision for a running copy/move. choice
// is "skip", "skipall" or "cancel". It reports whether a pending prompt was
// waiting.
func (s *Ops) ResolveCopyError(opID, choice string) bool {
	return s.resolvePending(opID, choice)
}

// ResolveCopyConflict delivers the user's decision for a conflicting target in a
// running copy/move/extract. choice is "overwrite", "overwriteall", "skip",
// "skipall", "rename", "keepnewer", "keepnewerall" or "cancel"; newName is the
// desired base name for "rename" (empty picks a unique name). It reports whether
// a pending conflict prompt was waiting.
func (s *Ops) ResolveCopyConflict(opID, choice, newName string) bool {
	s.mu.Lock()
	ch, ok := s.conflicts[opID]
	s.mu.Unlock()
	if !ok {
		return false
	}
	select {
	case ch <- copyConflictResponse{choice: choice, newName: newName}:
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

// archiveOp packs the given sources into a new archive file.
func (s *Ops) archiveOp(req ArchiveRequest) OpResult {
	return resultFromErr(s.mgr.Archive(fsops.ArchiveRequest{
		OpID:     req.OpID,
		Sources:  req.Sources,
		DestPath: req.DestPath,
		Mode:     req.Mode,
	}))
}

// Archive packs the given sources synchronously. New UI code should prefer
// QueueArchive.
func (s *Ops) Archive(req ArchiveRequest) OpResult {
	return s.archiveOp(req)
}

// QueueArchive appends archive creation to the operation queue and returns
// the queue snapshot. When the archive target already exists, the entry ends
// in the "conflict" state and can be retried in overwrite mode via RetryOp.
func (s *Ops) QueueArchive(req ArchiveRequest) []QueuedOp {
	s.enqueue(&queuedEntry{
		q: QueuedOp{
			OpID:   req.OpID,
			Kind:   "archive",
			Source: queueDisplay(req.Sources),
			Dest:   req.DestPath,
			Count:  len(req.Sources),
			Added:  time.Now().UnixMilli(),
			State:  "queued",
		},
		run: func() OpResult {
			return s.archiveOp(req)
		},
		retryable: true,
		mode: func(m string) {
			req.Mode = m
		},
	})
	return s.queueSnapshot()
}

// ArchiveAdd adds a real file or directory into an existing archive.
type ArchiveAdd struct {
	Source  string `json:"source"`
	DestDir string `json:"destDir"`
}

// ArchiveEditRequest describes edits to an existing archive: entries to
// delete, rename or create, and real files/directories to add.
type ArchiveEditRequest struct {
	OpID    string       `json:"opId"`
	Archive string       `json:"archive"`
	Deletes []string     `json:"deletes"`
	Renames []RenamePair `json:"renames"`
	NewDirs []string     `json:"newDirs"`
	Adds    []ArchiveAdd `json:"adds"`
	Mode    string       `json:"mode"` // "ask" | "overwrite" | "skip"
}

// archiveEditOp rewrites an existing archive (zip and the tar family) with the
// requested changes applied. 7z and rar archives are read-only.
func (s *Ops) archiveEditOp(req ArchiveEditRequest) OpResult {
	renames := make([]fsops.RenamePair, 0, len(req.Renames))
	for _, r := range req.Renames {
		renames = append(renames, fsops.RenamePair{Old: r.Old, New: r.New})
	}
	adds := make([]fsops.ArchiveAdd, 0, len(req.Adds))
	for _, a := range req.Adds {
		adds = append(adds, fsops.ArchiveAdd{Source: a.Source, DestDir: a.DestDir})
	}
	return resultFromErr(s.mgr.ArchiveEdit(fsops.ArchiveEditRequest{
		OpID:    req.OpID,
		Archive: req.Archive,
		Deletes: req.Deletes,
		Renames: renames,
		NewDirs: req.NewDirs,
		Adds:    adds,
		Mode:    req.Mode,
	}))
}

// ArchiveEdit rewrites an existing archive synchronously. New UI code should
// prefer QueueArchiveEdit.
func (s *Ops) ArchiveEdit(req ArchiveEditRequest) OpResult {
	return s.archiveEditOp(req)
}

// QueueArchiveEdit appends an archive rewrite to the operation queue and
// returns the queue snapshot. Conflicting targets put the entry in the
// "conflict" state, retriable via RetryOp.
func (s *Ops) QueueArchiveEdit(req ArchiveEditRequest) []QueuedOp {
	s.enqueue(&queuedEntry{
		q: QueuedOp{
			OpID:  req.OpID,
			Kind:  "archiveEdit",
			Dest:  req.Archive,
			Count: len(req.Deletes) + len(req.Renames) + len(req.NewDirs) + len(req.Adds),
			Added: time.Now().UnixMilli(),
			State: "queued",
		},
		run: func() OpResult {
			return s.archiveEditOp(req)
		},
		retryable: true,
		mode: func(m string) {
			req.Mode = m
		},
	})
	return s.queueSnapshot()
}

// ExtractRequest describes an archive-extraction request.
type ExtractRequest struct {
	OpID    string   `json:"opId"`
	Sources []string `json:"sources"`
	DestDir string   `json:"destDir"`
	Mode    string   `json:"mode"`   // "ask" | "overwrite" | "skip"
	Folder  bool     `json:"folder"` // wrap contents in a folder named after the archive
}

// extractOp unpacks archives into a destination directory.
func (s *Ops) extractOp(req ExtractRequest) OpResult {
	return resultFromErr(s.mgr.Extract(fsops.ExtractRequest{
		OpID:    req.OpID,
		Sources: req.Sources,
		DestDir: req.DestDir,
		Mode:    req.Mode,
		Folder:  req.Folder,
		OnConflict: func(ctx context.Context, info fsops.ConflictInfo) fsops.ConflictChoice {
			return s.promptCopyConflict(ctx, req.OpID, info)
		},
	}))
}

// Extract unpacks archives synchronously. New UI code should prefer
// QueueExtract.
func (s *Ops) Extract(req ExtractRequest) OpResult {
	return s.extractOp(req)
}

// QueueExtract appends an extraction to the operation queue and returns the
// queue snapshot.
func (s *Ops) QueueExtract(req ExtractRequest) []QueuedOp {
	s.enqueue(&queuedEntry{
		q: QueuedOp{
			OpID:   req.OpID,
			Kind:   "extract",
			Source: queueDisplay(req.Sources),
			Dest:   req.DestDir,
			Count:  len(req.Sources),
			Added:  time.Now().UnixMilli(),
			State:  "queued",
		},
		run: func() OpResult {
			return s.extractOp(req)
		},
	})
	return s.queueSnapshot()
}
