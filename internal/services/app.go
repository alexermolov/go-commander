package services

import (
	"context"

	"go-commander/internal/remote"
)

// App aggregates the bound services and wires them into the Wails lifecycle.
// App itself is never passed to options.App.Bind, so its methods (such as
// Startup) are not exposed to the frontend.
type App struct {
	FS       *FS
	Ops      *Ops
	Viewer   *Viewer
	Config   *ConfigService
	Terminal *Terminal
	Network  *Network
}

// NewApp constructs all bound services.
func NewApp() *App {
	return &App{
		FS:       &FS{},
		Ops:      NewOps(),
		Viewer:   NewViewer(),
		Config:   &ConfigService{},
		Terminal: &Terminal{},
		Network:  &Network{},
	}
}

// Startup is called by Wails when the application starts.
func (a *App) Startup(ctx context.Context) {
	a.FS.startup(ctx)
	a.Ops.startup(ctx)
	a.Viewer.startup(ctx)
	a.Config.startup(ctx)
	a.Terminal.startup(ctx)
}

// Shutdown is called by Wails when the application is closing.
func (a *App) Shutdown(ctx context.Context) {
	a.FS.close()
	a.Terminal.StopAll()
	// Close cached network connections (SFTP/FTP/WebDAV/SMB) politely.
	remote.Default().Close()
}

// Bindings returns the services to register with options.App.Bind.
func (a *App) Bindings() []interface{} {
	return []interface{}{a.FS, a.Ops, a.Viewer, a.Config, a.Terminal, a.Network}
}
