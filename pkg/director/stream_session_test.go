package director

import (
	"context"
	"flag"
	"os"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/require"
	"stream.place/streamplace/pkg/bus"
	"stream.place/streamplace/pkg/config"
	"stream.place/streamplace/pkg/gstinit"
	"stream.place/streamplace/pkg/localdb"
	"stream.place/streamplace/pkg/media"
	"stream.place/streamplace/pkg/muxl"
	"stream.place/streamplace/pkg/placestream"
)

func idleStreamSession(b *bus.Bus) (*StreamSession, *media.NewSegmentNotification) {
	s := &StreamSession{
		cli:         &config.CLI{StreamSessionTimeout: time.Minute},
		bus:         b,
		segmentChan: make(chan struct{}),
		started:     make(chan struct{}),
	}
	n := &media.NewSegmentNotification{
		Segment: &localdb.Segment{
			RepoDID: "did:example:idle-session",
			MediaData: &localdb.SegmentMediaData{
				Duration: int64(time.Second),
				Video:    []*localdb.SegmentMediadataVideo{{Width: 1280, Height: 720}},
				Audio:    []*localdb.SegmentMediadataAudio{{Rate: 48000, Channels: 2}},
			},
		},
	}
	return s, n
}

func TestTranscodeBusyReleasesPublicationTurn(t *testing.T) {
	slots := make(chan struct{}, 1)
	slots <- struct{}{}
	ss := &StreamSession{transcodeSlots: slots}
	lane := newLane()
	first, next := lane.turn(), lane.turn()
	require.NoError(t, ss.Transcode(context.Background(), nil, nil, first))
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	require.True(t, next.wait(ctx), "a skipped job must not hold later rendition publication")
	next.release()
}

func TestTranscodeSkipsEmptyLadder(t *testing.T) {
	ss := &StreamSession{cli: &config.CLI{}, transcodeSlots: make(chan struct{}, 2)}
	segment := &placestream.Segment{Video: []placestream.Segment_Video{{Width: 80, Height: 60, Framerate: &placestream.Segment_Framerate{Num: 30, Den: 1}}}}
	require.NoError(t, ss.Transcode(context.Background(), segment, nil, nil))
}

func TestStreamSessionIdleTimeout(t *testing.T) {
	for _, cancelSession := range []bool{false, true} {
		name := "activity resets timeout"
		if cancelSession {
			name = "cancellation stops session"
		}
		t.Run(name, func(t *testing.T) {
			b := bus.NewBus()
			synctest.Test(t, func(t *testing.T) {
				ss, notif := idleStreamSession(b)
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				b.PublishSegment(ctx, notif.Segment.RepoDID, media.PlaybackSourceRendition, &bus.Seg{})
				done := make(chan error, 1)
				go func() { done <- ss.Start(ctx, notif) }()
				<-ss.started
				synctest.Wait()
				time.Sleep(time.Minute - time.Second)
				ss.segmentChan <- struct{}{}
				synctest.Wait()
				time.Sleep(time.Minute - time.Second)
				synctest.Wait()
				require.NoError(t, ss.ctx.Err(), "activity must extend the idle deadline")
				if cancelSession {
					cancel()
				} else {
					time.Sleep(time.Second)
				}
				require.NoError(t, <-done)
				require.ErrorIs(t, ss.ctx.Err(), context.Canceled)
				require.False(t, b.HasSegments(notif.Segment.RepoDID, media.PlaybackSourceRendition), "ended session must expire source playback too")
			})
		})
	}
}

func TestStreamSessionIdleTimeoutDrainsPlaybackBeforeExpiring(t *testing.T) {
	b := bus.NewBus()
	synctest.Test(t, func(t *testing.T) {
		ss, notif := idleStreamSession(b)
		ctx := context.Background()
		done := make(chan error, 1)
		go func() { done <- ss.Start(ctx, notif) }()
		<-ss.started
		ss.Go(ctx, func() error {
			// A pending packetizer can finish after the idle deadline. Its
			// publication must drain before the session's caches are cleared.
			<-ss.ctx.Done()
			return ss.AddToWebRTC(ctx, &placestream.Segment{
				Creator: notif.Segment.RepoDID,
				Video:   []placestream.Segment_Video{{Codec: "av1"}},
			}, "source", &bus.Seg{Published: true}, nil)
		})
		time.Sleep(time.Minute)
		require.NoError(t, <-done)
		for _, rendition := range []string{"source", media.PlaybackSourceRendition} {
			require.False(t, b.HasSegments(notif.Segment.RepoDID, rendition), "idle teardown must clear %s after its pending publisher exits", rendition)
		}
	})
}

func BenchmarkStreamSessionActivity(b *testing.B) {
	previousVerbosity := flag.Lookup("v").Value.String()
	require.NoError(b, flag.Set("v", "0"))
	b.Cleanup(func() { require.NoError(b, flag.Set("v", previousVerbosity)) })
	ss, notif := idleStreamSession(bus.NewBus())
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- ss.Start(ctx, notif) }()
	<-ss.started
	b.Cleanup(func() {
		cancel()
		require.NoError(b, <-done)
	})
	b.ReportAllocs()
	for b.Loop() {
		ss.segmentChan <- struct{}{}
	}
}

func TestSourcePlaybackCompletionDoesNotRepeatPlayback(t *testing.T) {
	ctx := context.Background()
	ss := &StreamSession{cli: &config.CLI{}, bus: bus.NewBus()}
	const creator = "did:example:playback"
	canonical := ss.bus.SubscribeSegment(ctx, creator, "source")
	defer ss.bus.UnsubscribeSegment(ctx, creator, "source", canonical)
	playback := ss.bus.SubscribeSegment(ctx, creator, media.PlaybackSourceRendition)
	defer ss.bus.UnsubscribeSegment(ctx, creator, media.PlaybackSourceRendition, playback)
	seg := &bus.Seg{Muxl: []byte("canonical completion"), PlaybackPublished: true, Published: true}
	require.NoError(t, ss.AddToWebRTC(ctx, &placestream.Segment{Creator: creator}, "source", seg, nil),
		"completion must not run the playback packetizer again")
	require.Len(t, canonical.C, 1)
	require.Same(t, seg, <-canonical.C, "peers still receive canonical completion")
	require.Empty(t, playback.C, "early playback is not repeated at completion")
}

func TestSourcePlaybackWithoutEarlyPhaseUsesCanonicalSamples(t *testing.T) {
	gstinit.InitGST()
	ctx := context.Background()
	ss := &StreamSession{cli: &config.CLI{}, bus: bus.NewBus()}
	const creator = "did:example:playback"
	canonical := ss.bus.SubscribeSegment(ctx, creator, "source")
	defer ss.bus.UnsubscribeSegment(ctx, creator, "source", canonical)
	playback := ss.bus.SubscribeSegment(ctx, creator, media.PlaybackSourceRendition)
	defer ss.bus.UnsubscribeSegment(ctx, creator, media.PlaybackSourceRendition, playback)
	data, err := os.ReadFile(filepath.Join("..", "..", "test", "fixtures", "sample-segment.mp4"))
	require.NoError(t, err)
	seg := &bus.Seg{Data: data, Published: true}
	require.NoError(t, ss.AddToWebRTC(ctx, &placestream.Segment{Creator: creator}, "source", seg, nil))
	require.Len(t, canonical.C, 1)
	require.Len(t, playback.C, 1, "legacy workers and bitrate-guarded completions still reach players")
	got := <-playback.C
	require.Same(t, seg, got)
	require.NotEmpty(t, got.PacketizedData.Video)
	require.NotEmpty(t, got.PacketizedData.Audio)
}

func TestAV1SourcePublishesCanonicalWithoutWebRTC(t *testing.T) {
	gstinit.InitGST()
	ctx := context.Background()
	ss := &StreamSession{cli: &config.CLI{}, bus: bus.NewBus()}
	const creator = "did:example:av1"
	canonical := ss.bus.SubscribeSegment(ctx, creator, "source")
	defer ss.bus.UnsubscribeSegment(ctx, creator, "source", canonical)
	raw := ss.bus.SubscribeSegment(ctx, creator, media.PlaybackSourceRendition)
	defer ss.bus.UnsubscribeSegment(ctx, creator, media.PlaybackSourceRendition, raw)
	data, err := os.ReadFile(filepath.Join("..", "..", "test", "fixtures", "av1-aac-frag.mp4"))
	require.NoError(t, err)
	source, err := muxl.RunMuxlCanonicalize(ctx, data, nil)
	require.NoError(t, err)
	seg := &bus.Seg{Muxl: source, Data: data, Published: true, BatchDuration: time.Second}
	metadata := &placestream.Segment{Creator: creator, Video: []placestream.Segment_Video{{Codec: "av1"}}}
	require.NoError(t, ss.AddToWebRTC(ctx, metadata, "source", seg, nil))
	require.Len(t, canonical.C, 1, "peer distribution does not depend on WebRTC compatibility")
	require.Same(t, seg, <-canonical.C)
	require.Len(t, raw.C, 1, "native MoQ receives AV1 without H264 packetization")
	require.Equal(t, source, (<-raw.C).Muxl)
}

func TestExceedsMaxBitrate(t *testing.T) {
	oneSec := time.Second.Nanoseconds()

	// 1 MB over 1s = 8 Mbit/s.
	const eightMbit = 8 * 1000 * 1000
	megabyte := 1000 * 1000

	for _, tc := range []struct {
		name       string
		dataLen    int
		durationNS int64
		max        int
		wantRate   int
		wantKick   bool
	}{
		{"disabled when max is zero", megabyte, oneSec, 0, 0, false},
		{"well under the limit", megabyte, oneSec, 16_000_000, eightMbit, false},
		{"at the limit is fine", megabyte, oneSec, eightMbit, eightMbit, false},
		{"within the 10% margin is fine", megabyte, oneSec, 7_500_000, eightMbit, false},
		{"beyond the 10% margin kicks", megabyte, oneSec, 7_000_000, eightMbit, true},
		{"far over the limit kicks", megabyte, oneSec, 1_000_000, eightMbit, true},
		{"zero duration never kicks", megabyte, 0, 1, 0, false},
		{"negative duration never kicks", megabyte, -1, 1, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rate, kick := exceedsMaxBitrate(tc.dataLen, tc.durationNS, tc.max)
			require.Equal(t, tc.wantRate, rate)
			require.Equal(t, tc.wantKick, kick)
		})
	}
}

// 7_000_000 * 1.1 = 7_700_000 < 8_000_000, so it kicks; 7_500_000 * 1.1 =
// 8_250_000 > 8_000_000, so it's within the margin. The two cases bracket the
// 10% wiggle exactly.
func TestExceedsMaxBitrateMarginBoundary(t *testing.T) {
	const eightMbit = 8 * 1000 * 1000
	megabyte := 1000 * 1000
	_, justInside := exceedsMaxBitrate(megabyte, time.Second.Nanoseconds(), 7_300_000)  // *1.1 = 8.03M
	_, justOutside := exceedsMaxBitrate(megabyte, time.Second.Nanoseconds(), 7_200_000) // *1.1 = 7.92M
	require.False(t, justInside, "8Mbit within 10%% of 7.3Mbit max should not kick")
	require.True(t, justOutside, "8Mbit beyond 10%% of 7.2Mbit max should kick")
	require.Equal(t, eightMbit, func() int { r, _ := exceedsMaxBitrate(megabyte, time.Second.Nanoseconds(), 1); return r }())
}
