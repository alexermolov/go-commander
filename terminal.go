package main

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	gopty "github.com/aymanbagabas/go-pty"
	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

// Terminal is the bound service running an embedded shell in a pseudo-terminal.
// Output is streamed to the UI through "term:output" events as base64 chunks so
// arbitrary bytes survive the JSON transport; the end of a session is signalled
// by "term:exit".
type Terminal struct {
	ctx context.Context

	mu      sync.Mutex
	pty     gopty.Pty
	cmd     *gopty.Cmd
	seq     uint64
	current uint64 // session that owns output events; 0 when idle

	// emitFn overrides event delivery (used by tests to capture output).
	emitFn func(name string, payload any)
}

// TerminalStartResult is returned when a shell session is created.
type TerminalStartResult struct {
	SessionID uint64 `json:"sessionId"`
	Shell     string `json:"shell"`
	Dir       string `json:"dir"`
	Error     string `json:"error,omitempty"`
}

// TerminalOutput carries a chunk of terminal output (base64-encoded bytes).
type TerminalOutput struct {
	SessionID uint64 `json:"sessionId"`
	Data      string `json:"data"`
}

// TerminalExit signals that a session's shell has exited.
type TerminalExit struct {
	SessionID uint64 `json:"sessionId"`
	Error     string `json:"error,omitempty"`
}

func (s *Terminal) startup(ctx context.Context) { s.ctx = ctx }

func (s *Terminal) emit(name string, payload any) {
	if s.emitFn != nil {
		s.emitFn(name, payload)
		return
	}
	if s.ctx == nil {
		return
	}
	wailsruntime.EventsEmit(s.ctx, name, payload)
}

const (
	termMinCols = 10
	termMaxCols = 500
	termMinRows = 3
	termMaxRows = 300
)

// Start (re)starts the shell in dir with the given window size. An existing
// session is stopped first.
func (s *Terminal) Start(dir string, cols, rows int) TerminalStartResult {
	s.Stop()

	dir = s.resolveDir(dir)
	name, args := shellCommand()

	p, err := gopty.New()
	if err != nil {
		return TerminalStartResult{Error: err.Error()}
	}
	if err := p.Resize(clamp(cols, termMinCols, termMaxCols), clamp(rows, termMinRows, termMaxRows)); err != nil {
		p.Close()
		return TerminalStartResult{Error: err.Error()}
	}

	cmd := p.Command(name, args...)
	cmd.Dir = dir
	cmd.Env = shellEnv()
	if err := cmd.Start(); err != nil {
		p.Close()
		return TerminalStartResult{Error: err.Error()}
	}

	s.mu.Lock()
	s.pty = p
	s.cmd = cmd
	s.seq++
	id := s.seq
	s.current = id
	s.mu.Unlock()

	go s.readLoop(id, p)
	// Reap the process, then close the pty so the read loop unblocks and the
	// session is not reported as running any more.
	go func() {
		_ = cmd.Wait()
		_ = p.Close()
	}()

	return TerminalStartResult{SessionID: id, Shell: filepath.Base(name), Dir: dir}
}

// Write sends keyboard input to the running shell.
func (s *Terminal) Write(data string) bool {
	s.mu.Lock()
	p := s.pty
	s.mu.Unlock()
	if p == nil || data == "" {
		return false
	}
	_, err := p.Write([]byte(data))
	return err == nil
}

// Resize changes the terminal window size.
func (s *Terminal) Resize(cols, rows int) bool {
	s.mu.Lock()
	p := s.pty
	s.mu.Unlock()
	if p == nil {
		return false
	}
	return p.Resize(clamp(cols, termMinCols, termMaxCols), clamp(rows, termMinRows, termMaxRows)) == nil
}

// Stop terminates the running shell, if any. It reports whether a session was
// running.
func (s *Terminal) Stop() bool {
	s.mu.Lock()
	p, cmd := s.pty, s.cmd
	s.pty, s.cmd = nil, nil
	s.current = 0
	s.mu.Unlock()

	if p == nil {
		return false
	}
	_ = p.Close()
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	return true
}

// IsRunning reports whether a shell session is alive.
func (s *Terminal) IsRunning() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pty != nil
}

func (s *Terminal) readLoop(id uint64, p gopty.Pty) {
	buf := make([]byte, 32*1024)
	for {
		n, err := p.Read(buf)
		if n > 0 {
			s.emit("term:output", TerminalOutput{
				SessionID: id,
				Data:      base64.StdEncoding.EncodeToString(buf[:n]),
			})
		}
		if err != nil {
			s.mu.Lock()
			if s.current == id {
				s.pty, s.cmd, s.current = nil, nil, 0
			}
			s.mu.Unlock()
			s.emit("term:exit", TerminalExit{SessionID: id, Error: errText(err)})
			return
		}
	}
}

// resolveDir validates the working directory, falling back to the home
// directory for empty or vanishing paths.
func (s *Terminal) resolveDir(dir string) string {
	if dir != "" {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return dir
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		return home
	}
	return string(filepath.Separator)
}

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
