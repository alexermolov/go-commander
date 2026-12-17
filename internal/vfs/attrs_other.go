//go:build !windows

package vfs

// Attributes is only meaningful on Windows; elsewhere the mode string already
// describes the entry.
func Attributes(string) string {
	return ""
}
