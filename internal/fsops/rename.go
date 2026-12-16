package fsops

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"go-commander/internal/vfs"
)

// Mkdir creates a directory (and parents).
func (m *Manager) Mkdir(dir string) error {
	if vfs.IsVirtual(dir) {
		return ErrVirtual
	}
	return os.MkdirAll(dir, 0o755)
}

// Rename renames or moves a single real path.
func (m *Manager) Rename(oldPath, newPath string) error {
	if vfs.IsVirtual(oldPath) || vfs.IsVirtual(newPath) {
		return ErrVirtual
	}
	if _, err := os.Stat(newPath); err == nil {
		return fmt.Errorf("target already exists: %s", newPath)
	}
	return os.Rename(oldPath, newPath)
}

// RenamePair maps an existing path to its new name.
type RenamePair struct {
	Old string
	New string
}

// RenameBatch renames several paths as one logical operation. The whole request
// is validated up front so a bad target never leaves files half-renamed, and it
// is applied in two phases (source -> temporary -> final) so swaps and
// permutations (a->b, b->a) work without clobbering each other. On failure it
// rolls back as much as possible and returns the error.
func (m *Manager) RenameBatch(pairs []RenamePair) error {
	if len(pairs) == 0 {
		return errors.New("nothing to rename")
	}

	sourceSet := make(map[string]bool, len(pairs))
	for _, p := range pairs {
		if vfs.IsVirtual(p.Old) || vfs.IsVirtual(p.New) {
			return ErrVirtual
		}
		sourceSet[p.Old] = true
	}

	type op struct {
		old, new, temp string
	}
	ops := make([]op, 0, len(pairs))
	targets := make(map[string]bool, len(pairs))
	for _, p := range pairs {
		if p.Old == p.New {
			continue
		}
		if strings.TrimSpace(filepath.Base(p.New)) == "" {
			return errors.New("empty target name")
		}
		if targets[p.New] {
			return fmt.Errorf("duplicate target name: %s", filepath.Base(p.New))
		}
		targets[p.New] = true
		if _, err := os.Stat(p.Old); err != nil {
			return fmt.Errorf("%s: %w", filepath.Base(p.Old), err)
		}
		// The target may only already exist when it is itself being renamed
		// away in this same batch (a swap); otherwise it is a real conflict.
		if _, err := os.Stat(p.New); err == nil && !sourceSet[p.New] {
			return fmt.Errorf("target already exists: %s", filepath.Base(p.New))
		}
		ops = append(ops, op{old: p.Old, new: p.New})
	}
	if len(ops) == 0 {
		return nil
	}

	// Phase 1: move every source aside to a unique temporary name in its own
	// directory, freeing the target names.
	for i := range ops {
		ops[i].temp = tempRenameName(ops[i].old, i)
		if err := os.Rename(ops[i].old, ops[i].temp); err != nil {
			for j := i - 1; j >= 0; j-- {
				_ = os.Rename(ops[j].temp, ops[j].old)
			}
			return err
		}
	}

	// Phase 2: move the temporaries to their final names.
	for i := range ops {
		if err := os.Rename(ops[i].temp, ops[i].new); err != nil {
			for j := i - 1; j >= 0; j-- {
				_ = os.Rename(ops[j].new, ops[j].old)
			}
			for j := i; j < len(ops); j++ {
				_ = os.Rename(ops[j].temp, ops[j].old)
			}
			return err
		}
	}
	return nil
}

// tempRenameName builds a collision-resistant temporary name next to path so
// the two-phase rename stays on the same volume.
func tempRenameName(path string, seq int) string {
	name := fmt.Sprintf(".gcrename-%d-%d-%s", os.Getpid(), seq, filepath.Base(path))
	return filepath.Join(filepath.Dir(path), name)
}
