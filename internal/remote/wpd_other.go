//go:build !windows

package remote

import "context"

// MTPDevices lists connected MTP devices. It is empty on non-Windows
// platforms, where the WPD API is unavailable.
func MTPDevices() []MTPDevice { return nil }

func mtpConnect(_ context.Context, _ Location) (Backend, error) {
	return nil, ErrMTPUnsupported
}
