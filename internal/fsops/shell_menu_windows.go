//go:build windows

package fsops

import (
	"errors"
	"fmt"
	"runtime"
	"syscall"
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
	tpmRETURNCMD   = 0x0100
	tpmLEFTALIGN   = 0x0000
	tpmRIGHTBUTTON = 0x0002
	cmfNORMAL      = 0x00000000
	swShownormal   = 1
	wsPopup        = 0x80000000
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

var (
	iidIShellItem   = windows.GUID{Data1: 0x43826d1e, Data2: 0xe718, Data3: 0x42ee, Data4: [8]byte{0xbc, 0x55, 0xa1, 0xe2, 0x61, 0xc3, 0x7b, 0xfe}}
	iidIContextMenu = windows.GUID{Data1: 0x000214e4, Data2: 0x0000, Data3: 0x0000, Data4: [8]byte{0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}}
	bhidSFUIObject  = windows.GUID{Data1: 0x3981e225, Data2: 0xf559, Data3: 0x11d3, Data4: [8]byte{0x8e, 0x3a, 0x00, 0xc0, 0x4f, 0x68, 0x37, 0xd5}}
)

type iUnknown struct{ vtbl *iUnknownVtbl }
type iUnknownVtbl struct {
	QueryInterface uintptr
	AddRef         uintptr
	Release        uintptr
}

type iShellItem struct{ vtbl *iShellItemVtbl }
type iShellItemVtbl struct {
	QueryInterface uintptr
	AddRef         uintptr
	Release        uintptr
	BindToHandler  uintptr
	GetParent      uintptr
	GetDisplayName uintptr
	GetAttributes  uintptr
	Compare        uintptr
}

type iContextMenu struct{ vtbl *iContextMenuVtbl }
type iContextMenuVtbl struct {
	QueryInterface   uintptr
	AddRef           uintptr
	Release          uintptr
	QueryContextMenu uintptr
	InvokeCommand    uintptr
	GetCommandString uintptr
}

func hresultErr(hr uintptr) error {
	return fmt.Errorf("COM error 0x%08X", uint32(hr))
}

type winPoint struct {
	X int32
	Y int32
}

func releaseIUnknown(p unsafe.Pointer) {
	if p == nil {
		return
	}
	v := (*iUnknown)(p)
	syscall.SyscallN(v.vtbl.Release, uintptr(p))
}

func createShellItem(path string) (*iShellItem, error) {
	ppath, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	var out unsafe.Pointer
	hr, _, _ := procSHCreateItemFromParsingName.Call(
		uintptr(unsafe.Pointer(ppath)),
		0,
		uintptr(unsafe.Pointer(&iidIShellItem)),
		uintptr(unsafe.Pointer(&out)),
	)
	if int32(hr) < 0 {
		return nil, hresultErr(hr)
	}
	return (*iShellItem)(out), nil
}

func (o *iShellItem) bindToHandler(pbc uintptr, bhid, riid *windows.GUID) (unsafe.Pointer, error) {
	var out unsafe.Pointer
	hr, _, _ := syscall.SyscallN(o.vtbl.BindToHandler,
		uintptr(unsafe.Pointer(o)),
		pbc,
		uintptr(unsafe.Pointer(bhid)),
		uintptr(unsafe.Pointer(riid)),
		uintptr(unsafe.Pointer(&out)),
	)
	if int32(hr) < 0 {
		return nil, hresultErr(hr)
	}
	return out, nil
}

func (cm *iContextMenu) queryContextMenu(hmenu uintptr, indexMenu, idCmdFirst, idCmdLast, uFlags uint32) error {
	hr, _, _ := syscall.SyscallN(cm.vtbl.QueryContextMenu,
		uintptr(unsafe.Pointer(cm)),
		hmenu,
		uintptr(indexMenu),
		uintptr(idCmdFirst),
		uintptr(idCmdLast),
		uintptr(uFlags),
	)
	if int32(hr) < 0 {
		return hresultErr(hr)
	}
	return nil
}

func (cm *iContextMenu) invokeCommand(hwnd uintptr, cmdOffset uint32) error {
	type cmInvokeCommandInfo struct {
		cbSize       uint32
		fMask        uint32
		hwnd         uintptr
		lpVerb       uintptr
		lpParameters uintptr
		lpDirectory  uintptr
		nShow        int32
		dwHotKey     uint32
		hMonitor     uintptr
	}
	ici := cmInvokeCommandInfo{
		cbSize: uint32(unsafe.Sizeof(cmInvokeCommandInfo{})),
		hwnd:   hwnd,
		lpVerb: uintptr(cmdOffset),
		nShow:  swShownormal,
	}
	hr, _, _ := syscall.SyscallN(cm.vtbl.InvokeCommand,
		uintptr(unsafe.Pointer(cm)),
		uintptr(unsafe.Pointer(&ici)),
	)
	if int32(hr) < 0 {
		return hresultErr(hr)
	}
	return nil
}

func (cm *iContextMenu) release() {
	if cm != nil {
		syscall.SyscallN(cm.vtbl.Release, uintptr(unsafe.Pointer(cm)))
	}
}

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
