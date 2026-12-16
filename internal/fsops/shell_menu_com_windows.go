//go:build windows

package fsops

import (
	"fmt"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	swShownormal = 1
)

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
