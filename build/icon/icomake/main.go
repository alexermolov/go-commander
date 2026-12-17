// icomake builds a Windows .ico file from PNG images (PNG-in-ICO, Vista+).
// Usage: go run ./build/icon/icomake <output.ico> <image1.png> [image2.png ...]
package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"image/png"
	"os"
)

func main() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, "usage: icomake <output.ico> <png>...")
		os.Exit(2)
	}

	type pngImage struct {
		w, h int
		data []byte
	}
	var images []pngImage
	for _, path := range os.Args[2:] {
		data, err := os.ReadFile(path)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			fmt.Fprintf(os.Stderr, "%s: %v\n", path, err)
			os.Exit(1)
		}
		images = append(images, pngImage{cfg.Width, cfg.Height, data})
	}

	// ICONDIR header: reserved=0, type=1 (icon), image count.
	header := make([]byte, 0, 6)
	header = binary.LittleEndian.AppendUint16(header, 0)
	header = binary.LittleEndian.AppendUint16(header, 1)
	header = binary.LittleEndian.AppendUint16(header, uint16(len(images)))

	// ICONDIRENTRY (16 bytes) per image, then the PNG blobs.
	offset := 6 + 16*len(images)
	entries := make([]byte, 0, 16*len(images))
	blobs := make([]byte, 0)
	for _, img := range images {
		w, h := byte(img.w), byte(img.h)
		if img.w >= 256 {
			w = 0 // 256 is encoded as 0
		}
		if img.h >= 256 {
			h = 0
		}
		entries = append(entries, w, h, 0, 0)
		entries = binary.LittleEndian.AppendUint16(entries, 1)  // color planes
		entries = binary.LittleEndian.AppendUint16(entries, 32) // bits per pixel
		entries = binary.LittleEndian.AppendUint32(entries, uint32(len(img.data)))
		entries = binary.LittleEndian.AppendUint32(entries, uint32(offset))
		offset += len(img.data)
		blobs = append(blobs, img.data...)
	}

	out := append(append(append(make([]byte, 0, offset), header...), entries...), blobs...)
	if err := os.WriteFile(os.Args[1], out, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Printf("wrote %s (%d images)\n", os.Args[1], len(images))
}
