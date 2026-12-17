package remote

import (
	"context"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/studio-b12/gowebdav"
)

// webdavBackend speaks WebDAV over http(s). The underlying client is
// request-based and safe for concurrent use.
type webdavBackend struct {
	c *gowebdav.Client
}

func webdavConnect(ctx context.Context, loc Location) (Backend, error) {
	port := loc.Port
	if port == 0 {
		port = KindWebDAV.DefaultPort()
		if loc.Secure {
			port = 443
		}
	}
	scheme := "http"
	if loc.Secure {
		scheme = "https"
	}
	root := scheme + "://" + net.JoinHostPort(loc.Host, strconv.Itoa(port))

	c := gowebdav.NewClient(root, loc.User, loc.Secret)
	c.SetTimeout(dialTimeout + 18*time.Second)
	if err := c.Connect(); err != nil {
		return nil, fmt.Errorf("connect %s: %w", root, err)
	}
	return &webdavBackend{c: c}, nil
}

// davPath maps a root-relative path to a server-absolute path.
func davPath(p string) string {
	p = strings.Trim(p, "/")
	if p == "" {
		return "/"
	}
	return "/" + p
}

func (b *webdavBackend) List(p string) ([]Info, error) {
	fis, err := b.c.ReadDir(davPath(p))
	if err != nil {
		return nil, err
	}
	out := make([]Info, 0, len(fis))
	for _, fi := range fis {
		if fi.Name() == "." || fi.Name() == ".." {
			continue
		}
		out = append(out, infoFrom(fi, fi.Name()))
	}
	return out, nil
}

func (b *webdavBackend) Stat(p string) (Info, error) {
	fi, err := b.c.Stat(davPath(p))
	if err != nil {
		return Info{}, err
	}
	return infoFrom(fi, ""), nil
}

func (b *webdavBackend) Open(p string) (io.ReadCloser, error) {
	return b.c.ReadStream(davPath(p))
}

func (b *webdavBackend) Create(p string, size int64) (io.WriteCloser, error) {
	full := davPath(p)
	return pipeWriter(func(r io.Reader) error {
		if size >= 0 {
			return b.c.WriteStreamWithLength(full, r, size, 0o644)
		}
		return b.c.WriteStream(full, r, 0o644)
	}), nil
}

func (b *webdavBackend) MkdirAll(p string) error {
	return b.c.MkdirAll(davPath(p), 0o755)
}

func (b *webdavBackend) Remove(p string) error {
	full := davPath(p)
	if err := b.c.Remove(full); err == nil {
		return nil
	}
	// Collections may need the infinite-depth DELETE.
	return b.c.RemoveAll(full)
}

func (b *webdavBackend) Rename(oldp, newp string) error {
	// WebDAV MOVE refuses to overwrite by default (overwrite=false).
	return b.c.Rename(davPath(oldp), davPath(newp), false)
}

func (b *webdavBackend) Close() error {
	return nil
}
