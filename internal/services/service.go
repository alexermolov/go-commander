// Package services contains the Wails-bound services exposed to the frontend:
// file browsing (FS), file operations (Ops), the viewer (Viewer), persisted
// configuration (ConfigService) and the embedded terminal (Terminal).
//
// App wires them together for the Wails lifecycle. Each bound struct embeds
// service, whose helpers are unexported so they are never exposed to the
// frontend through the bindings.
package services

import (
	"context"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// service is embedded by bound services to hold the Wails context and provide
// shared helpers.
type service struct {
	ctx context.Context
}

// startup stores the Wails context. It is unexported so Wails does not bind it.
func (s *service) startup(ctx context.Context) { s.ctx = ctx }

// context returns the Wails context, falling back to a background context
// before startup (e.g. in tests).
func (s *service) context() context.Context {
	if s.ctx != nil {
		return s.ctx
	}
	return context.Background()
}

// emit sends an event to the frontend when a context is available.
func (s *service) emit(name string, payload any) {
	if s.ctx != nil {
		runtime.EventsEmit(s.ctx, name, payload)
	}
}
