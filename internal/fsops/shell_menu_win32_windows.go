//go:build windows

package fsops

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32 = windows.NewLazySystemDLL("user32.dll")

	procGetForegroundWindow         = user32.NewProc("GetForegroundWindow")
	procGetCursorPos                = user32.NewProc("GetCursorPos")
	procClientToScreen              = user32.NewProc("ClientToScreen")
	procCreatePopupMenu             = user32.NewProc("CreatePopupMenu")
	procDestroyMenu                 = user32.NewProc("DestroyMenu")
	procTrackPopupMenuEx            = user32.NewProc("TrackPopupMenuEx")
	procSetForegroundWindow         = user32.NewProc("SetForegroundWindow")
	procPostMessageW                = user32.NewProc("PostMessageW")
	procCreateWindowExW             = user32.NewProc("CreateWindowExW")
	procDestroyWindow               = user32.NewProc("DestroyWindow")
	procGetModuleHandleW            = kernel32.NewProc("GetModuleHandleW")
	procSHCreateItemFromParsingName = shell32.NewProc("SHCreateItemFromParsingName")
)

const (
	wsPopup = 0x80000000
)

// createOwnerWindow creates a hidden "STATIC" window owned by the calling
// thread. Wails runs bound methods on a worker goroutine, so the visible app
// window belongs to a different thread; TrackPopupMenuEx requires an owner
// window on the calling thread or the menu is never shown.
func createOwnerWindow() uintptr {
	className, err := windows.UTF16PtrFromString("STATIC")
	if err != nil {
		return 0
	}
	windowName, err := windows.UTF16PtrFromString("")
	if err != nil {
		return 0
	}
	hInstance, _, _ := procGetModuleHandleW.Call(0)
	hwnd, _, _ := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(windowName)),
		wsPopup,
		0, 0, 0, 0,
		0, 0,
		hInstance,
		0,
	)
	return hwnd
}
