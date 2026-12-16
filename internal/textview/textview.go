// Package textview reads files for the internal viewer: it detects text
// encodings (UTF-8/UTF-16 with BOM, Windows-1251, Latin-1) and produces a
// hex dump for binary files.
package textview

import (
	"bytes"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/encoding/unicode"
	"golang.org/x/text/transform"
)

// Result is what the viewer displays.
type Result struct {
	Content   string `json:"content"`
	Encoding  string `json:"encoding"`
	Size      int64  `json:"size"`
	Truncated bool   `json:"truncated"`
	Binary    bool   `json:"binary"`
	// Kind is "text", "binary", "image" or "pdf" and tells the UI how to
	// render Content. Images and PDFs carry a data URL in Content and a MIME
	// type in Mime.
	Kind string `json:"kind"`
	Mime string `json:"mime,omitempty"`
}

const (
	hexDumpLimit = 64 * 1024
	probeSize    = 8192
)

// Read reads up to limit bytes from r and detects its encoding.
// size is the full file size (for the truncated flag).
func Read(r io.Reader, size int64, limit int64) (*Result, error) {
	if limit <= 0 {
		limit = 4 << 20 // 4 MiB
	}
	data, err := io.ReadAll(io.LimitReader(r, limit))
	if err != nil {
		return nil, err
	}
	res := &Result{
		Size:      size,
		Truncated: size > int64(len(data)),
		Kind:      "text",
	}

	// BOM-based UTF-16.
	switch {
	case bytes.HasPrefix(data, []byte{0xFF, 0xFE}):
		return finishUTF16(res, data[2:], unicode.LittleEndian), nil
	case bytes.HasPrefix(data, []byte{0xFE, 0xFF}):
		return finishUTF16(res, data[2:], unicode.BigEndian), nil
	case bytes.HasPrefix(data, []byte{0xEF, 0xBB, 0xBF}):
		data = data[3:]
		res.Encoding = "utf-8 (BOM)"
	}

	probe := data
	if len(probe) > probeSize {
		probe = probe[:probeSize]
	}

	if isBinary(probe) {
		res.Binary = true
		res.Kind = "binary"
		res.Encoding = "binary"
		hexData := data
		if len(hexData) > hexDumpLimit {
			hexData = hexData[:hexDumpLimit]
		}
		res.Content = hexDump(hexData)
		return res, nil
	}

	if utf8.Valid(data) {
		if res.Encoding == "" {
			res.Encoding = "utf-8"
		}
		res.Content = string(data)
		return res, nil
	}

	// Truncated in the middle of a multi-byte rune: trim and retry.
	trimmed := trimPartialRune(data)
	if len(trimmed) < len(data) && utf8.Valid(trimmed) {
		if res.Encoding == "" {
			res.Encoding = "utf-8"
		}
		res.Content = string(trimmed)
		return res, nil
	}

	if looksLikeCP1251(probe) {
		res.Encoding = "windows-1251"
		res.Content = decode(data, charmap.Windows1251)
		return res, nil
	}

	res.Encoding = "latin-1"
	res.Content = decode(data, charmap.ISO8859_1)
	return res, nil
}

func finishUTF16(res *Result, data []byte, order unicode.Endianness) *Result {
	// Drop a possibly split trailing code unit.
	if len(data)%2 == 1 {
		data = data[:len(data)-1]
		res.Truncated = true
	}
	enc := unicode.UTF16(order, unicode.IgnoreBOM)
	out, _, err := transform.Bytes(enc.NewDecoder(), data)
	if err != nil {
		out = data
	}
	label := "utf-16le"
	if order == unicode.BigEndian {
		label = "utf-16be"
	}
	res.Encoding = label
	res.Content = string(out)
	return res
}

func decode(data []byte, cm *charmap.Charmap) string {
	out, _, err := transform.Bytes(cm.NewDecoder(), data)
	if err != nil {
		return string(data)
	}
	return string(out)
}

// isBinary reports whether the probe looks like binary data.
func isBinary(probe []byte) bool {
	if len(probe) == 0 {
		return false
	}
	var control int
	for _, b := range probe {
		switch {
		case b == 0:
			return true
		case b < 0x09:
			control++
		case b > 0x0D && b < 0x20:
			control++
		}
	}
	return control*100/len(probe) > 5
}

// looksLikeCP1251 uses a cheap heuristic: a significant share of bytes in the
// 0xC0-0xFF range, where Windows-1251 keeps Cyrillic letters.
func looksLikeCP1251(probe []byte) bool {
	if len(probe) == 0 {
		return false
	}
	var cyr int
	for _, b := range probe {
		if b >= 0xC0 {
			cyr++
		}
	}
	return cyr*100/len(probe) > 10
}

func trimPartialRune(data []byte) []byte {
	for i := 1; i <= 3 && i <= len(data); i++ {
		if utf8.RuneStart(data[len(data)-i]) {
			return data[:len(data)-i]
		}
	}
	return data
}

// hexDump renders the classic offset/hex/ascii view.
func hexDump(data []byte) string {
	var sb strings.Builder
	for offset := 0; offset < len(data); offset += 16 {
		end := offset + 16
		if end > len(data) {
			end = len(data)
		}
		line := data[offset:end]
		fmt.Fprintf(&sb, "%08X  ", offset)
		for i := 0; i < 16; i++ {
			if i < len(line) {
				fmt.Fprintf(&sb, "%02X ", line[i])
			} else {
				sb.WriteString("   ")
			}
			if i == 7 {
				sb.WriteByte(' ')
			}
		}
		sb.WriteString(" |")
		for _, b := range line {
			if b >= 0x20 && b < 0x7F {
				sb.WriteByte(b)
			} else {
				sb.WriteByte('.')
			}
		}
		sb.WriteString("|\n")
	}
	return sb.String()
}
