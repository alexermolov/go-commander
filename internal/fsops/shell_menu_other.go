//go:build !windows

package fsops

import "errors"

// ShowShellContextMenu is a no-op on non-Windows platforms.
func ShowShellContextMenu(path string, x, y int) error {
	return errors.New("the system context menu is only available on Windows")
}
