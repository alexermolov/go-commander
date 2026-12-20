package fsops

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"go-commander/internal/vfs"
)

// Mkdir creates a directory (and parents).
func (m *Manager) Mkdir(dir string) error {
	if vfs.IsVirtual(dir) {
		return ErrVirtual
	}
	if vfs.IsRemote(dir) {
		return vfs.Mkdir(context.Background(), dir)
	}
	return os.MkdirAll(dir, 0o755)
}

// Rename renames or moves a single real path.
func (m *Manager) Rename(oldPath, newPath string) error {
	if vfs.IsVirtual(oldPath) || vfs.IsVirtual(newPath) {
		return ErrVirtual
	}
	if vfs.IsRemote(oldPath) || vfs.IsRemote(newPath) {
		ctx := context.Background()
		if _, err := vfs.StatInfo(ctx, newPath); err == nil {
			return fmt.Errorf("target already exists: %s", newPath)
		}
		return vfs.Rename(ctx, oldPath, newPath)
	}
	if oldPath == newPath {
		return fmt.Errorf("target already exists: %s", newPath)
	}
	oldInfo, err := os.Lstat(oldPath)
	if err != nil {
		return err
	}
	// A case-only rename on a case-insensitive file system (or renaming a link
	// onto itself) resolves to the same file and is not a real conflict.
	if newInfo, err := os.Lstat(newPath); err == nil && !os.SameFile(oldInfo, newInfo) {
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

	remoteBatch := false
	for _, p := range pairs {
		if vfs.IsVirtual(p.Old) || vfs.IsVirtual(p.New) {
			return ErrVirtual
		}
		if vfs.IsRemote(p.Old) || vfs.IsRemote(p.New) {
			remoteBatch = true
		}
	}
	// Network locations use the same two-phase scheme through the vfs layer;
	// cross-connection renames are rejected by vfs.Rename itself.
	if remoteBatch {
		return m.renameBatchRemote(pairs)
	}

	type op struct {
		old, new, temp string
	}
	ops := make([]op, 0, len(pairs))
	targets := make(map[string]bool, len(pairs))
	// sources holds the paths that actually move away in this batch. An
	// unchanged pair (old == new) does not free its name, so a target that
	// collides with it is a real conflict rather than a swap.
	sources := make(map[string]os.FileInfo, len(pairs))
	caseFold := runtime.GOOS == "windows"
	key := func(p string) string {
		if caseFold {
			return strings.ToLower(p)
		}
		return p
	}
	for _, p := range pairs {
		if p.Old == p.New {
			continue
		}
		if strings.TrimSpace(filepath.Base(p.New)) == "" {
			return errors.New("empty target name")
		}
		if targets[key(p.New)] {
			return fmt.Errorf("duplicate target name: %s", filepath.Base(p.New))
		}
		targets[key(p.New)] = true
		info, err := os.Lstat(p.Old)
		if err != nil {
			return fmt.Errorf("%s: %w", filepath.Base(p.Old), err)
		}
		if _, dup := sources[key(p.Old)]; dup {
			return fmt.Errorf("duplicate source: %s", filepath.Base(p.Old))
		}
		sources[key(p.Old)] = info
		ops = append(ops, op{old: p.Old, new: p.New})
	}
	if len(ops) == 0 {
		return nil
	}

	// The target may only already exist when it is itself being renamed away
	// in this same batch (a swap, a permutation or a case-only rename);
	// otherwise it is a real conflict.
	for _, o := range ops {
		newInfo, err := os.Lstat(o.new)
		if err != nil {
			continue
		}
		_, beingRenamed := sources[key(o.new)]
		if !beingRenamed {
			for _, si := range sources {
				if os.SameFile(newInfo, si) {
					beingRenamed = true
					break
				}
			}
		}
		if !beingRenamed {
			return fmt.Errorf("target already exists: %s", filepath.Base(o.new))
		}
	}

	// Phase 1: move every source aside to a unique temporary name in its own
	// directory, freeing the target names.
	for i := range ops {
		ops[i].temp = tempRenameName(ops[i].old, i)
		if err := osRename(ops[i].old, ops[i].temp); err != nil {
			for j := i - 1; j >= 0; j-- {
				_ = osRename(ops[j].temp, ops[j].old)
			}
			return err
		}
	}

	// Phase 2: move the temporaries to their final names.
	for i := range ops {
		if err := osRename(ops[i].temp, ops[i].new); err != nil {
			// Move placed entries back to their temporary names first. A
			// permutation can map one entry's new path onto another entry's
			// old path, so restoring directly could overwrite a source that
			// has not been moved back yet.
			for j := 0; j < i; j++ {
				_ = osRename(ops[j].new, ops[j].temp)
			}
			for j := 0; j < len(ops); j++ {
				_ = osRename(ops[j].temp, ops[j].old)
			}
			return err
		}
	}
	return nil
}

// renameBatchRemote applies a batch rename that involves network locations.
// It mirrors the local two-phase scheme (source -> temporary -> final) so
// swaps and permutations work, using the vfs layer for every stat and
// rename; paths inside archives never reach here.
func (m *Manager) renameBatchRemote(pairs []RenamePair) error {
	ctx := context.Background()
	type op struct{ old, new, temp string }
	ops := make([]op, 0, len(pairs))
	targets := make(map[string]bool, len(pairs))
	sources := make(map[string]bool, len(pairs))
	for _, p := range pairs {
		if p.Old == p.New {
			continue
		}
		base := vfs.Base(p.New)
		if strings.TrimSpace(base) == "" {
			return errors.New("empty target name")
		}
		if targets[p.New] {
			return fmt.Errorf("duplicate target name: %s", base)
		}
		targets[p.New] = true
		if _, err := vfs.StatInfo(ctx, p.Old); err != nil {
			return fmt.Errorf("%s: %w", vfs.Base(p.Old), err)
		}
		if sources[p.Old] {
			return fmt.Errorf("duplicate source: %s", vfs.Base(p.Old))
		}
		sources[p.Old] = true
		ops = append(ops, op{old: p.Old, new: p.New})
	}
	if len(ops) == 0 {
		return nil
	}

	for _, o := range ops {
		if _, err := vfs.StatInfo(ctx, o.new); err == nil && !sources[o.new] {
			return fmt.Errorf("target already exists: %s", vfs.Base(o.new))
		}
	}

	for i := range ops {
		ops[i].temp = tempRemoteRenameName(ops[i].old, i)
		if err := vfs.Rename(ctx, ops[i].old, ops[i].temp); err != nil {
			for j := i - 1; j >= 0; j-- {
				_ = vfs.Rename(ctx, ops[j].temp, ops[j].old)
			}
			return err
		}
	}
	for i := range ops {
		if err := vfs.Rename(ctx, ops[i].temp, ops[i].new); err != nil {
			for j := 0; j < i; j++ {
				_ = vfs.Rename(ctx, ops[j].new, ops[j].temp)
			}
			for j := 0; j < len(ops); j++ {
				_ = vfs.Rename(ctx, ops[j].temp, ops[j].old)
			}
			return err
		}
	}
	return nil
}

// tempRemoteRenameName is tempRenameName for virtual paths (remote-aware
// Join/Parent/Base).
func tempRemoteRenameName(p string, seq int) string {
	name := fmt.Sprintf(".gcrename-%d-%d-%s", os.Getpid(), seq, vfs.Base(p))
	return vfs.Join(vfs.Parent(p), name)
}

// tempRenameName builds a collision-resistant temporary name next to path so
// the two-phase rename stays on the same volume.
func tempRenameName(path string, seq int) string {
	name := fmt.Sprintf(".gcrename-%d-%d-%s", os.Getpid(), seq, filepath.Base(path))
	return filepath.Join(filepath.Dir(path), name)
}
