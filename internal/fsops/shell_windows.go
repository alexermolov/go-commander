//go:build windows

package fsops

import (
	"errors"
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

// shFileOpStruct mirrors SHFILEOPSTRUCTW from shellapi.h.
type shFileOpStruct struct {
	hwnd                  uintptr
	wFunc                 uint32
	pFrom                 *uint16
	pTo                   *uint16
	fFlags                uint16
	fAnyOperationsAborted int32
	hNameMappings         uintptr
	lpszProgressTitle     *uint16
}

const (
	foDelete          = 3
	fofSilent         = 0x0004
	fofNoConfirmation = 0x0010
	fofAllowUndo      = 0x0040
	fofNoErrorUI      = 0x0400
)

var (
	shell32              = windows.NewLazySystemDLL("shell32.dll")
	procSHFileOperationW = shell32.NewProc("SHFileOperationW")
	procShellExecuteW    = shell32.NewProc("ShellExecuteW")
)

// recycle sends paths to the recycle bin.
func recycle(paths []string) error {
	// Double-NUL-terminated list of NUL-terminated strings.
	var from []uint16
	for _, p := range paths {
		u, err := windows.UTF16FromString(p)
		if err != nil {
			return fmt.Errorf("%s: %w", p, err)
		}
		from = append(from, u...)
	}
	from = append(from, 0)

	op := shFileOpStruct{
		wFunc:  foDelete,
		pFrom:  &from[0],
		fFlags: fofAllowUndo | fofNoConfirmation | fofSilent | fofNoErrorUI,
	}
	ret, _, _ := procSHFileOperationW.Call(uintptr(unsafe.Pointer(&op)))
	if ret != 0 {
		return fmt.Errorf("shell delete failed (code %d)", ret)
	}
	if op.fAnyOperationsAborted != 0 {
		return errors.New("delete aborted")
	}
	return nil
}

// ShellOpen opens a file with its default application.
func ShellOpen(path string) error {
	verb, err := windows.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	file, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	const swShowNormal = 1
	ret, _, _ := procShellExecuteW.Call(
		0,
		uintptr(unsafe.Pointer(verb)),
		uintptr(unsafe.Pointer(file)),
		0,
		0,
		swShowNormal,
	)
	if ret <= 32 {
		return fmt.Errorf("cannot open %q (code %d)", path, ret)
	}
	return nil
}
