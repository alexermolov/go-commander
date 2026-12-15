//go:build !windows

package fsops

import (
	"errors"
	"os/exec"
	"runtime"
)

func recycle(paths []string) error {
	return errors.New("recycle bin is not supported on this platform")
}

// ShellOpen opens a file with its default application.
func ShellOpen(path string) error {
	cmd := "xdg-open"
	if runtime.GOOS == "darwin" {
		cmd = "open"
	}
	return exec.Command(cmd, path).Start()
}
