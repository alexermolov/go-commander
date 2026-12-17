//go:build windows

package fsops

import "golang.org/x/sys/windows"

func createSymlink(target, link string, linkIsDir bool) error {
	var flags uint32 = 0x2 // SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE
	if linkIsDir {
		flags |= windows.SYMBOLIC_LINK_FLAG_DIRECTORY
	}
	pLink, err := windows.UTF16PtrFromString(link)
	if err != nil {
		return err
	}
	pTarget, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	return windows.CreateSymbolicLink(pLink, pTarget, flags)
}
