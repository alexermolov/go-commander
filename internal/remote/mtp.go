package remote

import "errors"

// MTPDevice is an Android-style device reachable over the Media Transfer
// Protocol through the Windows Portable Devices (WPD) API.
type MTPDevice struct {
	// Path is the ready-to-navigate URI root of the device, e.g. "mtp://<id>/".
	// The device identifier is hex-encoded so it is safe for the URI authority.
	Path string `json:"path"`
	// Name is the device's friendly name.
	Name string `json:"name"`
}

// ErrMTPUnsupported is reported when the build cannot talk to MTP devices.
var ErrMTPUnsupported = errors.New("MTP (Android) devices are not supported in this build: they require Windows Portable Devices (WPD) integration")
