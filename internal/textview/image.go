package textview

import (
	"bytes"
	"strings"
)

// SniffImage reports the MIME type when probe starts with the magic bytes of an
// image format the browser can render natively. Formats that browsers cannot
// display (TIFF, HEIC, PSD, …) are intentionally not recognised so they fall
// back to the hex dump instead of producing a broken image.
func SniffImage(probe []byte) (string, bool) {
	switch {
	case bytes.HasPrefix(probe, []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A}):
		return "image/png", true
	case bytes.HasPrefix(probe, []byte{0xFF, 0xD8, 0xFF}):
		return "image/jpeg", true
	case bytes.HasPrefix(probe, []byte("GIF87a")), bytes.HasPrefix(probe, []byte("GIF89a")):
		return "image/gif", true
	case bytes.HasPrefix(probe, []byte("BM")):
		return "image/bmp", true
	case len(probe) >= 12 && bytes.HasPrefix(probe, []byte("RIFF")) && string(probe[8:12]) == "WEBP":
		return "image/webp", true
	case bytes.HasPrefix(probe, []byte{0x00, 0x00, 0x01, 0x00}):
		return "image/x-icon", true
	case len(probe) >= 12 && string(probe[4:8]) == "ftyp":
		switch string(probe[8:12]) {
		case "avif", "avis":
			return "image/avif", true
		}
	case looksLikeSVG(probe):
		return "image/svg+xml", true
	}
	return "", false
}

// looksLikeSVG detects SVG by its textual prologue, allowing for a UTF-8 BOM
// and leading whitespace.
func looksLikeSVG(probe []byte) bool {
	head := bytes.TrimPrefix(probe, []byte{0xEF, 0xBB, 0xBF})
	head = bytes.TrimLeft(head, " \t\r\n")
	lower := strings.ToLower(string(head))
	if strings.HasPrefix(lower, "<svg") {
		return true
	}
	if strings.HasPrefix(lower, "<?xml") {
		// The <svg> root may be a few hundred bytes into the document.
		end := len(lower)
		if end > 1024 {
			end = 1024
		}
		return strings.Contains(lower[:end], "<svg")
	}
	return false
}
