//go:build !windows

package fsops

import "os"

func applyPermissions(_, dst string, entry planEntry) error {
	if entry.isLink {
		return nil
	}
	return os.Chmod(dst, entry.perm)
}
