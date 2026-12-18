package vfs

import (
	"context"
	"os"
	"testing"
	"time"
)

func TestZZTmpListTiming(t *testing.T) {
	dir := `C:\Windows\System32`
	start := time.Now()
	des, err := os.ReadDir(dir)
	if err != nil {
		t.Skip(err)
	}
	t.Logf("os.ReadDir: %d entries in %s", len(des), time.Since(start))

	start = time.Now()
	for _, de := range des {
		_, _ = de.Info()
	}
	t.Logf("de.Info(): %s", time.Since(start))

	start = time.Now()
	n := 0
	for _, de := range des {
		if !IsHidden(dir + `\` + de.Name()) {
			n++
		}
	}
	t.Logf("IsHidden: %d visible in %s", n, time.Since(start))

	start = time.Now()
	for _, de := range des {
		_ = Attributes(dir + `\` + de.Name())
	}
	t.Logf("Attributes: %s", time.Since(start))

	start = time.Now()
	entries, err := ListDir(context.Background(), dir, false)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("ListDir: %d entries in %s", len(entries), time.Since(start))
}
