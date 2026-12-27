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
	refs      int
	removed   bool
}

func (e *clipCacheEntry) releaseLocked() bool {
	e.refs--
	if e.refs == 0 && e.removed {
		_ = os.Remove(e.path)
		return true
	}
	return false
}

// ClipCache holds recent RAM-sourced clip snapshots on disk with TTL, size
// bounds, per-segment deduplication, and refcounted eviction so concurrent
// readers never observe ENOENT or truncated bodies.
type ClipCache struct {
	dir      string
	ttl      time.Duration
	maxBytes int64
	now      func() time.Time

	mu            sync.Mutex
	entries       []*clipCacheEntry
	totalBytes    int64
	inFlightBytes int64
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

// StartPruner periodically prunes expired snapshots and cleans up on ctx cancel.
func (cc *ClipCache) StartPruner(ctx context.Context, interval time.Duration) {
	if cc == nil {
		return
	}
	if interval <= 0 {
		interval = time.Minute
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				cc.Close()
				return
			case <-ticker.C:
				cc.Prune()
			}
		}
	}()
}

// Save writes any RAM-backed segments in c that are not already cached for did
// to a temporary file, reserving capacity before writing to disk.
func (cc *ClipCache) Save(did string, c *Clip) error {
	if cc == nil || c == nil {
		return nil
	}

	cc.mu.Lock()
	cc.pruneLocked(cc.now())
	cached := make(map[int64]bool)
	for _, entry := range cc.entries {
		if entry.did != did {
			continue
		}
		for _, seg := range entry.segments {
			cached[seg.StartMs] = true
		}
	}

	var newParts []clipPart
	var segs []s3.RecordedSegment
	var total int64
	for _, p := range c.parts {
		if p.key != "" || p.filePath != "" || len(p.data) == 0 || cached[p.startMs] {
			continue
		}
		cached[p.startMs] = true
		newParts = append(newParts, p)
		segs = append(segs, s3.RecordedSegment{
			StartMs: p.startMs,
			Size:    int64(len(p.data)),
		})
		total += int64(len(p.data))
	}
	if len(newParts) == 0 || total > cc.maxBytes {
		cc.mu.Unlock()
		return nil
	}
	cc.evictForLocked(total + cc.inFlightBytes)
	if cc.totalBytes+cc.inFlightBytes+total > cc.maxBytes {
		cc.mu.Unlock()
		return nil
	}
	cc.inFlightBytes += total
	cc.mu.Unlock()

	releasedInFlight := false
	defer func() {
		if !releasedInFlight {
			cc.mu.Lock()
			cc.inFlightBytes -= total
			cc.mu.Unlock()
		}
	}()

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
	for _, p := range newParts {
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
	cc.inFlightBytes -= total
	releasedInFlight = true
	cc.pruneLocked(cc.now())
	cc.entries = append(cc.entries, &clipCacheEntry{
		did:       did,
		path:      path,
		size:      total,
		expiresAt: cc.now().Add(cc.ttl),
		segments:  segs,
	})
	cc.totalBytes += total
	cc.evictOlderLocked(cc.inFlightBytes)
	return nil
}

// parts returns non-expired cached segment references for did within [fromMs, toMs]
// whose start timestamps are not already present in seen, pinning every matched
// entry until the returned release function is called.
func (cc *ClipCache) parts(did string, fromMs, toMs int64, seen map[int64]bool) ([]clipPart, func()) {
	if cc == nil {
		return nil, nil
	}
	cc.mu.Lock()
	defer cc.mu.Unlock()
	cc.pruneLocked(cc.now())

	var out []clipPart
	var pinned []*clipCacheEntry
	for i := len(cc.entries) - 1; i >= 0; i-- {
		entry := cc.entries[i]
		if entry.did != did {
			continue
		}
		var off int64
		matched := false
		for _, seg := range entry.segments {
			if seg.StartMs >= fromMs && seg.StartMs <= toMs && !seen[seg.StartMs] {
				out = append(out, clipPart{
					startMs:  seg.StartMs,
					filePath: entry.path,
					off:      off,
					size:     seg.Size,
				})
				seen[seg.StartMs] = true
				matched = true
			}
			off += seg.Size
		}
		if matched {
			entry.refs++
			pinned = append(pinned, entry)
		}
	}
	if len(pinned) == 0 {
		return out, nil
	}
	var once sync.Once
	release := func() {
		once.Do(func() {
			cc.mu.Lock()
			defer cc.mu.Unlock()
			for _, entry := range pinned {
				if entry.releaseLocked() {
					cc.totalBytes -= entry.size
				}
			}
		})
	}
	return out, release
}

func (cc *ClipCache) Prune() {
	if cc == nil {
		return
	}
	cc.mu.Lock()
	defer cc.mu.Unlock()
	cc.pruneLocked(cc.now())
}

func (cc *ClipCache) evictForLocked(pending int64) {
	for cc.totalBytes+pending > cc.maxBytes && len(cc.entries) > 0 {
		oldest := cc.entries[0]
		cc.entries = cc.entries[1:]
		cc.markRemovedLocked(oldest)
	}
}

func (cc *ClipCache) evictOlderLocked(pending int64) {
	for cc.totalBytes+pending > cc.maxBytes && len(cc.entries) > 1 {
		oldest := cc.entries[0]
		cc.entries = cc.entries[1:]
		cc.markRemovedLocked(oldest)
	}
}

func (cc *ClipCache) markRemovedLocked(entry *clipCacheEntry) {
	if entry.removed {
		return
	}
	entry.removed = true
	if entry.refs == 0 {
		cc.totalBytes -= entry.size
		_ = os.Remove(entry.path)
	}
}

func (cc *ClipCache) pruneLocked(now time.Time) {
	kept := cc.entries[:0]
	for _, entry := range cc.entries {
		if !now.Before(entry.expiresAt) {
			cc.markRemovedLocked(entry)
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
		cc.markRemovedLocked(entry)
	}
	cc.entries = nil
}
