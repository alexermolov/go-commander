//go:build !windows

package fsops

// Drive describes a mounted volume.
type Drive struct {
	Path  string `json:"path"`
	Label string `json:"label"`
	Kind  string `json:"kind"`
	Total int64  `json:"total"`
	Free  int64  `json:"free"`
}

// Drives lists mounted volumes (only the root on non-Windows platforms).
func Drives() []Drive {
	return []Drive{{Path: "/", Label: "root", Kind: "fixed"}}
}
