package bus

import (
	"context"
	"fmt"
	"slices"
	"time"

	"go.opentelemetry.io/otel"
	"stream.place/streamplace/pkg/log"
	"stream.place/streamplace/pkg/spmetrics"
)

// it's a segment channel manager, you see

type Seg struct {
	IngestSession     uint64 // local publisher connection; zero for replicated media
	Filepath          string
	Data              []byte        // presentation flat MP4
	Muxl              []byte        // bare canonical .m4s (blindly concatenatable)
	BatchDuration     time.Duration // sample PTS span across all signed source tracks
	PacketizedData    *PacketizedSegment
	Published         bool
	PlaybackPublished bool
	AudioOnly         bool // an independently signed audio addendum, without replaying video
}

// PacketizedSample is one WebRTC-writable sample — a video access unit or an
// Opus packet — with its real duration on the source timeline. Carrying the
// per-sample duration (rather than dividing the segment evenly) keeps
// non-uniform frame spacing intact: an encoder shedding frames under
// bandwidth pressure sends bursts and gaps, and respacing those uniformly
// rubber-bands the video against the audio.
type PacketizedSample struct {
	Data     []byte
	Duration time.Duration
}

type PacketizedStem struct {
	Group  uint32
	Offset time.Duration // first sample relative to this packet's main audio
	Audio  []PacketizedSample
}

type PacketizedSegment struct {
	Stems    []PacketizedStem
	Video    []PacketizedSample
	Audio    []PacketizedSample
	Duration time.Duration
	// BatchDuration spans all sample PTS through the last sample's end across
	// both tracks. A publisher releasing a complete segment needs this buffer.
	BatchDuration time.Duration
}

var chanSize = 1024

type SegChan struct {
	C           chan *Seg
	Context     context.Context
	sessionOnly bool
}

var bufSize = 10

func segChanKey(user string, rendition string) string {
	return fmt.Sprintf("%s::%s", user, rendition)
}

// get a channel to subscribe to new segments for a given user and rendition
func (b *Bus) SubscribeSegment(ctx context.Context, user string, rendition string) *SegChan {
	return b.SubscribeSegmentBuf(ctx, user, rendition, 0)
}

// get a channel to subscribe to new segments for a given user and rendition,
// starting with bufSize cached segments that we already have
func (b *Bus) SubscribeSegmentBuf(ctx context.Context, user string, rendition string, bufSize int) *SegChan {
	return b.subscribeSegments(ctx, user, rendition, bufSize, false)
}

// SubscribeSegmentSession drains and closes when the current publisher ends.
// An offline rendition returns a closed subscription.
func (b *Bus) SubscribeSegmentSession(ctx context.Context, user, rendition string, bufSize int) *SegChan {
	return b.subscribeSegments(ctx, user, rendition, bufSize, true)
}

func (b *Bus) subscribeSegments(ctx context.Context, user, rendition string, bufSize int, sessionOnly bool) *SegChan {
	key := segChanKey(user, rendition)
	b.segChansMutex.Lock()
	defer b.segChansMutex.Unlock()
	// Buffered, and fed in publication order by PublishSegment itself (no
	// goroutine per segment, which delivered bursts in random order); a
	// subscriber that falls chanSize segments behind loses segments rather
	// than holding the publisher. The most recent segments are replayed
	// into it first so a late subscriber can start at once.
	ch := make(chan *Seg, chanSize)
	b.segBufMutex.RLock()
	defer b.segBufMutex.RUnlock()
	curBuf := b.segBuf[key]
	segChan := &SegChan{C: ch, Context: ctx, sessionOnly: sessionOnly}
	if sessionOnly && len(curBuf) == 0 {
		close(ch)
		return segChan
	}
	bufSize = min(max(bufSize, 0), len(curBuf))
	for _, seg := range curBuf[len(curBuf)-bufSize:] {
		ch <- seg
	}
	chs := append(b.segChans[key], segChan)
	b.segChans[key] = chs
	spmetrics.SegmentSubscriptionsOpen.WithLabelValues(user, rendition).Set(float64(len(chs)))
	return segChan
}

// unsubscribe from a channel for a given user and rendition
func (b *Bus) UnsubscribeSegment(ctx context.Context, user string, rendition string, ch *SegChan) {
	key := segChanKey(user, rendition)
	b.segChansMutex.Lock()
	defer b.segChansMutex.Unlock()
	chs, ok := b.segChans[key]
	if !ok {
		return
	}
	for i, c := range chs {
		if c == ch {
			last := len(chs) - 1
			chs[i] = chs[last]
			chs[last] = nil
			chs = chs[:last]
			break
		}
	}
	spmetrics.SegmentSubscriptionsOpen.WithLabelValues(user, rendition).Set(float64(len(chs)))
	if len(chs) == 0 {
		delete(b.segChans, key)
	} else {
		b.segChans[key] = chs
	}
}

// LatestSegment returns the newest full media segment in the current session.
// Audio continuations extend that segment and do not replace its track layout.
func (b *Bus) LatestSegment(user, rendition string) *Seg {
	b.segBufMutex.RLock()
	defer b.segBufMutex.RUnlock()
	segments := b.segBuf[segChanKey(user, rendition)]
	for i := len(segments) - 1; i >= 0; i-- {
		if !segments[i].AudioOnly {
			return segments[i]
		}
	}
	return nil
}

// HasSegments reports whether user's rendition has published a segment in
// its current session: the buffer a late subscriber is primed from is
// non-empty until EndSession clears it.
func (b *Bus) HasSegments(user string, rendition string) bool {
	b.segBufMutex.RLock()
	defer b.segBufMutex.RUnlock()
	return len(b.segBuf[segChanKey(user, rendition)]) > 0
}

func (b *Bus) PublishSegment(ctx context.Context, user string, rendition string, seg *Seg) {
	ctx, span := otel.Tracer("signer").Start(ctx, "PublishSegment")
	defer span.End()
	key := segChanKey(user, rendition)
	b.segChansMutex.Lock()
	defer b.segChansMutex.Unlock()
	b.segBufMutex.Lock()
	defer b.segBufMutex.Unlock()
	curBuf := b.segBuf[key]
	if len(curBuf) > 0 {
		previous := curBuf[len(curBuf)-1].IngestSession
		if previous != seg.IngestSession {
			// Local epochs increase at admission. Delayed work and audio
			// continuations cannot replace the current publisher's timeline.
			if seg.AudioOnly || (seg.IngestSession != 0 && seg.IngestSession < previous) {
				return
			}
			b.endSegmentSessionLocked(user, rendition, key)
			curBuf = nil
		}
	}
	curBuf = append(curBuf, seg)
	if len(curBuf) > bufSize {
		curBuf[0] = nil
		curBuf = curBuf[1:]
	}
	b.segBuf[key] = curBuf
	chs, ok := b.segChans[key]
	if !ok {
		return
	}
	for _, segChan := range chs {
		select {
		case segChan.C <- seg:
		case <-segChan.Context.Done():
		default:
			log.Warn(ctx, "segment subscriber is not keeping up, dropping a segment", "user", user, "rendition", rendition, "behind", len(segChan.C))
		}
	}
}

func (b *Bus) EndSession(ctx context.Context, user string, rendition string) {
	b.segChansMutex.Lock()
	defer b.segChansMutex.Unlock()
	b.segBufMutex.Lock()
	defer b.segBufMutex.Unlock()

	b.endSegmentSessionLocked(user, rendition, segChanKey(user, rendition))
}

func (b *Bus) endSegmentSessionLocked(user, rendition, key string) {
	delete(b.segBuf, key)
	previous := b.segChans[key]
	remaining := slices.DeleteFunc(previous, func(sub *SegChan) bool {
		if sub.sessionOnly {
			close(sub.C)
		}
		return sub.sessionOnly
	})
	if len(remaining) == len(previous) {
		return
	}
	if len(remaining) == 0 {
		delete(b.segChans, key)
	} else {
		b.segChans[key] = remaining
	}
	spmetrics.SegmentSubscriptionsOpen.WithLabelValues(user, rendition).Set(float64(len(remaining)))
}

// EndSessionIfCurrent clears a producer's cache only while its last segment is
// still current. An older producer's teardown cannot erase a newer session.
func (b *Bus) EndSessionIfCurrent(ctx context.Context, user, rendition string, last *Seg) {
	b.segChansMutex.Lock()
	defer b.segChansMutex.Unlock()
	b.segBufMutex.Lock()
	defer b.segBufMutex.Unlock()
	key := segChanKey(user, rendition)
	segments := b.segBuf[key]
	if len(segments) > 0 && segments[len(segments)-1] == last {
		b.endSegmentSessionLocked(user, rendition, key)
	}
}
