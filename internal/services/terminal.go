package services

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"sync"

	gopty "github.com/aymanbagabas/go-pty"
)

// Terminal is the bound service running embedded shells in pseudo-terminals.
// It keeps one session per file panel, each identified by a session id, so the
// left and right panels can host independent shells at the same time. Output is
// streamed to the UI through "term:output" events tagged with the session id as
// base64 chunks so arbitrary bytes survive the JSON transport; the end of a
// session is signalled by "term:exit".
type Terminal struct {
	service

	mu       sync.Mutex
	sessions map[uint64]*terminalSession
	seq      uint64 // last handed out session id

	// emitFn overrides event delivery (used by tests to capture output).
	emitFn func(name string, payload any)
}

// terminalSession is a single running shell plus the pty it talks through.
type terminalSession struct {
	pty gopty.Pty
	cmd *gopty.Cmd
}

// closeOncePty wraps a gopty.Pty so that Close() is safe to call multiple
// times. On Windows ConPTY calling ClosePseudoConsole twice on the same
// handle can crash the process, so we guard it with sync.Once.
type closeOncePty struct {
	gopty.Pty
	once sync.Once
	err  error
}

func (p *closeOncePty) Close() error {
	p.once.Do(func() {
		p.err = p.Pty.Close()
	})
	return p.err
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

func (s *Terminal) emit(name string, payload any) {
	if s.emitFn != nil {
		s.emitFn(name, payload)
		return
	}
	s.service.emit(name, payload)
}

// Start launches a new shell in dir with the given window size and returns its
// session id. Existing sessions are left untouched so several panels can each
// run their own shell.
func (s *Terminal) Start(dir string, cols, rows int) TerminalStartResult {
	dir = s.resolveDir(dir)
	name, args := shellCommand()

	p, err := gopty.New()
	if err != nil {
		return TerminalStartResult{Error: err.Error()}
	}
	wrapped := &closeOncePty{Pty: p}

	if err := wrapped.Resize(clamp(cols, termMinCols, termMaxCols), clamp(rows, termMinRows, termMaxRows)); err != nil {
		_ = wrapped.Close()
		return TerminalStartResult{Error: err.Error()}
	}

	cmd := p.Command(name, args...)
	cmd.Dir = dir
	cmd.Env = shellEnv()
	if err := cmd.Start(); err != nil {
		_ = wrapped.Close()
		return TerminalStartResult{Error: err.Error()}
	}

	s.mu.Lock()
	if s.sessions == nil {
		s.sessions = make(map[uint64]*terminalSession)
	}
	s.seq++
	id := s.seq
	s.sessions[id] = &terminalSession{pty: wrapped, cmd: cmd}
	s.mu.Unlock()

	go s.readLoop(id, wrapped)
	// Reap the process, then close the pty so the read loop unblocks and the
	// session is not reported as running any more.  Using wrapped guards
	// against a double-Close when Stop() already closed the pty.
	go func() {
		_ = cmd.Wait()
		_ = wrapped.Close()
	}()

	return TerminalStartResult{SessionID: id, Shell: filepath.Base(name), Dir: dir}
}

// session returns the pty of a live session, or nil.
func (s *Terminal) session(id uint64) *terminalSession {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sessions[id]
}

// Write sends keyboard input to the shell of the given session.
func (s *Terminal) Write(sessionID uint64, data string) bool {
	sess := s.session(sessionID)
	if sess == nil || data == "" {
		return false
	}
	_, err := sess.pty.Write([]byte(data))
	return err == nil
}

// Resize changes the terminal window size of the given session.
func (s *Terminal) Resize(sessionID uint64, cols, rows int) bool {
	sess := s.session(sessionID)
	if sess == nil {
		return false
	}
	return sess.pty.Resize(clamp(cols, termMinCols, termMaxCols), clamp(rows, termMinRows, termMaxRows)) == nil
}

// Stop terminates the shell of the given session, if running. It reports
// whether a session was running.
func (s *Terminal) Stop(sessionID uint64) bool {
	s.mu.Lock()
	sess := s.sessions[sessionID]
	delete(s.sessions, sessionID)
	s.mu.Unlock()

	if sess == nil {
		return false
	}
	closeSession(sess)
	return true
}

// StopAll terminates every running shell and reports whether any was running.
func (s *Terminal) StopAll() bool {
	s.mu.Lock()
	sessions := s.sessions
	s.sessions = nil
	s.mu.Unlock()

	for _, sess := range sessions {
		closeSession(sess)
	}
	return len(sessions) > 0
}

// IsRunning reports whether any shell session is alive.
func (s *Terminal) IsRunning() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.sessions) > 0
}

// closeSession closes the pty and kills the process backing a session.
func closeSession(sess *terminalSession) {
	_ = sess.pty.Close()
	if sess.cmd != nil && sess.cmd.Process != nil {
		_ = sess.cmd.Process.Kill()
	}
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
			delete(s.sessions, id)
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
