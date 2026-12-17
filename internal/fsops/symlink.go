//go:build !windows

package fsops

import "os"

func createSymlink(target, link string, linkIsDir bool) error {
	return os.Symlink(target, link)
}
