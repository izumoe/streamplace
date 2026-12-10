package s3

import (
	"errors"
	"fmt"
	"io"
	"testing"

	"github.com/stretchr/testify/require"
)

// patternBackend is a fake io.ReaderAt whose byte at offset o is o%251, so
// any misalignment in the cache surfaces as a content mismatch.
type patternBackend struct{ size int64 }

func (p *patternBackend) ReadAt(b []byte, off int64) (int, error) {
	if off < 0 {
		return 0, fmt.Errorf("negative offset %d", off)
	}
	if off >= p.size {
		return 0, io.EOF
	}
	n := len(b)
	if int64(off)+int64(n) > p.size {
		n = int(p.size - off)
	}
	for i := 0; i < n; i++ {
		b[i] = byte((off + int64(i)) % 251)
	}
	if n < len(b) {
		return n, io.EOF
	}
	return n, nil
}

// TestCachingReaderAt checks the cache returns exactly what the backend
// would, across block boundaries, re-reads (post-eviction), and the tail —
// with a deliberately tiny cache (4 × 64 KB) to force eviction/redownload.
func TestCachingReaderAt(t *testing.T) {
	const size = 10*1024*1024 + 12345
	backend := &patternBackend{size: size}
	c, err := NewCachingReaderAt(backend, size, 64*1024, 4)
	require.NoError(t, err)

	check := func(off, n int64) {
		t.Helper()
		got := make([]byte, n)
		gn, gerr := c.ReadAt(got, off)
		want := make([]byte, n)
		wn, werr := readAtFull(backend, want, off)
		require.Equal(t, wn, gn, "read count mismatch at off=%d n=%d", off, n)
		require.Equal(t, want[:wn], got[:gn], "bytes mismatch at off=%d", off)
		require.Equal(t, errors.Is(werr, io.EOF), errors.Is(gerr, io.EOF), "EOF parity at off=%d", off)
	}

	check(0, 100*1024)          // sequential across many blocks
	check(5*1024*1024, 64*1024) // jump
	check(123, 3)               // tiny read
	check(64*1024-10, 40)       // spans a block boundary
	check(0, 100*1024)          // re-read early region (likely evicted)
	check(size-10, 100)         // read past the tail

	// Reading entirely past EOF yields (0, io.EOF).
	n, err := c.ReadAt(make([]byte, 16), size)
	require.Equal(t, 0, n)
	require.ErrorIs(t, err, io.EOF)

	// A whole-file read through the cache equals a direct backend read.
	full := make([]byte, size)
	fn, ferr := readAtFull(c, full, 0)
	require.NoError(t, ferr)
	require.Equal(t, size, fn)
	direct := make([]byte, size)
	_, _ = readAtFull(backend, direct, 0)
	require.Equal(t, direct, full)
}
