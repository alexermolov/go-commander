package textview

import "bytes"

// SniffPDF reports whether probe looks like a PDF document. The "%PDF-" header
// must appear near the start; the specification tolerates some leading junk, so
// the whole probe is scanned up to a sane cap.
func SniffPDF(probe []byte) bool {
	const maxScan = 1024
	head := probe
	if len(head) > maxScan {
		head = head[:maxScan]
	}
	return bytes.Contains(head, []byte("%PDF-"))
}
