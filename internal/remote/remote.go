// Package remote provides network file system access (SFTP, FTP, WebDAV,
// SMB) and Android MTP devices behind a uniform URI-style path syntax:
//
//	scheme://host[:port]/path
//
// A saved Location carries the credentials for a host. Paths are resolved by
// matching their scheme and authority (host[:port]) against the saved
// locations; the remainder of the path is handed to the protocol backend as a
// slash-separated path relative to the location root ("" denotes the root).
//
// For SMB the first path segment is the share name, so "smb://nas/media/doc.pdf"
// addresses the file "doc.pdf" inside the share "media" on host "nas"; the
// root "smb://nas/" lists the available shares.
//
// The "mtp" scheme addresses Android-style devices over the Windows Portable
// Devices API. Device IDs are hex-encoded so they survive the URI authority
// parsing; the authority is the encoded PnP device path and each device gets
// its own cached connection.
//
// UNC paths (\\server\share\...) are intentionally not handled here: they
// already work through the OS file system layer.
package remote

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Kind identifies a network protocol.
type Kind string

const (
	KindSFTP   Kind = "sftp"
	KindFTP    Kind = "ftp"
	KindWebDAV Kind = "webdav"
	KindSMB    Kind = "smb"
	KindMTP    Kind = "mtp"
)

// schemeAliases maps URI schemes to kinds. The TLS-bearing aliases (ftps,
// webdavs) map to the base kind; TLS is a property of the saved location.
var schemeAliases = map[string]Kind{
	"sftp":    KindSFTP,
	"ssh":     KindSFTP,
	"ftp":     KindFTP,
	"ftps":    KindFTP,
	"webdav":  KindWebDAV,
	"webdavs": KindWebDAV,
	"dav":     KindWebDAV,
	"davs":    KindWebDAV,
	"smb":     KindSMB,
	"mtp":     KindMTP,
}

// DefaultPort returns the conventional port for the kind (0 when there is
// none, as for MTP).
func (k Kind) DefaultPort() int {
	switch k {
	case KindSFTP:
		return 22
	case KindFTP:
		return 21
	case KindWebDAV:
		return 80
	case KindSMB:
		return 445
	}
	return 0
}

// Location is a saved network connection with its credentials.
type Location struct {
	ID   string `json:"id"`
	Name string `json:"name"` // display label (defaults to host)
	Kind Kind   `json:"kind"`
	Host string `json:"host"`
	Port int    `json:"port,omitempty"` // 0 = protocol default
	// User and Secret are the login credentials. Secret is the password
	// (or private-key passphrase for SFTP); it is stored in the local
	// config file, like the rest of the session state.
	User   string `json:"user,omitempty"`
	Secret string `json:"secret,omitempty"`
	// KeyPath is an optional private key file used instead of the password
	// (SFTP only).
	KeyPath string `json:"keyPath,omitempty"`
	// Path is the initial directory to open when the location is picked:
	// a server-absolute path (SFTP/FTP/WebDAV) or "/share/subdir" (SMB).
	Path string `json:"path,omitempty"`
	// Secure selects the TLS variant of the protocol (FTP: explicit TLS,
	// WebDAV: https).
	Secure bool `json:"secure,omitempty"`
}

// hostPort returns "host" or "host:port" (port included only when it differs
// from the protocol default).
func (l Location) hostPort() string {
	if l.Port != 0 && l.Port != l.Kind.DefaultPort() {
		return net.JoinHostPort(l.Host, strconv.Itoa(l.Port))
	}
	return l.Host
}

// Root returns the URI prefix of the location: the path a panel navigates to.
func (l Location) Root() string {
	return string(l.Kind) + "://" + l.hostPort() + "/"
}

// InitialPath returns the URI of the directory the location opens initially.
func (l Location) InitialPath() string {
	p := strings.Trim(l.Path, "/")
	if p == "" {
		return l.Root()
	}
	return l.Root() + p
}

// Label returns the display name of the location.
func (l Location) Label() string {
	if l.Name != "" {
		return l.Name
	}
	return l.Host
}

// Info describes a remote entry. It implements fs.FileInfo so callers can
// pass it to helpers expecting standard file info.
type Info struct {
	name    string
	size    int64
	mode    os.FileMode
	modTime time.Time
}

func (i Info) Name() string       { return i.name }
func (i Info) Size() int64        { return i.size }
func (i Info) Mode() os.FileMode  { return i.mode }
func (i Info) ModTime() time.Time { return i.modTime }
func (i Info) IsDir() bool        { return i.mode.IsDir() }
func (i Info) Sys() any           { return nil }

// DirInfo returns an Info describing a directory entry.
func DirInfo(name string) Info {
	return Info{name: name, mode: os.ModeDir | 0o755, modTime: time.Now()}
}

// infoFrom converts a standard FileInfo to an Info.
func infoFrom(fi os.FileInfo, name string) Info {
	if name == "" {
		name = fi.Name()
	}
	mode := fi.Mode()
	if mode == 0 {
		if fi.IsDir() {
			mode = os.ModeDir | 0o755
		} else {
			mode = 0o644
		}
	}
	return Info{name: name, size: fi.Size(), mode: mode, modTime: fi.ModTime()}
}

// Backend is the protocol adapter for one location. Paths are
// slash-separated and relative to the location root ("" is the root itself).
// All methods may be called from multiple goroutines; backends that require
// serialization (FTP) do it internally.
type Backend interface {
	List(p string) ([]Info, error)
	Stat(p string) (Info, error)
	Open(p string) (io.ReadCloser, error)
	// Create opens p for writing, truncating it when it exists. size is a
	// hint of the final size (-1 when unknown) used by protocols that need
	// it up front (WebDAV without chunked upload).
	Create(p string, size int64) (io.WriteCloser, error)
	MkdirAll(p string) error
	// Remove deletes a file or an empty directory.
	Remove(p string) error
	Rename(oldp, newp string) error
	Close() error
}

// ErrNoLocation reports a remote path whose host has no saved credentials.
var ErrNoLocation = errors.New("no saved network location matches this host")

// Manager resolves remote paths to backends and caches open connections.
type Manager struct {
	mu    sync.Mutex
	locs  []Location
	conns map[string]*conn
}

type conn struct {
	mu sync.Mutex
	b  Backend
}

// NewManager creates an empty manager.
func NewManager() *Manager {
	return &Manager{conns: make(map[string]*conn)}
}

var defaultMgr = NewManager()

// Default returns the process-wide manager used by the vfs layer.
func Default() *Manager { return defaultMgr }

// Locations returns the saved locations.
func (m *Manager) Locations() []Location {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Location, len(m.locs))
	copy(out, m.locs)
	return out
}

// SetLocations replaces the saved locations and drops cached connections
// whose location disappeared or changed (credentials may have been edited).
func (m *Manager) SetLocations(locs []Location) {
	m.mu.Lock()
	defer m.mu.Unlock()
	current := make(map[string]Location, len(locs))
	for _, l := range locs {
		current[l.ID] = l
	}
	for _, old := range m.locs {
		// Locations are plain value types, so a straight comparison
		// detects edits to credentials, host or port.
		if c, ok := m.conns[old.ID]; ok && current[old.ID] != old {
			m.dropConn(old.ID, c)
		}
	}
	for id, c := range m.conns {
		if _, ok := current[id]; !ok {
			m.dropConn(id, c)
		}
	}
	m.locs = append([]Location(nil), locs...)
}

// dropConn closes and forgets a cached connection. m.mu must be held.
func (m *Manager) dropConn(id string, c *conn) {
	delete(m.conns, id)
	c.mu.Lock()
	if c.b != nil {
		_ = c.b.Close()
		c.b = nil
	}
	c.mu.Unlock()
}

// Disconnect closes the cached connection of a location (if any) so the next
// access reconnects.
func (m *Manager) Disconnect(id string) {
	m.mu.Lock()
	c := m.conns[id]
	delete(m.conns, id)
	m.mu.Unlock()
	if c != nil {
		c.mu.Lock()
		if c.b != nil {
			_ = c.b.Close()
			c.b = nil
		}
		c.mu.Unlock()
	}
}

// Close closes every cached connection.
func (m *Manager) Close() {
	m.mu.Lock()
	conns := m.conns
	m.conns = make(map[string]*conn)
	m.mu.Unlock()
	for _, c := range conns {
		c.mu.Lock()
		if c.b != nil {
			_ = c.b.Close()
			c.b = nil
		}
		c.mu.Unlock()
	}
}

// IsRemote reports whether vpath uses a supported network scheme.
func IsRemote(vpath string) bool {
	_, _, _, _, ok := Parse(vpath)
	return ok
}

// Parse splits a remote path into kind, authority (host[:port], lowercase),
// user (from the URI userinfo, if any) and the path relative to the root
// (slash-separated, "" for the root itself). ok is false for local paths and
// unknown schemes.
func Parse(vpath string) (kind Kind, authority, user, rel string, ok bool) {
	i := strings.Index(vpath, "://")
	if i <= 0 {
		return "", "", "", "", false
	}
	k, known := schemeAliases[strings.ToLower(vpath[:i])]
	if !known {
		return "", "", "", "", false
	}
	rest := vpath[i+3:]
	// A Windows path pasted after the scheme counts as separators too.
	rest = strings.ReplaceAll(rest, "\\", "/")
	authorityPart := rest
	pathPart := ""
	if s := strings.IndexByte(rest, '/'); s >= 0 {
		authorityPart = rest[:s]
		pathPart = rest[s:]
	}
	if at := strings.LastIndexByte(authorityPart, '@'); at >= 0 {
		user = authorityPart[:at]
		authorityPart = authorityPart[at+1:]
	}
	authority = strings.ToLower(authorityPart)
	// Strip an explicit default port so "sftp://host:22/" matches the
	// location for "host".
	if dp := k.DefaultPort(); dp != 0 {
		if h, p, err := net.SplitHostPort(authority); err == nil && p == strconv.Itoa(dp) {
			authority = strings.ToLower(h)
		}
	}
	rel = strings.Trim(pathPart, "/")
	if rel == "." || rel == ".." {
		rel = ""
	}
	return k, authority, user, rel, true
}

// lookup finds the saved location for a kind and authority.
func (m *Manager) lookup(kind Kind, authority string) (Location, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, l := range m.locs {
		if l.Kind != kind {
			continue
		}
		if strings.EqualFold(l.hostPort(), authority) || strings.EqualFold(l.Host, authority) {
			return l, true
		}
	}
	return Location{}, false
}

// Resolve maps a remote path to its backend and the root-relative path.
func (m *Manager) Resolve(ctx context.Context, vpath string) (Backend, string, error) {
	kind, authority, _, rel, ok := Parse(vpath)
	if !ok {
		return nil, "", fmt.Errorf("%s: not a network path", vpath)
	}
	loc, found := m.lookup(kind, authority)
	if !found {
		if kind == KindMTP {
			// MTP has no credentials; hand the pseudo-location to
			// the backend so it can report its capabilities. The ID is
			// derived from the device so each device gets its own
			// cached connection.
			loc = Location{ID: "mtp://" + authority, Kind: KindMTP, Host: authority}
		} else {
			return nil, "", fmt.Errorf("%s: %w (%s://)", vpath, ErrNoLocation, kind)
		}
	}
	b, err := m.backendFor(ctx, loc)
	if err != nil {
		return nil, "", err
	}
	return b, rel, nil
}

// backendFor returns the cached backend for a location, dialing on first use.
func (m *Manager) backendFor(ctx context.Context, loc Location) (Backend, error) {
	m.mu.Lock()
	c := m.conns[loc.ID]
	if c == nil {
		c = &conn{}
		m.conns[loc.ID] = c
	}
	m.mu.Unlock()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.b != nil {
		return c.b, nil
	}
	b, err := connect(ctx, loc)
	if err != nil {
		// Drop the failed attempt so the next call can retry.
		m.mu.Lock()
		delete(m.conns, loc.ID)
		m.mu.Unlock()
		return nil, err
	}
	c.b = b
	return b, nil
}

// connect dials a location, dispatching on the protocol kind.
func connect(ctx context.Context, loc Location) (Backend, error) {
	if connectHook != nil {
		return connectHook(ctx, loc)
	}
	switch loc.Kind {
	case KindSFTP:
		return sftpConnect(ctx, loc)
	case KindFTP:
		return ftpConnect(ctx, loc)
	case KindWebDAV:
		return webdavConnect(ctx, loc)
	case KindSMB:
		return smbConnect(ctx, loc)
	case KindMTP:
		return mtpConnect(ctx, loc)
	}
	return nil, fmt.Errorf("unsupported network protocol: %s", loc.Kind)
}

// Test dials a location, checks that its root (or initial path) is reachable
// and closes the connection again. It is used by the connection dialog.
func (m *Manager) Test(ctx context.Context, loc Location) error {
	b, err := connect(ctx, loc)
	if err != nil {
		return err
	}
	defer b.Close()
	p := strings.Trim(loc.Path, "/")
	if loc.Kind == KindSMB && p != "" {
		// Stat through the share, dropping the share name.
		p = strings.Join(strings.Split(p, "/")[1:], "/")
	}
	_, err = b.Stat(p)
	return err
}

// dialTimeout bounds how long a connection attempt may take.
const dialTimeout = 12 * time.Second

// connectHook lets tests substitute the dial step.
var connectHook func(ctx context.Context, loc Location) (Backend, error)

// pipeWriteCloser adapts a push-style upload (protocols without random-access
// writes, like FTP and WebDAV) to an io.WriteCloser: data streams through a
// pipe to a goroutine that performs the upload; Close waits for it.
type pipeWriteCloser struct {
	pw   *io.PipeWriter
	done chan error
	once sync.Once
	err  error
}

// pipeWriter runs push in a goroutine consuming a pipe reader and returns the
// writing end. Closing the returned writer waits for push to finish.
func pipeWriter(push func(io.Reader) error) io.WriteCloser {
	pr, pw := io.Pipe()
	done := make(chan error, 1)
	go func() { done <- push(pr) }()
	return &pipeWriteCloser{pw: pw, done: done}
}

func (w *pipeWriteCloser) Write(p []byte) (int, error) { return w.pw.Write(p) }

func (w *pipeWriteCloser) Close() error {
	w.once.Do(func() {
		w.err = w.pw.Close()
		if err := <-w.done; w.err == nil {
			w.err = err
		}
	})
	return w.err
}
