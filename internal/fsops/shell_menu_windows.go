//go:build windows

package fsops

import (
	"errors"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	tpmRETURNCMD   = 0x0100
	tpmLEFTALIGN   = 0x0000
	tpmRIGHTBUTTON = 0x0002
	cmfNORMAL      = 0x00000000
)

// ShowShellContextMenu opens the native Windows shell context menu for a file
// or folder. x and y are client-area coordinates in physical pixels; if either
// is negative the current cursor position is used instead.
func ShowShellContextMenu(path string, x, y int) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	// Initialise COM on this thread. Ignore S_FALSE - we still must
	// CoUninitialize to balance our call.
	_ = windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED)
	defer windows.CoUninitialize()

	item, err := createShellItem(path)
	if err != nil {
		return err
	}
	defer releaseIUnknown(unsafe.Pointer(item))

	rawCM, err := item.bindToHandler(0, &bhidSFUIObject, &iidIContextMenu)
	if err != nil {
		return err
	}
	cm := (*iContextMenu)(rawCM)
	defer cm.release()

	// The visible app window belongs to the Wails UI thread; use it only to map
	// the WebView client coordinates into screen coordinates.
	appWnd, _, _ := procGetForegroundWindow.Call()

	// Determine screen coordinates.
	var ptX, ptY int32
	if x >= 0 && y >= 0 && appWnd != 0 {
		pt := winPoint{X: int32(x), Y: int32(y)}
		ret, _, _ := procClientToScreen.Call(appWnd, uintptr(unsafe.Pointer(&pt)))
		if ret != 0 {
			ptX = pt.X
			ptY = pt.Y
		} else {
			x = -1
		}
	}
	if x < 0 || y < 0 {
		var pt winPoint
		ret, _, _ := procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
		if ret != 0 {
			ptX = pt.X
			ptY = pt.Y
		} else {
			ptX = 100
			ptY = 100
		}
	}

	// The menu owner must live on the calling thread, so create a hidden owner
	// window here (we are locked to this OS thread). Fall back to the app window
	// only if that fails.
	owner := createOwnerWindow()
	if owner != 0 {
		defer procDestroyWindow.Call(owner)
	} else {
		owner = appWnd
	}

	hmenu, _, _ := procCreatePopupMenu.Call()
	if hmenu == 0 {
		return errors.New("failed to create popup menu")
	}
	defer procDestroyMenu.Call(hmenu)

	const idCmdFirst = 1
	if err := cm.queryContextMenu(hmenu, 0, idCmdFirst, 0x7FFF, cmfNORMAL); err != nil {
		return err
	}

	if owner != 0 {
		procSetForegroundWindow.Call(owner)
	}

	cmd, _, _ := procTrackPopupMenuEx.Call(
		hmenu,
		uintptr(tpmRETURNCMD|tpmLEFTALIGN|tpmRIGHTBUTTON),
		uintptr(ptX),
		uintptr(ptY),
		owner,
		0,
	)

	if owner != 0 {
		procPostMessageW.Call(owner, 0, 0, 0)
	}

	if cmd == 0 {
		return nil // user dismissed the menu
	}

	// Parent any UI shown by the chosen command to the visible app window.
	invokeOwner := appWnd
	if invokeOwner == 0 {
		invokeOwner = owner
	}
	return cm.invokeCommand(invokeOwner, uint32(cmd)-idCmdFirst)
}
