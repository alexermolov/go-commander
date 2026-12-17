package remote

import (
	"context"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"

	smb2 "github.com/hirochachacha/go-smb2"
)

// smbBackend speaks SMB2/3. The location root is the host; the first path
// segment is the share name ("smb://nas/media/photo.jpg" = file photo.jpg in
// share media). Shares are mounted lazily and cached for the session
// lifetime; the root itself lists the server's shares.
type smbBackend struct {
	tcpConn net.Conn
	session *smb2.Session

	mu      sync.Mutex
	mounts  map[string]*smb2.Share
	dialErr map[string]error
}

func smbConnect(ctx context.Context, loc Location) (Backend, error) {
	port := loc.Port
	if port == 0 {
		port = KindSMB.DefaultPort()
	}
	addr := net.JoinHostPort(loc.Host, strconv.Itoa(port))

	d := net.Dialer{Timeout: dialTimeout}
	tcpConn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("connect %s: %w", addr, err)
	}

	// Allow "DOMAIN\user" and "user@domain" spellings.
	user, domain := loc.User, ""
	if i := strings.LastIndexByte(user, '\\'); i >= 0 {
		domain, user = user[:i], user[i+1:]
	} else if i := strings.LastIndexByte(user, '@'); i >= 0 {
		user, domain = user[:i], user[i+1:]
	}

	dialer := &smb2.Dialer{
		Initiator: &smb2.NTLMInitiator{
			User:     user,
			Password: loc.Secret,
			Domain:   domain,
		},
	}
	session, err := dialer.DialContext(ctx, tcpConn)
	if err != nil {
		tcpConn.Close()
		return nil, fmt.Errorf("smb session %s: %w", addr, err)
	}
	return &smbBackend{
		tcpConn: tcpConn,
		session: session,
		mounts:  make(map[string]*smb2.Share),
		dialErr: make(map[string]error),
	}, nil
}

// smbTarget splits a root-relative path into share and in-share path. The
// in-share path uses backslashes and is "" at the share root. ok is false
// when p addresses the server root (no share).
func smbTarget(p string) (share, in string, ok bool) {
	p = strings.Trim(p, "/")
	if p == "" {
		return "", "", false
	}
	parts := strings.Split(p, "/")
	share = parts[0]
	in = strings.Join(parts[1:], `\`)
	return share, in, true
}

// share mounts (and caches) a share, or reports why it cannot be mounted.
func (b *smbBackend) share(name string) (*smb2.Share, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if sh, ok := b.mounts[name]; ok {
		return sh, nil
	}
	if err, ok := b.dialErr[name]; ok {
		return nil, err
	}
	sh, err := b.session.Mount(name)
	if err != nil {
		// Cache the failure: tree connects are expensive and a missing
		// share keeps failing. Drop the entry when mounts are reset.
		b.dialErr[name] = err
		return nil, err
	}
	b.mounts[name] = sh
	return sh, nil
}

func (b *smbBackend) List(p string) ([]Info, error) {
	share, in, ok := smbTarget(p)
	if !ok {
		names, err := b.session.ListSharenames()
		if err != nil {
			return nil, err
		}
		out := make([]Info, 0, len(names))
		for _, n := range names {
			if strings.HasSuffix(n, "$") {
				continue // administrative shares
			}
			out = append(out, DirInfo(n))
		}
		return out, nil
	}
	sh, err := b.share(share)
	if err != nil {
		return nil, err
	}
	fis, err := sh.ReadDir(in)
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

func (b *smbBackend) Stat(p string) (Info, error) {
	share, in, ok := smbTarget(p)
	if !ok {
		return DirInfo(""), nil // server root: the share list
	}
	sh, err := b.share(share)
	if err != nil {
		return Info{}, err
	}
	if in == "" {
		return DirInfo(share), nil
	}
	fi, err := sh.Stat(in)
	if err != nil {
		return Info{}, err
	}
	return infoFrom(fi, ""), nil
}

func (b *smbBackend) Open(p string) (io.ReadCloser, error) {
	share, in, ok := smbTarget(p)
	if !ok {
		return nil, fmt.Errorf("smb: %q is a server root, not a file", p)
	}
	sh, err := b.share(share)
	if err != nil {
		return nil, err
	}
	return sh.Open(in)
}

func (b *smbBackend) Create(p string, _ int64) (io.WriteCloser, error) {
	share, in, ok := smbTarget(p)
	if !ok {
		return nil, fmt.Errorf("smb: %q is a server root, not a file", p)
	}
	sh, err := b.share(share)
	if err != nil {
		return nil, err
	}
	return sh.Create(in)
}

func (b *smbBackend) MkdirAll(p string) error {
	share, in, ok := smbTarget(p)
	if !ok {
		return fmt.Errorf("smb: cannot create a directory at the server root")
	}
	sh, err := b.share(share)
	if err != nil {
		return err
	}
	return sh.MkdirAll(in, 0o755)
}

func (b *smbBackend) Remove(p string) error {
	share, in, ok := smbTarget(p)
	if !ok {
		return fmt.Errorf("smb: cannot remove the server root")
	}
	sh, err := b.share(share)
	if err != nil {
		return err
	}
	return sh.Remove(in)
}

func (b *smbBackend) Rename(oldp, newp string) error {
	oldShare, oldIn, ok := smbTarget(oldp)
	if !ok {
		return fmt.Errorf("smb: cannot rename the server root")
	}
	newShare, newIn, ok := smbTarget(newp)
	if !ok {
		return fmt.Errorf("smb: cannot rename to the server root")
	}
	if oldShare != newShare {
		return fmt.Errorf("smb: cannot rename across shares %q and %q", oldShare, newShare)
	}
	sh, err := b.share(oldShare)
	if err != nil {
		return err
	}
	return sh.Rename(oldIn, newIn)
}

func (b *smbBackend) Close() error {
	b.mu.Lock()
	mounts := b.mounts
	b.mounts = make(map[string]*smb2.Share)
	b.mu.Unlock()
	for _, sh := range mounts {
		_ = sh.Umount()
	}
	err1 := b.session.Logoff()
	err2 := b.tcpConn.Close()
	if err1 != nil {
		return err1
	}
	return err2
}
