package vod

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"time"

	"stream.place/streamplace/pkg/s3"
)

const (
	// DefaultClipCacheTTL is how long an on-demand clip snapshot stays on disk
	// so trimming the clip still works after segments age out of the 2-minute
	// in-memory buffer on streams without S3 recording.
	DefaultClipCacheTTL = 6 * time.Minute
	// DefaultClipCacheMaxBytes caps total disk usage of cached clip snapshots.
	DefaultClipCacheMaxBytes int64 = 2 << 30 // 2 GiB
)

type clipCacheEntry struct {
	did       string
	path      string
	size      int64
	expiresAt time.Time
	segments  []s3.RecordedSegment
}

// ClipCache holds recent RAM-sourced clip snapshots on disk with TTL and size
// bounds so follow-up trim requests can cut on canonical segment boundaries
// even when S3 recording is disabled.
type ClipCache struct {
	dir      string
	ttl      time.Duration
	maxBytes int64
	now      func() time.Time

	mu         sync.Mutex
	entries    []*clipCacheEntry
	totalBytes int64
}

func NewClipCache(dir string, ttl time.Duration, maxBytes int64) (*ClipCache, error) {
	if ttl <= 0 {
		ttl = DefaultClipCacheTTL
	}
	if maxBytes <= 0 {
		maxBytes = DefaultClipCacheMaxBytes
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	// Drop stale snapshot files left over from a previous run.
	matches, _ := filepath.Glob(filepath.Join(dir, "clip-*.m4s"))
	for _, p := range matches {
		_ = os.Remove(p)
	}
	return &ClipCache{
		dir:      dir,
		ttl:      ttl,
		maxBytes: maxBytes,
		now:      time.Now,
	}, nil
}

// Save writes any RAM-backed segments in c to a temporary cache file so they
// remain available for follow-up trims after the in-memory ring evicts them.
func (cc *ClipCache) Save(_ context.Context, did string, c *Clip) error {
	if cc == nil || c == nil {
		return nil
	}
	var segs []s3.RecordedSegment
	var total int64
	for _, p := range c.parts {
		if p.key != "" || p.filePath != "" || len(p.data) == 0 {
			continue
		}
		segs = append(segs, s3.RecordedSegment{
			StartMs: p.startMs,
			Size:    int64(len(p.data)),
		})
		total += int64(len(p.data))
	}
	if len(segs) == 0 {
		return nil
	}

	f, err := os.CreateTemp(cc.dir, "clip-*.m4s")
	if err != nil {
		return err
	}
	path := f.Name()
	cleanup := true
	defer func() {
		_ = f.Close()
		if cleanup {
			_ = os.Remove(path)
		}
	}()
	for _, p := range c.parts {
		if p.key != "" || p.filePath != "" || len(p.data) == 0 {
			continue
		}
		if _, err := f.Write(p.data); err != nil {
			return err
		}
	}
	if err := f.Close(); err != nil {
		return err
	}
	cleanup = false

	cc.mu.Lock()
	defer cc.mu.Unlock()
	cc.pruneLocked(cc.now())
	cc.entries = append(cc.entries, &clipCacheEntry{
		did:       did,
		path:      path,
		size:      total,
		expiresAt: cc.now().Add(cc.ttl),
		segments:  segs,
	})
	cc.totalBytes += total
	for cc.totalBytes > cc.maxBytes && len(cc.entries) > 1 {
		oldest := cc.entries[0]
		cc.entries = cc.entries[1:]
		cc.totalBytes -= oldest.size
		_ = os.Remove(oldest.path)
	}
	return nil
}

// parts returns non-expired cached segment references for did within [fromMs, toMs]
// whose start timestamps are not already present in seen, marking matched
// timestamps in seen.
func (cc *ClipCache) parts(did string, fromMs, toMs int64, seen map[int64]bool) []clipPart {
	if cc == nil {
		return nil
	}
	cc.mu.Lock()
	defer cc.mu.Unlock()
	cc.pruneLocked(cc.now())

	var out []clipPart
	for i := len(cc.entries) - 1; i >= 0; i-- {
		entry := cc.entries[i]
		if entry.did != did {
			continue
		}
		var off int64
		for _, seg := range entry.segments {
			if seg.StartMs >= fromMs && seg.StartMs <= toMs && !seen[seg.StartMs] {
				out = append(out, clipPart{
					startMs:  seg.StartMs,
					filePath: entry.path,
					off:      off,
					size:     seg.Size,
				})
				seen[seg.StartMs] = true
			}
			off += seg.Size
		}
	}
	return out
}

func (cc *ClipCache) Prune() {
	if cc == nil {
		return
	}
	cc.mu.Lock()
	defer cc.mu.Unlock()
	cc.pruneLocked(cc.now())
}

func (cc *ClipCache) pruneLocked(now time.Time) {
	kept := cc.entries[:0]
	for _, entry := range cc.entries {
		if !now.Before(entry.expiresAt) {
			cc.totalBytes -= entry.size
			_ = os.Remove(entry.path)
			continue
		}
		kept = append(kept, entry)
	}
	cc.entries = kept
}

func (cc *ClipCache) Close() {
	if cc == nil {
		return
	}
	cc.mu.Lock()
	defer cc.mu.Unlock()
	for _, entry := range cc.entries {
		_ = os.Remove(entry.path)
	}
	cc.entries = nil
	cc.totalBytes = 0
}
