//go:build !windows

package vfs

import (
	"path/filepath"
	"strings"
)

// Attributes is only meaningful on Windows; elsewhere the mode string already
// describes the entry.
func Attributes(string) string {
	return ""
}

// IsHidden reports whether the entry name starts with a dot, the conventional
// hidden marker on Unix-like systems.
func IsHidden(path string) bool {
	return strings.HasPrefix(filepath.Base(path), ".")
}
