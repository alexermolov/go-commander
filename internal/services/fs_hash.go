package services

import (
	"bytes"
	"crypto/md5"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/hex"
	"hash"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"go-commander/internal/vfs"
)

// HashResult is the hash of a single file.
type HashResult struct {
	Path  string `json:"path"`
	Hash  string `json:"hash"`
	Error string `json:"error,omitempty"`
}

// DuplicateGroup groups files that share the same hash and size.
type DuplicateGroup struct {
	Hash  string   `json:"hash"`
	Paths []string `json:"paths"`
	Size  int64    `json:"size"`
}

// Hash computes the hash of each path using the requested algorithm.
// Supported algorithms: md5, sha1, sha256.
func (s *FS) Hash(paths []string, algorithm string) []HashResult {
	hf := hashFunc(algorithm)
	if hf == nil {
		return []HashResult{{Error: "unsupported algorithm: " + algorithm}}
	}
	results := make([]HashResult, len(paths))
	for i, p := range paths {
		if vfs.IsRemote(p) {
			results[i] = HashResult{Path: p, Error: "hashing files on network locations is not supported; copy the file to a local folder first"}
			continue
		}
		h, err := hashFile(p, hf())
		results[i] = HashResult{Path: p, Hash: h, Error: errStr(err)}
	}
	return results
}

// FindDuplicates scans the given paths (files or directories) and returns
// groups of files that have identical content (verified by hash and size).
func (s *FS) FindDuplicates(paths []string, algorithm string) []DuplicateGroup {
	hf := hashFunc(algorithm)
	if hf == nil {
		return nil
	}
	type key struct {
		hash string
		size int64
	}
	groups := make(map[key][]string)

	for _, p := range paths {
		if vfs.IsRemote(p) {
			// remote locations are skipped for now
			continue
		}
		realPath, _, real := vfs.Resolve(p)
		if !real {
			// virtual paths inside archives are skipped for now
			continue
		}
		info, err := os.Stat(realPath)
		if err != nil {
			continue
		}
		if info.IsDir() {
			filePathErr := filepath.WalkDir(realPath, func(path string, d os.DirEntry, err error) error {
				if err != nil || d.IsDir() {
					return nil
				}
				fi, err := d.Info()
				if err != nil {
					return nil
				}
				h, err := hashFile(path, hf())
				if err != nil {
					return nil
				}
				k := key{hash: h, size: fi.Size()}
				groups[k] = append(groups[k], path)
				return nil
			})
			_ = filePathErr
		} else {
			h, err := hashFile(realPath, hf())
			if err == nil {
				k := key{hash: h, size: info.Size()}
				groups[k] = append(groups[k], realPath)
			}
		}
	}

	out := make([]DuplicateGroup, 0)
	for k, paths := range groups {
		if len(paths) > 1 {
			sort.Strings(paths)
			out = append(out, DuplicateGroup{Hash: k.hash, Paths: paths, Size: k.size})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Size != out[j].Size {
			return out[i].Size > out[j].Size
		}
		return out[i].Hash < out[j].Hash
	})
	return out
}

// CompareFiles reports whether two files are byte-for-byte identical.
func (s *FS) CompareFiles(a, b string) bool {
	f1, err := os.Open(a)
	if err != nil {
		return false
	}
	defer f1.Close()
	f2, err := os.Open(b)
	if err != nil {
		return false
	}
	defer f2.Close()

	const chunk = 64 * 1024
	buf1 := make([]byte, chunk)
	buf2 := make([]byte, chunk)
	for {
		n1, err1 := f1.Read(buf1)
		n2, err2 := f2.Read(buf2)
		if n1 != n2 {
			return false
		}
		if n1 > 0 && !bytes.Equal(buf1[:n1], buf2[:n1]) {
			return false
		}
		if err1 != nil || err2 != nil {
			return err1 == io.EOF && err2 == io.EOF
		}
	}
}

func hashFunc(algorithm string) func() hash.Hash {
	switch strings.ToLower(algorithm) {
	case "md5":
		return md5.New
	case "sha1", "sha":
		return sha1.New
	case "sha256":
		return sha256.New
	default:
		return nil
	}
}

func hashFile(path string, h hash.Hash) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func errStr(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}
