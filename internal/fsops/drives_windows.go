//go:build windows

package fsops

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

// Drive describes a mounted volume.
type Drive struct {
	Path  string `json:"path"`  // e.g. "C:\"
	Label string `json:"label"` // volume label
	Kind  string `json:"kind"`  // fixed|removable|network|cdrom|ram|unknown
	Total int64  `json:"total"`
	Free  int64  `json:"free"`
}

var (
	kernel32               = windows.NewLazySystemDLL("kernel32.dll")
	procGetLogicalDrives   = kernel32.NewProc("GetLogicalDrives")
	procGetVolumeInfo      = kernel32.NewProc("GetVolumeInformationW")
	procGetDiskFreeSpaceEx = kernel32.NewProc("GetDiskFreeSpaceExW")
	procGetDriveType       = kernel32.NewProc("GetDriveTypeW")
)

// Drives lists the currently available logical drives.
func Drives() []Drive {
	mask, _, _ := procGetLogicalDrives.Call()
	out := make([]Drive, 0, 8)
	for i := 0; i < 26; i++ {
		if mask&(1<<uint(i)) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		d := Drive{Path: root, Kind: driveKind(root)}

		ptr, err := windows.UTF16PtrFromString(root)
		if err == nil {
			var volName [windows.MAX_PATH + 1]uint16
			var fsName [windows.MAX_PATH + 1]uint16
			var serial, maxComp, flags uint32
			ret, _, _ := procGetVolumeInfo.Call(
				uintptr(unsafe.Pointer(ptr)),
				uintptr(unsafe.Pointer(&volName[0])),
				uintptr(len(volName)),
				uintptr(unsafe.Pointer(&serial)),
				uintptr(unsafe.Pointer(&maxComp)),
				uintptr(unsafe.Pointer(&flags)),
				uintptr(unsafe.Pointer(&fsName[0])),
				uintptr(len(fsName)),
			)
			if ret != 0 {
				d.Label = windows.UTF16ToString(volName[:])
			}

			var freeAvail, total, totalFree uint64
			ret, _, _ = procGetDiskFreeSpaceEx.Call(
				uintptr(unsafe.Pointer(ptr)),
				uintptr(unsafe.Pointer(&freeAvail)),
				uintptr(unsafe.Pointer(&total)),
				uintptr(unsafe.Pointer(&totalFree)),
			)
			if ret != 0 {
				d.Free = int64(freeAvail)
				d.Total = int64(total)
			}
		}
		out = append(out, d)
	}
	return out
}

func driveKind(root string) string {
	ptr, err := windows.UTF16PtrFromString(root)
	if err != nil {
		return "unknown"
	}
	t, _, _ := procGetDriveType.Call(uintptr(unsafe.Pointer(ptr)))
	switch t {
	case 2:
		return "removable"
	case 3:
		return "fixed"
	case 4:
		return "network"
	case 5:
		return "cdrom"
	case 6:
		return "ram"
	default:
		return "unknown"
	}
}
