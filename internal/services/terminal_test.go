package services

import (
	"encoding/base64"
	"os"
	"strings"
	"testing"
	"time"
)

// TestTerminalSession drives a real shell through the service: it starts a
// session in a temporary directory, types a command and waits for the echoed
// output to arrive through the "term:output" events.
func TestTerminalSession(t *testing.T) {
	dir := t.TempDir()
	term := &Terminal{}

	output := make(chan string, 256)
	term.emitFn = func(name string, payload any) {
		if name != "term:output" {
			return
		}
		out, ok := payload.(TerminalOutput)
		if !ok {
			return
		}
		raw, err := base64.StdEncoding.DecodeString(out.Data)
		if err != nil {
			return
		}
		select {
		case output <- string(raw):
		default:
		}
	}

	res := term.Start(dir, 100, 30)
	if res.Error != "" {
		t.Fatalf("Start failed: %s", res.Error)
	}
	if res.SessionID == 0 {
		t.Fatal("Start returned no session id")
	}
	if res.Dir != dir {
		t.Fatalf("Start dir = %q, want %q", res.Dir, dir)
	}
	defer term.Stop(res.SessionID)

	if !term.IsRunning() {
		t.Fatal("IsRunning is false right after Start")
	}
	if !term.Resize(res.SessionID, 120, 40) {
		t.Fatal("Resize failed")
	}

	marker := "zcommander-terminal-check-9471"
	if !term.Write(res.SessionID, "echo "+marker+"\r\n") {
		t.Fatal("Write failed")
	}

	deadline := time.After(20 * time.Second)
	var seen strings.Builder
	for {
		select {
		case chunk := <-output:
			seen.WriteString(chunk)
			if strings.Contains(seen.String(), marker) {
				return // round-trip confirmed
			}
		case <-deadline:
			t.Fatalf("timed out waiting for output, got %q", seen.String())
		}
	}
}

// TestTerminalMultipleSessions verifies that starting a second shell does not
// tear down the first one, so each file panel can own its own terminal.
func TestTerminalMultipleSessions(t *testing.T) {
	dir := t.TempDir()
	term := &Terminal{}
	term.emitFn = func(string, any) {}

	first := term.Start(dir, 80, 24)
	if first.Error != "" {
		t.Fatalf("first Start failed: %s", first.Error)
	}
	second := term.Start(dir, 80, 24)
	if second.Error != "" {
		t.Fatalf("second Start failed: %s", second.Error)
	}
	if first.SessionID == second.SessionID {
		t.Fatalf("both sessions share id %d", first.SessionID)
	}
	defer term.StopAll()

	if !term.IsRunning() {
		t.Fatal("no session running after two Starts")
	}
	if !term.Stop(first.SessionID) {
		t.Fatal("stopping the first session reported nothing to stop")
	}
	// The second session must survive stopping the first.
	if !term.IsRunning() {
		t.Fatal("stopping the first session also ended the second")
	}
	if !term.Write(second.SessionID, "\r\n") {
		t.Fatal("writing to the surviving session failed")
	}
}
func TestTerminalStartFallsBackToHome(t *testing.T) {
	term := &Terminal{}
	term.emitFn = func(string, any) {}

	res := term.Start("/definitely/not/a/directory/commander", 80, 24)
	if res.Error != "" {
		t.Fatalf("Start failed: %s", res.Error)
	}
	defer term.Stop(res.SessionID)

	home, err := os.UserHomeDir()
	if err != nil {
		t.Skip("no home directory")
	}
	if res.Dir != home {
		t.Fatalf("Start dir = %q, want home %q", res.Dir, home)
	}
}
