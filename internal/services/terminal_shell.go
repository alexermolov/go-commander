package services

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
)

const (
	termMinCols = 10
	termMaxCols = 500
	termMinRows = 3
	termMaxRows = 300
)

// shellCommand picks the interactive shell: an explicit override first, then
// PowerShell on Windows or $SHELL elsewhere, and finally a stock shell.
func shellCommand() (string, []string) {
	if override := strings.TrimSpace(os.Getenv("GO_COMMANDER_SHELL")); override != "" {
		return override, nil
	}
	if runtime.GOOS == "windows" {
		for _, candidate := range []string{"pwsh.exe", "powershell.exe"} {
			if path, err := exec.LookPath(candidate); err == nil {
				return path, []string{"-NoLogo"}
			}
		}
		if comspec := os.Getenv("COMSPEC"); comspec != "" {
			return comspec, nil
		}
		return "cmd.exe", nil
	}
	if sh := os.Getenv("SHELL"); sh != "" {
		return sh, []string{"-l"}
	}
	return "/bin/sh", nil
}

// shellEnv returns the environment for the shell, making sure TERM is set so
// full-screen programs behave inside the embedded terminal.
func shellEnv() []string {
	env := os.Environ()
	hasTerm := false
	for _, kv := range env {
		if strings.HasPrefix(kv, "TERM=") {
			hasTerm = true
			break
		}
	}
	if !hasTerm {
		env = append(env, "TERM=xterm-256color")
	}
	return env
}

func errText(err error) string {
	// A closed pseudo-terminal reports EOF, which is a normal exit.
	if err == nil || errors.Is(err, io.EOF) {
		return ""
	}
	return err.Error()
}

func clamp(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
