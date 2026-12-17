//go:build windows

package fsops

import (
	"golang.org/x/sys/windows"
)

func applyPermissions(srcReal, dst string, entry planEntry) error {
	if entry.isLink || srcReal == "" {
		return nil
	}
	pSrc, err := windows.UTF16PtrFromString(srcReal)
	if err != nil {
		return nil
	}
	srcAttrs, err := windows.GetFileAttributes(pSrc)
	if err != nil {
		return nil
	}

	pDst, err := windows.UTF16PtrFromString(dst)
	if err != nil {
		return nil
	}
	dstAttrs, err := windows.GetFileAttributes(pDst)
	if err != nil {
		return nil
	}

	// Remove read-only on destination so SetFileAttributes won't fail when we
	// need to change other attributes.
	if dstAttrs&windows.FILE_ATTRIBUTE_READONLY != 0 {
		_ = windows.SetFileAttributes(pDst, dstAttrs&^windows.FILE_ATTRIBUTE_READONLY)
		dstAttrs &^= windows.FILE_ATTRIBUTE_READONLY
	}

	mask := uint32(windows.FILE_ATTRIBUTE_READONLY | windows.FILE_ATTRIBUTE_HIDDEN | windows.FILE_ATTRIBUTE_SYSTEM | windows.FILE_ATTRIBUTE_ARCHIVE)
	newAttrs := (dstAttrs & ^mask) | (srcAttrs & mask)
	if newAttrs != dstAttrs {
		return windows.SetFileAttributes(pDst, newAttrs)
	}
	return nil
}
