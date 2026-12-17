//go:build windows

package vfs

import (
	"strings"

	"golang.org/x/sys/windows"
)

// Attributes returns the Windows file attributes of a real path as a short
// letter string. A folder shows D; files and folders may also carry R
// (read-only), H (hidden), S (system), A (archive), L (reparse point/symlink),
// C (compressed), E (encrypted), O (offline), T (temporary) or I (not
// content-indexed). It returns "" when the path cannot be inspected.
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
	add := func(flag uint32, letter byte) {
		if attrs&flag != 0 {
			b.WriteByte(letter)
		}
	}
	add(windows.FILE_ATTRIBUTE_DIRECTORY, 'D')
	add(windows.FILE_ATTRIBUTE_READONLY, 'R')
	add(windows.FILE_ATTRIBUTE_HIDDEN, 'H')
	add(windows.FILE_ATTRIBUTE_SYSTEM, 'S')
	add(windows.FILE_ATTRIBUTE_ARCHIVE, 'A')
	add(windows.FILE_ATTRIBUTE_REPARSE_POINT, 'L')
	add(windows.FILE_ATTRIBUTE_COMPRESSED, 'C')
	add(windows.FILE_ATTRIBUTE_ENCRYPTED, 'E')
	add(windows.FILE_ATTRIBUTE_OFFLINE, 'O')
	add(windows.FILE_ATTRIBUTE_TEMPORARY, 'T')
	add(windows.FILE_ATTRIBUTE_NOT_CONTENT_INDEXED, 'I')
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
