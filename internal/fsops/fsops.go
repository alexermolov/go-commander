// Package fsops implements file operations (copy, move, delete, mkdir,
// rename) with progress reporting and conflict detection. Sources may be
// virtual paths that traverse into archives (copy-only).
//
// The package is organised by concern:
//
//	fsops.go    – core types (Progress, errors, Manager, cancellation)
//	plan.go     – source enumeration shared by copy and archive
//	copy.go     – copy/move execution, progress and error-skip handling
//	delete.go   – deletion (recycle bin or permanent) with skip handling
//	archive.go  – packing sources into a new archive
//	extract.go  – unpacking archives (reuses the copy pipeline)
//	rename.go   – mkdir, rename and batch rename
package fsops

import (
	"context"
	"go-commander/internal/vfs"
	"sync"
)

// Progress describes the state of a running operation.
type Progress struct {
	OpID     string `json:"opId"`
	Op       string `json:"op"`
	Done     int64  `json:"done"`
	Total    int64  `json:"total"`
	Files    int    `json:"files"`
	TotalFs  int    `json:"totalFiles"`
	File     string `json:"file"`
	Finished bool   `json:"finished"`
	Canceled bool   `json:"canceled"`
	Paused   bool   `json:"paused"`
	Error    string `json:"error,omitempty"`
}

// ConflictError is returned when a target file already exists and the
// operation mode is "ask".
type ConflictError struct{ Path string }

func (e *ConflictError) Error() string { return "target already exists: " + e.Path }

// ErrVirtual reports an operation attempted on a path inside an archive.
// It is shared with the vfs layer, which defines it.
var ErrVirtual = vfs.ErrVirtual

// Manager runs file operations and tracks cancellation handles and pause
// gates. Pause parks an operation at its next pause point (between files or
// between buffer chunks); Resume releases it. Cancellation wakes a paused
// operation so it can observe the cancelled context.
type Manager struct {
	mu     sync.Mutex
	ops    map[string]context.CancelFunc
	paused map[string]chan struct{} // opID -> gate, closed by Resume
	last   map[string]Progress      // opID -> last emitted progress
	emit   func(Progress)
}

// NewManager creates a Manager that reports progress through emit.
func NewManager(emit func(Progress)) *Manager {
	m := &Manager{
		ops:    make(map[string]context.CancelFunc),
		paused: make(map[string]chan struct{}),
		last:   make(map[string]Progress),
	}
	m.emit = func(p Progress) {
		m.mu.Lock()
		if p.Finished {
			delete(m.last, p.OpID)
		} else {
			m.last[p.OpID] = p
		}
		_, paused := m.paused[p.OpID]
		m.mu.Unlock()
		if paused {
			p.Paused = true
		}
		emit(p)
	}
	return m
}

// LastProgress returns the most recent progress of the operation with the
// given id (a zero Progress when it is unknown or finished).
func (m *Manager) LastProgress(opID string) Progress {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.last[opID]
}

// Cancel aborts the operation with the given id, waking it when paused.
func (m *Manager) Cancel(opID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	cancel, ok := m.ops[opID]
	if ok {
		cancel()
	}
	m.releasePauseLocked(opID)
	return ok
}

// Pause suspends the operation with the given id until Resume (or Cancel).
// The operation parks at its next pause point. It reports whether the
// operation is running (already-paused operations report true as well).
func (m *Manager) Pause(opID string) bool {
	m.mu.Lock()
	if _, running := m.ops[opID]; !running {
		m.mu.Unlock()
		return false
	}
	_, already := m.paused[opID]
	if !already {
		m.paused[opID] = make(chan struct{})
	}
	last, hasLast := m.last[opID]
	emit := m.emit
	m.mu.Unlock()
	if !already && hasLast && emit != nil {
		last.Paused = true
		emit(last)
	}
	return true
}

// Resume releases a paused operation. It reports whether the operation was
// paused.
func (m *Manager) Resume(opID string) bool {
	m.mu.Lock()
	gate, paused := m.paused[opID]
	if paused {
		delete(m.paused, opID)
	}
	last, hasLast := m.last[opID]
	emit := m.emit
	m.mu.Unlock()
	if !paused {
		return false
	}
	close(gate)
	if hasLast && emit != nil {
		last.Paused = false
		emit(last)
	}
	return true
}

// releasePauseLocked closes and drops the pause gate of opID so a parked
// operation wakes up. Callers must hold m.mu.
func (m *Manager) releasePauseLocked(opID string) {
	if gate, paused := m.paused[opID]; paused {
		close(gate)
		delete(m.paused, opID)
	}
}

// waitIfPaused parks the calling goroutine while opID is paused. It returns
// the context error when the operation is cancelled (whether paused or not,
// so every pause point doubles as a cancellation check), and a paused
// operation does not need Resume to observe cancellation.
func (m *Manager) waitIfPaused(ctx context.Context, opID string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	gate, paused := m.paused[opID]
	m.mu.Unlock()
	if !paused {
		return nil
	}
	select {
	case <-gate:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (m *Manager) track(opID string) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(context.Background())
	if opID != "" {
		m.mu.Lock()
		m.ops[opID] = cancel
		m.mu.Unlock()
	}
	return ctx, cancel
}

func (m *Manager) untrack(opID string, cancel context.CancelFunc) {
	cancel()
	m.mu.Lock()
	m.releasePauseLocked(opID)
	if opID != "" {
		delete(m.ops, opID)
		delete(m.last, opID)
	}
	m.mu.Unlock()
}
