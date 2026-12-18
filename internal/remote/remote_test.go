package remote

import (
	"context"
	"errors"
	"io"
	"runtime"
	"testing"
)

func TestParse(t *testing.T) {
	cases := []struct {
		in        string
		kind      Kind
		authority string
		user      string
		rel       string
		ok        bool
	}{
		{"sftp://nas.local/", KindSFTP, "nas.local", "", "", true},
		{"sftp://nas.local/pub/docs", KindSFTP, "nas.local", "", "pub/docs", true},
		{"sftp://user@nas.local:2222/pub", KindSFTP, "nas.local:2222", "user", "pub", true},
		{"sftp://nas.local:22/pub", KindSFTP, "nas.local", "", "pub", true}, // default port stripped
		{"SFTP://NAS.Local/pub", KindSFTP, "nas.local", "", "pub", true},
		{"ftp://host/dir/", KindFTP, "host", "", "dir", true},
		{"ftps://host/dir", KindFTP, "host", "", "dir", true},
		{"webdav://dav.example.com/dav", KindWebDAV, "dav.example.com", "", "dav", true},
		{"webdavs://dav.example.com", KindWebDAV, "dav.example.com", "", "", true},
		{"dav://x/", KindWebDAV, "x", "", "", true},
		{"smb://nas/media/photo.jpg", KindSMB, "nas", "", "media/photo.jpg", true},
		{"mtp://device-1/SD card/DCIM", KindMTP, "device-1", "", "SD card/DCIM", true},
		{"smb://nas\\media\\photo.jpg", KindSMB, "nas", "", "media/photo.jpg", true}, // pasted backslashes
		// Non-remote paths.
		{in: `C:\dir\file.zip\inner`},
		{in: `\\server\share\dir`}, // UNC: handled by the OS, not remote
		{in: "/unix/path"},
		{in: "relative/path.zip"},
		{in: "http://example.com/"}, // not a file-manager scheme
	}
	for _, c := range cases {
		kind, authority, user, rel, ok := Parse(c.in)
		if ok != c.ok {
			t.Errorf("Parse(%q): ok = %v, want %v", c.in, ok, c.ok)
			continue
		}
		if !ok {
			continue
		}
		if kind != c.kind || authority != c.authority || user != c.user || rel != c.rel {
			t.Errorf("Parse(%q) = (%q, %q, %q, %q), want (%q, %q, %q, %q)",
				c.in, kind, authority, user, rel, c.kind, c.authority, c.user, c.rel)
		}
	}
}

func TestIsRemote(t *testing.T) {
	for _, p := range []string{"sftp://h/", "smb://h/s/", "mtp://d/"} {
		if !IsRemote(p) {
			t.Errorf("IsRemote(%q) = false", p)
		}
	}
	for _, p := range []string{`C:\`, `\\nas\share`, "zip://h/"} {
		if IsRemote(p) {
			t.Errorf("IsRemote(%q) = true", p)
		}
	}
}

func TestLocationRoot(t *testing.T) {
	cases := []struct {
		loc  Location
		root string
		init string
	}{
		{Location{Kind: KindSFTP, Host: "nas"}, "sftp://nas/", "sftp://nas/"},
		{Location{Kind: KindSFTP, Host: "nas", Port: 2222}, "sftp://nas:2222/", "sftp://nas:2222/"},
		{Location{Kind: KindSFTP, Host: "nas", Port: 22}, "sftp://nas/", "sftp://nas/"},
		{Location{Kind: KindFTP, Host: "h", Path: "/pub"}, "ftp://h/", "ftp://h/pub"},
		{Location{Kind: KindSMB, Host: "nas", Path: "/media/photos"}, "smb://nas/", "smb://nas/media/photos"},
	}
	for _, c := range cases {
		if got := c.loc.Root(); got != c.root {
			t.Errorf("Root() = %q, want %q", got, c.root)
		}
		if got := c.loc.InitialPath(); got != c.init {
			t.Errorf("InitialPath() = %q, want %q", got, c.init)
		}
	}
}

func TestManagerLookup(t *testing.T) {
	m := NewManager()
	m.SetLocations([]Location{
		{ID: "a", Kind: KindSFTP, Host: "nas.local"},
		{ID: "b", Kind: KindSFTP, Host: "other", Port: 2222},
		{ID: "c", Kind: KindSMB, Host: "nas.local"},
	})

	if loc, ok := m.lookup(KindSFTP, "nas.local"); !ok || loc.ID != "a" {
		t.Errorf("lookup sftp nas.local = %+v, %v", loc, ok)
	}
	// The explicit non-default port must match the ported location.
	if loc, ok := m.lookup(KindSFTP, "other:2222"); !ok || loc.ID != "b" {
		t.Errorf("lookup sftp other:2222 = %+v, %v", loc, ok)
	}
	// Kinds do not mix: smb and sftp on the same host are distinct.
	if loc, ok := m.lookup(KindSMB, "nas.local"); !ok || loc.ID != "c" {
		t.Errorf("lookup smb nas.local = %+v, %v", loc, ok)
	}
	if _, ok := m.lookup(KindFTP, "nas.local"); ok {
		t.Error("lookup ftp nas.local matched an sftp location")
	}
	if _, ok := m.lookup(KindSFTP, "unknown"); ok {
		t.Error("lookup sftp unknown matched")
	}
}

func TestResolveNoLocation(t *testing.T) {
	m := NewManager()
	_, _, err := m.Resolve(context.Background(), "sftp://nowhere.example/x")
	if !errors.Is(err, ErrNoLocation) {
		t.Errorf("Resolve error = %v, want ErrNoLocation", err)
	}
}

// TestResolveMtpStub verifies the mtp scheme reports an unsupported error on
// platforms without WPD integration rather than silently doing nothing.
func TestResolveMtpStub(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("MTP is implemented on Windows via WPD")
	}
	m := NewManager()
	_, _, err := m.Resolve(context.Background(), "mtp://pixel-8/DCIM")
	if !errors.Is(err, ErrMTPUnsupported) {
		t.Errorf("Resolve mtp error = %v, want ErrMTPUnsupported", err)
	}
}

// connCountingBackend counts Close calls to verify connection lifecycle.
type connCountingBackend struct{ closes int }

func (b *connCountingBackend) List(string) ([]Info, error)        { return nil, nil }
func (b *connCountingBackend) Stat(string) (Info, error)          { return DirInfo(""), nil }
func (b *connCountingBackend) Open(string) (io.ReadCloser, error) { return nil, errStub }
func (b *connCountingBackend) Create(string, int64) (io.WriteCloser, error) {
	return nil, errStub
}
func (b *connCountingBackend) MkdirAll(string) error       { return nil }
func (b *connCountingBackend) Remove(string) error         { return nil }
func (b *connCountingBackend) Rename(string, string) error { return nil }
func (b *connCountingBackend) Close() error                { b.closes++; return nil }

var errStub = errors.New("stub")

func TestManagerConnectionLifecycle(t *testing.T) {
	b := &connCountingBackend{}
	connectHook = func(context.Context, Location) (Backend, error) { return b, nil }
	t.Cleanup(func() { connectHook = nil })

	m := NewManager()
	m.SetLocations([]Location{{ID: "a", Kind: KindSFTP, Host: "nas"}})

	// The backend is dialed once and then reused.
	for i := 0; i < 3; i++ {
		got, _, err := m.Resolve(context.Background(), "sftp://nas/pub")
		if err != nil {
			t.Fatalf("Resolve: %v", err)
		}
		if got != Backend(b) {
			t.Fatal("Resolve returned a different backend")
		}
		if b.closes != 0 {
			t.Fatalf("backend closed after %d resolves", i)
		}
	}

	// Disconnect closes the cached connection; the next resolve dials anew.
	m.Disconnect("a")
	if b.closes != 1 {
		t.Fatalf("after Disconnect: closes = %d, want 1", b.closes)
	}
	if _, _, err := m.Resolve(context.Background(), "sftp://nas/pub"); err != nil {
		t.Fatalf("Resolve after Disconnect: %v", err)
	}

	// SetLocations with a changed location drops the cached connection.
	m.SetLocations([]Location{{ID: "a", Kind: KindSFTP, Host: "nas", Secret: "new"}})
	if b.closes != 2 {
		t.Fatalf("after SetLocations: closes = %d, want 2", b.closes)
	}

	// Close shuts every connection down.
	if _, _, err := m.Resolve(context.Background(), "sftp://nas/pub"); err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	m.Close()
	if b.closes != 3 {
		t.Fatalf("after Close: closes = %d, want 3", b.closes)
	}
}

func TestManagerFailedConnectNotCached(t *testing.T) {
	attempts := 0
	connectHook = func(context.Context, Location) (Backend, error) {
		attempts++
		return nil, errStub
	}
	t.Cleanup(func() { connectHook = nil })

	m := NewManager()
	m.SetLocations([]Location{{ID: "a", Kind: KindFTP, Host: "h"}})
	for i := 0; i < 2; i++ {
		if _, _, err := m.Resolve(context.Background(), "ftp://h/x"); !errors.Is(err, errStub) {
			t.Fatalf("Resolve attempt %d: err = %v", i, err)
		}
	}
	if attempts != 2 {
		t.Errorf("connect attempts = %d, want 2 (failures must not be cached)", attempts)
	}
}
