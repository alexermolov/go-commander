//go:build !windows

package vfs

import "os"

func openLocalFile(path string) (*os.File, error) {
	return os.Open(path)
}
