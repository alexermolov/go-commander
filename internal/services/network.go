package services

import (
	"go-commander/internal/remote"
)

// Network is the bound service managing saved network locations
// (SFTP/FTP/WebDAV/SMB) and their connections. Locations carry the
// credentials; paths like "sftp://host/dir" are resolved against them by the
// remote manager that the vfs layer consults.
type Network struct {
	service
}

// SetLocations replaces the saved network locations, dropping connections
// whose location disappeared or changed. It returns an error message or "".
func (s *Network) SetLocations(locs []remote.Location) string {
	remote.Default().SetLocations(locs)
	return ""
}

// Locations returns the currently saved network locations.
func (s *Network) Locations() []remote.Location {
	return remote.Default().Locations()
}

// Test dials a location and checks that its root (or initial path) is
// reachable, closing the connection again. It returns an error message or "".
func (s *Network) Test(loc remote.Location) string {
	if err := remote.Default().Test(s.context(), loc); err != nil {
		return err.Error()
	}
	return ""
}

// Disconnect closes the cached connection of a location (if any) so the next
// access reconnects with fresh credentials.
func (s *Network) Disconnect(id string) string {
	remote.Default().Disconnect(id)
	return ""
}

// DisconnectAll closes every cached network connection.
func (s *Network) DisconnectAll() string {
	remote.Default().Close()
	return ""
}
