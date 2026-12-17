//go:build windows

package vfs

import (
	"strings"

	"golang.org/x/sys/windows"
)

// Attributes returns the Windows file attributes of a real path as a short
// letter string (R — read-only, H — hidden, S — system, A — archive,
// D — directory, L — reparse point). It returns "" for unsupported paths.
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
	if attrs&windows.FILE_ATTRIBUTE_DIRECTORY != 0 {
		b.WriteByte('D')
	}
	if attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		b.WriteByte('L')
	}
	return b.String()
}
