package vfs

import (
	"context"
	"strings"
	"sync"
)

// Password support for reading encrypted archives (7z and rar; the zip reader
// in use does not decrypt). Passwords are cached per archive file and a hook
// lets the UI prompt the user when access is rejected.

// passwords caches archive passwords by real archive path (for nested
// archives, the materialized temp file path). The cache lives for the
// session; an empty password is not stored.
var passwords sync.Map

// SetPassword caches the password for an archive file. An empty password
// removes any cached one.
func SetPassword(path, password string) {
	if password == "" {
		passwords.Delete(path)
		return
	}
	passwords.Store(path, password)
}

// PasswordFor returns the cached password for an archive file, or "".
func PasswordFor(path string) string {
	if pw, ok := passwords.Load(path); ok {
		if s, ok := pw.(string); ok {
			return s
		}
	}
	return ""
}

// AskPassword is called when an encrypted archive rejects access and a
// password is needed. It returns the password and whether the user provided
// one (as opposed to cancelling the prompt). The services layer installs the
// implementation that talks to the frontend.
var AskPassword func(ctx context.Context, path string) (string, bool)

// askPassword calls AskPassword when installed; without a UI it reports that
// no password is available.
func askPassword(ctx context.Context, path string) (string, bool) {
	if AskPassword == nil {
		return "", false
	}
	return AskPassword(ctx, path)
}

// isPasswordError reports whether err was caused by a missing or wrong
// archive password (as opposed to a broken archive). The readers in use do
// not export sentinels for all of their cases, so the detection matches the
// distinctive message fragments:
//
//   - rardecode: "archive encrypted, password required" and
//     "rardecode: incorrect password";
//   - sevenzip/aes7z: "aes7z: no password set" when content is encrypted and
//     no password was given. A wrong password fails the AES/CRC check and
//     surfaces as "sevenzip: checksum error", which is indistinguishable from
//     corruption; we treat it as a password problem and let the user cancel
//     the prompt if the password was in fact correct.
func isPasswordError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "password required") ||
		strings.Contains(msg, "incorrect password") ||
		strings.Contains(msg, "no password set") ||
		strings.Contains(msg, "checksum error")
}
