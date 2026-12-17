//go:build windows

package vfs

import (
	"strings"

	"golang.org/x/sys/windows"
)

// Attributes returns the Windows file attributes of a real path as a short
// letter string (R — read-only, H — hidden, S — system, A — archive). It
// returns "" when the path has none of these flags or cannot be inspected.
func Attributes(path string) string {
	ptr, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return ""
	}
	attrs, err := windows.GetFileAttributes(ptr)
	if err != nil {
		return ""
	}
	var b strings.Builder
	if attrs&windows.FILE_ATTRIBUTE_READONLY != 0 {
		b.WriteByte('R')
	}
	if attrs&windows.FILE_ATTRIBUTE_HIDDEN != 0 {
		b.WriteByte('H')
	}
	if attrs&windows.FILE_ATTRIBUTE_SYSTEM != 0 {
		b.WriteByte('S')
	}
	if attrs&windows.FILE_ATTRIBUTE_ARCHIVE != 0 {
		b.WriteByte('A')
	}
	return b.String()
}

// IsHidden reports whether a real path carries the hidden or system attribute.
// It is used to hide entries from listings unless the panel opts in.
func IsHidden(path string) bool {
	ptr, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return false
	}
	attrs, err := windows.GetFileAttributes(ptr)
	if err != nil {
		return false
	}
	return attrs&(windows.FILE_ATTRIBUTE_HIDDEN|windows.FILE_ATTRIBUTE_SYSTEM) != 0
}
