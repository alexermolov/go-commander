package remote

import (
	"context"
	"errors"
	"io"
)

// mtpBackend is the extension point for Android-style devices over the
// Media Transfer Protocol. MTP has no Go-native transport on Windows: it
// requires the Windows Portable Devices (WPD) COM API (IPortableDevice,
// IPortableDeviceContent, IStream object transfer), which is not wired up
// in this build. The backend therefore reports a clear, actionable error
// for every operation, so "mtp://device/..." paths fail visibly instead of
// silently doing nothing.
type mtpBackend struct{}

// ErrMTPUnsupported is reported by the MTP backend.
var ErrMTPUnsupported = errors.New("MTP (Android) devices are not supported in this build: they require Windows Portable Devices (WPD) integration")

func mtpConnect(_ context.Context, _ Location) (Backend, error) {
	return nil, ErrMTPUnsupported
}

// The mtpBackend type is kept as the documented extension point for a real
// WPD-based implementation; with mtpConnect failing up front it is unused.
var _ = mtpBackend{}

func (mtpBackend) List(string) ([]Info, error)        { return nil, ErrMTPUnsupported }
func (mtpBackend) Stat(string) (Info, error)          { return Info{}, ErrMTPUnsupported }
func (mtpBackend) Open(string) (io.ReadCloser, error) { return nil, ErrMTPUnsupported }
func (mtpBackend) Create(string, int64) (io.WriteCloser, error) {
	return nil, ErrMTPUnsupported
}
func (mtpBackend) MkdirAll(string) error       { return ErrMTPUnsupported }
func (mtpBackend) Remove(string) error         { return ErrMTPUnsupported }
func (mtpBackend) Rename(string, string) error { return ErrMTPUnsupported }
func (mtpBackend) Close() error                { return nil }
