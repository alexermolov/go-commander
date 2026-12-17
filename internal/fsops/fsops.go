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
	Error    string `json:"error,omitempty"`
}

// ConflictError is returned when a target file already exists and the
// operation mode is "ask".
type ConflictError struct{ Path string }

func (e *ConflictError) Error() string { return "target already exists: " + e.Path }

// ErrVirtual reports an operation attempted on a path inside an archive.
// It is shared with the vfs layer, which defines it.
var ErrVirtual = vfs.ErrVirtual

// Manager runs file operations and tracks cancellation handles.
type Manager struct {
	mu   sync.Mutex
	ops  map[string]context.CancelFunc
	emit func(Progress)
}

// NewManager creates a Manager that reports progress through emit.
func NewManager(emit func(Progress)) *Manager {
	return &Manager{ops: make(map[string]context.CancelFunc), emit: emit}
}

// Cancel aborts the operation with the given id.
func (m *Manager) Cancel(opID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if cancel, ok := m.ops[opID]; ok {
		cancel()
		return true
	}
	return false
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
	if opID != "" {
		m.mu.Lock()
		delete(m.ops, opID)
		m.mu.Unlock()
	}
}
