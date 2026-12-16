package textview

import (
	"bytes"
	"strings"
	"testing"

	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/encoding/unicode"
	"golang.org/x/text/transform"
)

func read(t *testing.T, data []byte, limit int64) *Result {
	t.Helper()
	res, err := Read(bytes.NewReader(data), int64(len(data)), limit)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestUTF8(t *testing.T) {
	res := read(t, []byte("Привет, мир!\n"), 0)
	if res.Encoding != "utf-8" || res.Content != "Привет, мир!\n" || res.Binary {
		t.Errorf("got %+v", res)
	}
}

func TestUTF8BOM(t *testing.T) {
	data := append([]byte{0xEF, 0xBB, 0xBF}, []byte("hello")...)
	res := read(t, data, 0)
	if res.Content != "hello" || !strings.Contains(res.Encoding, "utf-8") {
		t.Errorf("got %+v", res)
	}
}

func TestUTF16LE(t *testing.T) {
	src := []byte("Hello, UTF-16")
	data, _, err := transform.Bytes(unicode.UTF16(unicode.LittleEndian, unicode.IgnoreBOM).NewEncoder(), src)
	if err != nil {
		t.Fatal(err)
	}
	data = append([]byte{0xFF, 0xFE}, data...)
	res := read(t, data, 0)
	if res.Encoding != "utf-16le" || res.Content != "Hello, UTF-16" {
		t.Errorf("got %+v", res)
	}
}

func TestCP1251(t *testing.T) {
	src := []byte("Привет мир это текст на русском языке")
	data, _, err := transform.Bytes(charmap.Windows1251.NewEncoder(), src)
	if err != nil {
		t.Fatal(err)
	}
	res := read(t, data, 0)
	if res.Encoding != "windows-1251" {
		t.Errorf("encoding = %q, want windows-1251", res.Encoding)
	}
	if !strings.Contains(res.Content, "Привет") {
		t.Errorf("content = %q", res.Content)
	}
}

func TestBinary(t *testing.T) {
	data := []byte{0x00, 0x01, 0x02, 0xFF, 0x10, 0x20}
	res := read(t, data, 0)
	if !res.Binary || res.Encoding != "binary" {
		t.Errorf("got %+v", res)
	}
	if !strings.Contains(res.Content, "00000000") {
		t.Errorf("hex dump missing offset: %q", res.Content)
	}
}

func TestTruncated(t *testing.T) {
	data := bytes.Repeat([]byte("abcdefghij"), 100) // 1000 bytes
	res := read(t, data, 500)
	if !res.Truncated || len(res.Content) != 500 {
		t.Errorf("truncated=%v len=%d", res.Truncated, len(res.Content))
	}
}

func TestTruncatedMidRune(t *testing.T) {
	data := []byte("Привет")
	// Keep all but the last byte of the final 2-byte rune.
	res := read(t, data[:len(data)-1], int64(len(data)-1))
	if res.Encoding != "utf-8" {
		t.Errorf("encoding = %q, want utf-8", res.Encoding)
	}
	if !strings.HasPrefix(res.Content, "Приве") {
		t.Errorf("content = %q", res.Content)
	}
}

func TestSniffPDF(t *testing.T) {
	cases := []struct {
		name string
		data []byte
		want bool
	}{
		{"header", []byte("%PDF-1.7\n..."), true},
		{"leading junk", append(bytes.Repeat([]byte(" "), 20), []byte("%PDF-1.4")...), true},
		{"plain text", []byte("just some text"), false},
		{"png", []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A}, false},
	}
	for _, tc := range cases {
		if got := SniffPDF(tc.data); got != tc.want {
			t.Errorf("%s: SniffPDF = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestHexDumpFormat(t *testing.T) {
	dump := hexDump([]byte("Hello, World!"))
	lines := strings.Split(strings.TrimSpace(dump), "\n")
	if len(lines) != 1 {
		t.Fatalf("lines = %d", len(lines))
	}
	if !strings.HasPrefix(lines[0], "00000000  48 65 6C 6C") {
		t.Errorf("bad hex: %q", lines[0])
	}
	if !strings.Contains(lines[0], "|Hello, World!|") {
		t.Errorf("bad ascii: %q", lines[0])
	}
}
