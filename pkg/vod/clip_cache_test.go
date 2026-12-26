package vod

import (
	"bytes"
	"os"
	"path/filepath"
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

	// Stale file from a previous run is cleaned up on startup.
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
	require.NoError(t, cache.Save(ctx, "did:plc:alice", clip))

	// Clear the RAM buffer; a trimmed sub-range must still come back from disk.
	empty := sliceSegmentBuffer{}
	trimmed, err := FindClipWithCache(ctx, nil, nil, empty, cache, "did:plc:alice", t0.Add(10*time.Second), t0.Add(15*time.Second), false)
	require.NoError(t, err)
	var body bytes.Buffer
	require.NoError(t, trimmed.WriteSegments(ctx, &body))
	require.Equal(t, bytes.Repeat([]byte("b"), 20), body.Bytes())

	// Adding a second large snapshot triggers maxBytes eviction of the first.
	bigClip := &Clip{
		parts: []clipPart{
			{startMs: t0.Add(30 * time.Second).UnixMilli(), data: bytes.Repeat([]byte("x"), 60), size: 60},
		},
	}
	require.NoError(t, cache.Save(ctx, "did:plc:alice", bigClip))
	_, err = FindClipWithCache(ctx, nil, nil, empty, cache, "did:plc:alice", t0, t0.Add(20*time.Second), false)
	require.ErrorIs(t, err, ErrClipNotFound)

	// Advancing past TTL prunes the remaining file from disk.
	now = now.Add(6 * time.Minute)
	cache.Prune()
	matches, err := filepath.Glob(filepath.Join(dir, "clip-*.m4s"))
	require.NoError(t, err)
	require.Empty(t, matches)
}
