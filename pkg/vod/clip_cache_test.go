package vod

import (
	"bytes"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"stream.place/streamplace/pkg/media"
)

type sliceSegmentBuffer struct {
	segs []media.BufferedSegment
}

func (s sliceSegmentBuffer) BufferedSegments(string) []media.BufferedSegment {
	return s.segs
}

func TestClipCacheSaveFindPrune(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)

	stale := filepath.Join(dir, "clip-stale.m4s")
	require.NoError(t, os.WriteFile(stale, []byte("old"), 0o600))

	cache, err := NewClipCache(dir, 5*time.Minute, 100)
	require.NoError(t, err)
	cache.now = func() time.Time { return now }
	_, err = os.Stat(stale)
	require.True(t, os.IsNotExist(err))

	t0 := now.Add(-2 * time.Minute)
	buf := sliceSegmentBuffer{
		segs: []media.BufferedSegment{
			{Start: t0, Published: true, Data: bytes.Repeat([]byte("a"), 20)},
			{Start: t0.Add(10 * time.Second), Published: true, Data: bytes.Repeat([]byte("b"), 20)},
			{Start: t0.Add(20 * time.Second), Published: true, Data: bytes.Repeat([]byte("c"), 20)},
		},
	}

	clip, err := FindClipWithCache(ctx, nil, nil, buf, cache, "did:plc:alice", t0, t0.Add(25*time.Second), false)
	require.NoError(t, err)
	defer clip.Close()
	require.NoError(t, cache.Save("did:plc:alice", clip))

	// Saving the exact same segments again is deduplicated (still 1 file).
	require.NoError(t, cache.Save("did:plc:alice", clip))
	matches, err := filepath.Glob(filepath.Join(dir, "clip-*.m4s"))
	require.NoError(t, err)
	require.Len(t, matches, 1)

	// Clear the RAM buffer; a trimmed sub-range must still come back from disk.
	empty := sliceSegmentBuffer{}
	trimmed, err := FindClipWithCache(ctx, nil, nil, empty, cache, "did:plc:alice", t0.Add(10*time.Second), t0.Add(15*time.Second), false)
	require.NoError(t, err)
	require.Equal(t, t0.Add(10*time.Second).UnixMilli(), trimmed.FirstStartMs())

	// Even if TTL expires while trimmed is pinned, its bytes remain readable until Close().
	now = now.Add(6 * time.Minute)
	cache.Prune()
	var body bytes.Buffer
	require.NoError(t, trimmed.WriteSegments(ctx, &body))
	require.Equal(t, bytes.Repeat([]byte("b"), 20), body.Bytes())
	trimmed.Close()

	// Closing the last reader unlinks the pruned file.
	matches, err = filepath.Glob(filepath.Join(dir, "clip-*.m4s"))
	require.NoError(t, err)
	require.Empty(t, matches)

	// Adding a second large snapshot triggers maxBytes eviction of the first.
	now = time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	require.NoError(t, cache.Save("did:plc:alice", clip))
	bigClip := &Clip{
		parts: []clipPart{
			{startMs: t0.Add(30 * time.Second).UnixMilli(), data: bytes.Repeat([]byte("x"), 60), size: 60},
		},
	}
	require.NoError(t, cache.Save("did:plc:alice", bigClip))
	_, err = FindClipWithCache(ctx, nil, nil, empty, cache, "did:plc:alice", t0, t0.Add(20*time.Second), false)
	require.ErrorIs(t, err, ErrClipNotFound)

	now = now.Add(6 * time.Minute)
	cache.Prune()
	matches, err = filepath.Glob(filepath.Join(dir, "clip-*.m4s"))
	require.NoError(t, err)
	require.Empty(t, matches)
}

func TestClipCacheConcurrentRace(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	cache, err := NewClipCache(dir, time.Second, 200)
	require.NoError(t, err)
	defer cache.Close()

	t0 := time.Now().Add(-time.Minute)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				ts := t0.Add(time.Duration(j*10+id%2) * time.Second)
				payload := bytes.Repeat([]byte{byte('a' + (j % 26))}, 40)
				c := &Clip{parts: []clipPart{{startMs: ts.UnixMilli(), data: payload, size: int64(len(payload))}}}
				_ = cache.Save("did:plc:race", c)
				got, err := FindClipWithCache(ctx, nil, nil, sliceSegmentBuffer{}, cache, "did:plc:race", ts.Add(-time.Second), ts.Add(time.Second), false)
				if err == nil {
					var buf bytes.Buffer
					require.NoError(t, got.WriteSegments(ctx, &buf))
					require.NotEmpty(t, buf.Bytes())
					got.Close()
				}
				if j%3 == 0 {
					cache.Prune()
				}
			}
		}(i)
	}
	wg.Wait()
}

func TestClipCacheLazyReaderAndAccounting(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
	cache, err := NewClipCache(dir, 5*time.Minute, 100)
	require.NoError(t, err)
	cache.now = func() time.Time { return now }
	defer cache.Close()

	t0 := now.Add(-time.Minute)
	// Save three separate cached files and read a clip spanning all of them.
	for i, ch := range []byte{'a', 'b', 'c'} {
		ts := t0.Add(time.Duration(i*10) * time.Second)
		c := &Clip{parts: []clipPart{{startMs: ts.UnixMilli(), data: bytes.Repeat([]byte{ch}, 25), size: 25}}}
		require.NoError(t, cache.Save("did:plc:multi", c))
	}
	spanned, err := FindClipWithCache(ctx, nil, nil, sliceSegmentBuffer{}, cache, "did:plc:multi", t0, t0.Add(25*time.Second), false)
	require.NoError(t, err)
	var out bytes.Buffer
	require.NoError(t, spanned.WriteSegments(ctx, &out))
	want := append(append(bytes.Repeat([]byte{'a'}, 25), bytes.Repeat([]byte{'b'}, 25)...), bytes.Repeat([]byte{'c'}, 25)...)
	require.Equal(t, want, out.Bytes())

	// While pinned, expiring entries keeps totalBytes counted until Close().
	now = now.Add(6 * time.Minute)
	cache.Prune()
	cache.mu.Lock()
	require.Equal(t, int64(75), cache.totalBytes)
	cache.mu.Unlock()

	spanned.Close()
	cache.mu.Lock()
	require.Equal(t, int64(0), cache.totalBytes)
	cache.mu.Unlock()

	// When inFlightBytes + total exceeds maxBytes, Save skips caching cleanly.
	cache.mu.Lock()
	cache.inFlightBytes = 80
	cache.mu.Unlock()
	skipped := &Clip{parts: []clipPart{{startMs: t0.UnixMilli(), data: bytes.Repeat([]byte{'z'}, 30), size: 30}}}
	require.NoError(t, cache.Save("did:plc:skip", skipped))
	matches, err := filepath.Glob(filepath.Join(dir, "clip-*.m4s"))
	require.NoError(t, err)
	require.Empty(t, matches)
	cache.mu.Lock()
	cache.inFlightBytes = 0
	cache.mu.Unlock()
}
