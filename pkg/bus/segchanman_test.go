package bus

import (
	"context"
	"fmt"
	"runtime"
	"testing"
	"weak"

	"github.com/stretchr/testify/require"
)

// Segments reach a subscriber in the order they were published, and the
// recent ones are replayed to a subscriber that arrives late.
func TestPublishSegmentKeepsOrder(t *testing.T) {
	b := NewBus()
	ctx := context.Background()
	for i := 0; i < 3; i++ {
		b.PublishSegment(ctx, "u", "source", &Seg{Filepath: fmt.Sprint("early", i)})
	}
	sub := b.SubscribeSegmentBuf(ctx, "u", "source", 2)
	defer b.UnsubscribeSegment(ctx, "u", "source", sub)
	const n = 500
	for i := 0; i < n; i++ {
		b.PublishSegment(ctx, "u", "source", &Seg{Filepath: fmt.Sprint(i)})
	}
	require.Equal(t, "early1", (<-sub.C).Filepath, "the last two are replayed")
	require.Equal(t, "early2", (<-sub.C).Filepath)
	for i := 0; i < n; i++ {
		require.Equal(t, fmt.Sprint(i), (<-sub.C).Filepath)
	}
}

// A subscriber that never reads does not hold the publisher.
func TestPublishSegmentDropsForStalledSubscriber(t *testing.T) {
	b := NewBus()
	ctx := context.Background()
	sub := b.SubscribeSegment(ctx, "u", "source")
	defer b.UnsubscribeSegment(ctx, "u", "source", sub)
	done := make(chan struct{})
	go func() {
		for i := 0; i < chanSize+50; i++ {
			b.PublishSegment(ctx, "u", "source", &Seg{})
		}
		close(done)
	}()
	<-done
	require.Len(t, sub.C, chanSize)
}

func TestPublishSegmentReleasesEvictedSegments(t *testing.T) {
	b := NewBus()
	ctx := t.Context()
	released := func() weak.Pointer[Seg] {
		first := &Seg{Data: make([]byte, 32*1024)}
		ref := weak.Make(first)
		b.PublishSegment(ctx, "u", "source", first)
		for i := range bufSize {
			b.PublishSegment(ctx, "u", "source", &Seg{Filepath: fmt.Sprint(i)})
		}
		return ref
	}()
	sub := b.SubscribeSegmentBuf(ctx, "u", "source", bufSize)
	defer b.UnsubscribeSegment(ctx, "u", "source", sub)
	require.Len(t, sub.C, bufSize)
	for i := range bufSize {
		require.Equal(t, fmt.Sprint(i), (<-sub.C).Filepath)
	}
	runtime.GC()
	runtime.GC()
	collected := released.Value() == nil
	runtime.KeepAlive(b)
	require.True(t, collected, "evicted payloads must be collectible while the replay cache remains alive")
}

func TestUnsubscribeSegmentReleasesQueuedSegments(t *testing.T) {
	for _, tt := range []struct{ viewers, removed int }{{1, 0}, {3, 0}, {3, 1}, {3, 2}} {
		t.Run(fmt.Sprintf("%d/%d", tt.viewers, tt.removed), func(t *testing.T) {
			b := NewBus()
			ctx := context.Background()
			var survivors []*SegChan
			released := func() weak.Pointer[Seg] {
				var removed *SegChan
				for i := range tt.viewers {
					sub := b.SubscribeSegment(ctx, "u", "source")
					if i == tt.removed {
						removed = sub
					} else {
						survivors = append(survivors, sub)
					}
				}
				// Keep this payload out of the bus's intentional replay cache.
				queued := &Seg{Data: make([]byte, 32*1024)}
				removed.C <- queued
				ref := weak.Make(queued)
				b.UnsubscribeSegment(ctx, "u", "source", removed)
				b.UnsubscribeSegment(ctx, "u", "source", removed)
				return ref
			}()
			for _, sub := range survivors {
				defer b.UnsubscribeSegment(ctx, "u", "source", sub)
			}
			for i := range 2 {
				seg := &Seg{Filepath: fmt.Sprint(i)}
				b.PublishSegment(ctx, "u", "source", seg)
				for _, sub := range survivors {
					require.Len(t, sub.C, 1)
					require.Same(t, seg, <-sub.C)
				}
			}
			runtime.GC()
			runtime.GC()
			collected := released.Value() == nil
			runtime.KeepAlive(b)
			require.True(t, collected, "unsubscribed queues must be collectible while the bus remains alive")
			if tt.viewers == 1 {
				require.Empty(t, b.segChans, "idle stream keys must be released")
			}
		})
	}
}

func TestLatestSegmentIgnoresAudioContinuations(t *testing.T) {
	b := NewBus()
	require.Nil(t, b.LatestSegment("streamer", "source"))
	source := &Seg{Filepath: "source"}
	b.PublishSegment(t.Context(), "streamer", "source", source)
	b.PublishSegment(t.Context(), "streamer", "source", &Seg{Filepath: "source", AudioOnly: true})
	require.Same(t, source, b.LatestSegment("streamer", "source"))
	replacement := &Seg{Filepath: "replacement"}
	b.PublishSegment(t.Context(), "streamer", "source", replacement)
	require.Same(t, replacement, b.LatestSegment("streamer", "source"))
	b.EndSession(t.Context(), "streamer", "source")
	require.Nil(t, b.LatestSegment("streamer", "source"))
}

func TestPlaybackReplayFollowsPublisherSession(t *testing.T) {
	ctx := t.Context()
	b := NewBus()
	const did, channel = "streamer", "playback-source"
	publish := func(segment *Seg) { b.PublishSegment(ctx, did, channel, segment) }
	requireClosed := func(sub *SegChan) {
		t.Helper()
		select {
		case _, open := <-sub.C:
			require.False(t, open, "a finished subscription must end after draining")
		default:
			t.Fatal("subscription is still waiting for media")
		}
	}
	first := &Seg{IngestSession: 1, Filepath: "first"}
	second := &Seg{IngestSession: 2, Filepath: "second"}
	publish(first)
	old := b.SubscribeSegmentSession(ctx, did, channel, 2)
	require.Same(t, first, <-old.C)
	follower := b.SubscribeSegment(ctx, did, channel)
	defer b.UnsubscribeSegment(ctx, did, channel, follower)
	publish(&Seg{IngestSession: 2, AudioOnly: true})
	require.Empty(t, old.C, "a continuation cannot take over the source")
	publish(second)
	requireClosed(old)
	require.Same(t, second, <-follower.C, "continuous subscriptions follow the publisher")
	publish(first)
	publish(&Seg{IngestSession: 1, AudioOnly: true})
	current := b.SubscribeSegmentSession(ctx, did, channel, 2)
	require.Len(t, current.C, 1, "late work cannot reenter the new publisher's replay")
	require.Same(t, second, <-current.C)
	b.EndSessionIfCurrent(ctx, did, channel, first)
	next := &Seg{IngestSession: 2}
	publish(next)
	require.Same(t, next, <-current.C)
	b.EndSessionIfCurrent(ctx, did, channel, next)
	requireClosed(current)
}
