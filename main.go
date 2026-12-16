package main

import (
	"context"
	"embed"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	fsSvc := &FS{}
	opsSvc := NewOps()
	viewerSvc := &Viewer{}
	configSvc := &ConfigService{}
	terminalSvc := &Terminal{}

	err := wails.Run(&options.App{
		Title:     "Go Commander",
		Width:     1360,
		Height:    860,
		MinWidth:  900,
		MinHeight: 560,
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		BackgroundColour: &options.RGBA{R: 24, G: 24, B: 28, A: 1},
		OnStartup: func(ctx context.Context) {
			fsSvc.startup(ctx)
			opsSvc.startup(ctx)
			viewerSvc.startup(ctx)
			configSvc.startup(ctx)
			terminalSvc.startup(ctx)
		},
		Bind: []interface{}{
			fsSvc,
			opsSvc,
			viewerSvc,
			configSvc,
			terminalSvc,
		},
	})
	if err != nil {
		println("Error:", err.Error())
	}
}
