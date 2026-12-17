package remote

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// sftpBackend talks SFTP over SSH. pkg/sftp clients are safe for concurrent
// use, so no extra serialization is needed.
type sftpBackend struct {
	client *ssh.Client
	sc     *sftp.Client
}

func sftpConnect(ctx context.Context, loc Location) (Backend, error) {
	port := loc.Port
	if port == 0 {
		port = KindSFTP.DefaultPort()
	}
	addr := net.JoinHostPort(loc.Host, fmt.Sprintf("%d", port))

	config := &ssh.ClientConfig{
		User:            loc.User,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(), // file-manager convenience, like most FTP clients
		Timeout:         dialTimeout,
	}
	var auths []ssh.AuthMethod
	if loc.KeyPath != "" {
		key, err := os.ReadFile(loc.KeyPath)
		if err != nil {
			return nil, fmt.Errorf("read key %s: %w", loc.KeyPath, err)
		}
		signer, err := ssh.ParsePrivateKey(key)
		if err != nil {
			// Retry with the location secret as the key passphrase.
			signer, err = ssh.ParsePrivateKeyWithPassphrase(key, []byte(loc.Secret))
			if err != nil {
				return nil, fmt.Errorf("parse key %s: %w", loc.KeyPath, err)
			}
		}
		auths = append(auths, ssh.PublicKeys(signer))
	} else if loc.Secret != "" {
		auths = append(auths, ssh.Password(loc.Secret), ssh.KeyboardInteractive(
			func(_, _ string, questions []string, _ []bool) ([]string, error) {
				answers := make([]string, len(questions))
				for i := range questions {
					answers[i] = loc.Secret
				}
				return answers, nil
			}))
	}
	if len(auths) == 0 {
		auths = append(auths, ssh.Password(""))
	}
	config.Auth = auths

	d := net.Dialer{Timeout: dialTimeout}
	tcpConn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("connect %s: %w", addr, err)
	}
	sshConn, chans, reqs, err := ssh.NewClientConn(tcpConn, addr, config)
	if err != nil {
		tcpConn.Close()
		return nil, fmt.Errorf("ssh %s: %w", addr, err)
	}
	client := ssh.NewClient(sshConn, chans, reqs)
	sc, err := sftp.NewClient(client)
	if err != nil {
		client.Close()
		return nil, fmt.Errorf("sftp %s: %w", addr, err)
	}
	return &sftpBackend{client: client, sc: sc}, nil
}

// sftpPath maps a root-relative path to a server-absolute path.
func sftpPath(p string) string {
	p = strings.Trim(p, "/")
	if p == "" {
		return "/"
	}
	return "/" + p
}

func (b *sftpBackend) List(p string) ([]Info, error) {
	fis, err := b.sc.ReadDir(sftpPath(p))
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

func (b *sftpBackend) Stat(p string) (Info, error) {
	fi, err := b.sc.Stat(sftpPath(p))
	if err != nil {
		return Info{}, err
	}
	return infoFrom(fi, ""), nil
}

func (b *sftpBackend) Open(p string) (io.ReadCloser, error) {
	return b.sc.Open(sftpPath(p))
}

func (b *sftpBackend) Create(p string, _ int64) (io.WriteCloser, error) {
	return b.sc.Create(sftpPath(p))
}

func (b *sftpBackend) MkdirAll(p string) error {
	return b.sc.MkdirAll(sftpPath(p))
}

func (b *sftpBackend) Remove(p string) error {
	return b.sc.Remove(sftpPath(p))
}

func (b *sftpBackend) Rename(oldp, newp string) error {
	full, newFull := sftpPath(oldp), sftpPath(newp)
	// Posix-rename overwrites atomically where the server supports it.
	if err := b.sc.PosixRename(full, newFull); err == nil {
		return nil
	}
	// Fall back: drop an existing target, then do the plain rename.
	if err := b.sc.Remove(newFull); err != nil && !isSftpMissing(err) {
		return err
	}
	return b.sc.Rename(full, newFull)
}

// isSftpMissing reports an SFTP "no such file" status.
func isSftpMissing(err error) bool {
	var status *sftp.StatusError
	if errors.As(err, &status) {
		return status.FxCode() == sftp.ErrSSHFxNoSuchFile
	}
	return errors.Is(err, os.ErrNotExist)
}

func (b *sftpBackend) Close() error {
	err1 := b.sc.Close()
	err2 := b.client.Close()
	if err1 != nil {
		return err1
	}
	return err2
}
