package services

import (
	"encoding/json"
	"os"
	"path/filepath"

	"go-commander/internal/remote"
)

// ConfigService persists bookmarks and the last session.
type ConfigService struct {
	service
}

// Bookmark is a quick navigation entry (Ctrl+D hotlist).
type Bookmark struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Path  string `json:"path"`
}

// AppConfig is the persisted application configuration.
type AppConfig struct {
	Bookmarks []Bookmark        `json:"bookmarks"`
	Locations []remote.Location `json:"locations,omitempty"`
	Session   json.RawMessage   `json:"session,omitempty"`
}

func configPath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "go-commander", "config.json")
}

// Load returns the saved configuration (empty when none exists).
func (s *ConfigService) Load() AppConfig {
	var cfg AppConfig
	data, err := os.ReadFile(configPath())
	if err != nil {
		return cfg
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return AppConfig{}
	}
	return cfg
}

// Save persists the configuration atomically.
func (s *ConfigService) Save(cfg AppConfig) string {
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err.Error()
	}
	path := configPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err.Error()
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err.Error()
	}
	if err := os.Rename(tmp, path); err != nil {
		return err.Error()
	}
	return ""
}
