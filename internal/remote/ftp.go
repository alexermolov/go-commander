package remote

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/textproto"
	"os"
	"strconv"
	"strings"
	"sync"

	ftp "github.com/jlaffaye/ftp"
)

// ftpBackend speaks FTP. A single control connection supports only one
// in-flight data transfer and must not be used concurrently, so every
// backend call — including the whole lifetime of a download or upload
// stream — is serialized through mu.
type ftpBackend struct {
	mu sync.Mutex
	c  *ftp.ServerConn
}

func ftpConnect(ctx context.Context, loc Location) (Backend, error) {
	port := loc.Port
	if port == 0 {
		port = KindFTP.DefaultPort()
	}
	addr := net.JoinHostPort(loc.Host, strconv.Itoa(port))

	opts := []ftp.DialOption{
		ftp.DialWithContext(ctx),
		ftp.DialWithTimeout(dialTimeout),
	}
	if loc.Secure {
		// Explicit TLS (AUTH TLS): the common "FTP over TLS" setup.
		opts = append(opts, ftp.DialWithExplicitTLS(&tls.Config{
			ServerName:         loc.Host,
			InsecureSkipVerify: true, // file-manager convenience, like interactive clients
		}))
	}
	conn, err := ftp.Dial(addr, opts...)
	if err != nil {
		return nil, fmt.Errorf("connect %s: %w", addr, err)
	}
	if err := conn.Login(loc.User, loc.Secret); err != nil {
		conn.Quit()
		return nil, fmt.Errorf("login %s: %w", addr, err)
	}
	// Binary mode so files transfer byte-exact.
	if err := conn.Type(ftp.TransferTypeBinary); err != nil {
		conn.Quit()
		return nil, fmt.Errorf("set binary mode: %w", err)
	}
	return &ftpBackend{c: conn}, nil
}

// ftpPath maps a root-relative path to a server-absolute path.
func ftpPath(p string) string {
	p = strings.Trim(p, "/")
	if p == "" {
		return "/"
	}
	return "/" + p
}

// withLock runs fn while holding the connection lock.
func (b *ftpBackend) withLock(fn func() error) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return fn()
}

// lockedStream keeps the connection locked for the lifetime of a data
// transfer so no other command interleaves with it.
type lockedStream struct {
	rc     io.ReadCloser
	unlock func()
}

func (s *lockedStream) Read(p []byte) (int, error) { return s.rc.Read(p) }

func (s *lockedStream) Close() error {
	err := s.rc.Close()
	s.unlock()
	return err
}

func (b *ftpBackend) List(p string) ([]Info, error) {
	var out []Info
	err := b.withLock(func() error {
		entries, err := b.c.List(ftpPath(p))
		if err != nil {
			return err
		}
		out = make([]Info, 0, len(entries))
		for _, e := range entries {
			if e.Name == "." || e.Name == ".." {
				continue
			}
			out = append(out, ftpInfo(e))
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ftpInfo converts a protocol entry, guessing a sensible file mode.
func ftpInfo(e *ftp.Entry) Info {
	mode := os.FileMode(0o644)
	switch e.Type {
	case ftp.EntryTypeFolder:
		mode = os.ModeDir | 0o755
	case ftp.EntryTypeLink:
		mode = os.ModeSymlink | 0o644
	}
	return Info{name: e.Name, size: int64(e.Size), mode: mode, modTime: e.Time}
}

func (b *ftpBackend) Stat(p string) (Info, error) {
	if p == "" {
		return DirInfo("/"), nil
	}
	var info Info
	err := b.withLock(func() error {
		e, err := b.c.GetEntry(ftpPath(p))
		if err != nil {
			return err
		}
		info = ftpInfo(e)
		return nil
	})
	return info, err
}

func (b *ftpBackend) Open(p string) (io.ReadCloser, error) {
	b.mu.Lock()
	resp, err := b.c.Retr(ftpPath(p))
	if err != nil {
		b.mu.Unlock()
		return nil, err
	}
	return &lockedStream{rc: resp, unlock: b.mu.Unlock}, nil
}

func (b *ftpBackend) Create(p string, _ int64) (io.WriteCloser, error) {
	b.mu.Lock()
	return pipeWriter(func(r io.Reader) error {
		defer b.mu.Unlock()
		return b.c.Stor(ftpPath(p), r)
	}), nil
}

func (b *ftpBackend) MkdirAll(p string) error {
	return b.withLock(func() error {
		parts := strings.Split(strings.Trim(ftpPath(p), "/"), "/")
		cur := ""
		for _, part := range parts {
			if part == "" {
				continue
			}
			cur += "/" + part
			if e, err := b.c.GetEntry(cur); err == nil {
				if e.Type != ftp.EntryTypeFolder {
					return fmt.Errorf("%s: not a directory", cur)
				}
				continue
			}
			if err := b.c.MakeDir(cur); err != nil && !ftpEntryExists(b, cur) {
				return err
			}
		}
		return nil
	})
}

// ftpEntryExists reports whether cur is an existing directory, tolerating the
// race where another client created it after our GetEntry miss.
func ftpEntryExists(b *ftpBackend, cur string) bool {
	e, err := b.c.GetEntry(cur)
	return err == nil && e.Type == ftp.EntryTypeFolder
}

func (b *ftpBackend) Remove(p string) error {
	return b.withLock(func() error {
		full := ftpPath(p)
		if err := b.c.Delete(full); err == nil {
			return nil
		}
		// Not a file (or gone): try removing it as a directory.
		err := b.c.RemoveDir(full)
		if err == nil {
			return nil
		}
		if isFtpMissing(err) {
			return os.ErrNotExist
		}
		return err
	})
}

func (b *ftpBackend) Rename(oldp, newp string) error {
	return b.withLock(func() error {
		return b.c.Rename(ftpPath(oldp), ftpPath(newp))
	})
}

// isFtpMissing reports a 550-class "does not exist" reply.
func isFtpMissing(err error) bool {
	var proto *textproto.Error
	if errors.As(err, &proto) {
		return proto.Code == 550
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "550") || strings.Contains(msg, "no such file")
}

func (b *ftpBackend) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.c.Quit()
}
