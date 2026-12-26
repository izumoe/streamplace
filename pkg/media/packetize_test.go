package media

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"math/rand"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-gst/go-glib/pkg/glib/v2"
	"github.com/go-gst/go-gst/pkg/gst"
	app "github.com/go-gst/go-gst/pkg/gstapp"
	"github.com/stretchr/testify/require"
	"golang.org/x/sync/errgroup"
	"stream.place/streamplace/pkg/bus"
	"stream.place/streamplace/pkg/config"
	"stream.place/streamplace/pkg/gstinit"
	"stream.place/streamplace/pkg/gstpipeline"
	"stream.place/streamplace/pkg/muxl"
	"stream.place/streamplace/test/remote"
)

func TestPacketize(t *testing.T) {
	withNoGSTLeaks(t, func() {
		g, _ := errgroup.WithContext(context.Background())
		for range streamplaceTestCount {
			g.Go(func() error {
				innerTestPacketize(t, getFixture("sample-segment.mp4"), 49, 40, time.Duration(800*time.Millisecond))
				return nil
			})
		}
		err := g.Wait()
		require.NoError(t, err)
	})
}

func TestPacketizeMuxl(t *testing.T) {
	t.Run("BasicMuxl", func(t *testing.T) {
		withNoGSTLeaks(t, func() {
			filename := remote.RemoteFixture("c6b57a53fc5a2234dbdd388922f0e293d8063d2b30620321e974b7c85640f228/2026-03-17T19-02-08-607Z-muxl_segment_input.fmp4")
			innerTestPacketize(t, filename, 60, 50, time.Duration(1000*time.Millisecond))
		})
	})
	t.Run("ThreeSecondSeg", func(t *testing.T) {
		withNoGSTLeaks(t, func() {
			filename2 := remote.RemoteFixture("5e2bca8cd42ad624d505c73f7b54ec761639416ef556d83145d37b730ed3606a/2026-04-11T22-24-11-527Z-packetize-input-019d7ea5-3d07-7606-b088-1a7bc315d009.mp4")
			innerTestPacketize(t, filename2, 180, 150, time.Duration(3000*time.Millisecond))
		})
	})
	t.Run("TenSecondSeg", func(t *testing.T) {
		withNoGSTLeaks(t, func() {
			filename3 := remote.RemoteFixture("82d20ee62b02f1c3a727b3001f1fa939afb757f9f205fa438d7b5753e1253eef/2026-04-11T22-39-41-861Z-packetize-input-019d7eb3-6f24-776c-ba1b-2f909a2379d7.mp4")
			innerTestPacketize(t, filename3, 300, 502, time.Duration(10040*time.Millisecond))
		})
	})
}

func innerTestPacketize(t *testing.T, filename string, expectedVideo int, expectedAudio int, expectedDuration time.Duration) {
	inputFile, err := os.Open(filename)
	require.NoError(t, err)
	defer inputFile.Close()

	bs, err := io.ReadAll(inputFile)
	require.NoError(t, err)

	testSeg := &bus.Seg{
		Data:     bs,
		Filepath: filename,
	}

	packet, err := Packetize(context.Background(), &config.CLI{}, testSeg, 0)
	require.NoError(t, err)
	require.NotNil(t, packet)
	require.Equal(t, expectedVideo, len(packet.Video))
	require.Equal(t, expectedAudio, len(packet.Audio))
	require.Equal(t, expectedDuration, packet.Duration)
}

// Canonical source segments take the Muxl path even when a presentation is
// supplied too. Its output must carry the same samples and timing as the
// single-Opus presentation, including the parameter sets needed to join on an IDR.
func TestPacketizeCanonicalSegment(t *testing.T) {
	withNoGSTLeaks(t, func() {
		flat, canonical := packetizeFixture(t)
		ctx := context.Background()
		want, err := Packetize(ctx, &config.CLI{}, &bus.Seg{Data: flat}, 0)
		require.NoError(t, err)
		got, err := Packetize(ctx, &config.CLI{}, &bus.Seg{
			Data: []byte("stale presentation"),
			Muxl: canonical,
		}, 0)
		require.NoError(t, err)
		require.Equal(t, want.Duration, got.Duration, "canonical and presentation durations match")
		// Flat MP4 rounds the movie span to its 1000Hz timescale; canonical keeps exact ticks.
		require.InDelta(t, want.BatchDuration, got.BatchDuration, float64(time.Millisecond))
		require.Equal(t, want.Audio, got.Audio, "canonical and presentation audio match")
		require.Equal(t, want.Stems, got.Stems, "canonical and presentation stems match")
		require.Len(t, got.Video, len(want.Video))
		syntheticAUD := []byte{0, 0, 0, 1, 0x09, 0xf0}
		for i := range want.Video {
			require.Equal(t, want.Video[i].Duration, got.Video[i].Duration, "sample %d duration matches", i)
			require.Equal(t, bytes.TrimPrefix(want.Video[i].Data, syntheticAUD), got.Video[i].Data, "sample %d bytes match (ignoring synthetic AUD)", i)
		}
		require.NotEmpty(t, got.Video)
		require.NotEmpty(t, got.Audio)
		require.Positive(t, got.Duration)

		// The captured fixture starts with two pictures at the same timestamp.
		// Preserve that zero gap rather than inventing uniform frame spacing.
		require.Zero(t, got.Video[0].Duration)
		keyframes := 0
		for i, sample := range got.Video {
			require.True(t, bytes.HasPrefix(sample.Data, []byte{0, 0, 1}) || bytes.HasPrefix(sample.Data, []byte{0, 0, 0, 1}),
				"sample %d uses byte-stream framing", i)
			require.True(t, hasVideoSlice(sample.Data), "sample %d contains a picture", i)
			if i > 0 {
				require.Positive(t, sample.Duration, "sample %d retains its source duration", i)
			}
			sps, pps := false, false
			for _, typ := range h264NALTypes(sample.Data) {
				switch typ {
				case 7:
					sps = true
				case 8:
					pps = true
				case 5:
					keyframes++
					require.True(t, sps && pps, "sample %d has SPS and PPS before its IDR", i)
				}
			}
		}
		require.Positive(t, keyframes, "fixture exercises keyframe header insertion")
	})
}

func TestPacketizePreservesVideoTimeline(t *testing.T) {
	for _, fixture := range []string{"h264-opus-frag.mp4", "few-video-frames.mp4", "short-video.mp4"} {
		t.Run(fixture, func(t *testing.T) {
			withNoGSTLeaks(t, func() {
				ctx := context.Background()
				var segments [][]byte
				if fixture == "h264-opus-frag.mp4" {
					segments = allSignedBareSegments(t, ctx, newBareSegmentSigner(t), getFixture(fixture))
				} else {
					input, err := os.ReadFile(getFixture(fixture))
					require.NoError(t, err)
					canonical, err := muxl.RunMuxlCanonicalize(ctx, input, nil)
					require.NoError(t, err)
					events, err := unwrapMuxlEvents(ctx, canonical)
					require.NoError(t, err)
					_, tracks := catalogAndTracks(events)
					require.NotEmpty(t, tracks)
					segments = [][]byte{concatTracksByID(tracks)}
				}
				require.NotEmpty(t, segments)
				for _, segment := range segments {
					events, err := unwrapMuxlEvents(ctx, segment)
					require.NoError(t, err)
					catalog, _ := catalogAndTracks(events)
					require.NotNil(t, catalog)
					require.NotNil(t, catalog.Video)
					require.Len(t, catalog.Video.Renditions, 1)
					for _, track := range catalog.Video.Renditions {
						trackID := fmt.Sprint(track.TrackID())
						var source time.Duration
						for _, event := range events {
							source += time.Duration(float64(event.Durations[trackID]) / float64(track.Timescale()) * float64(time.Second))
						}
						require.Positive(t, source)
						packet, err := Packetize(ctx, &config.CLI{}, &bus.Seg{Muxl: segment}, 0)
						require.NoError(t, err)
						require.NotEmpty(t, packet.Video)
						require.NotEmpty(t, packet.Audio)
						var received time.Duration
						for _, sample := range packet.Video {
							received += sample.Duration
						}
						require.InDelta(t, source, received, float64(time.Microsecond),
							"video RTP timing must retain its signed span, independent of audio packet rounding")
					}
				}
			})
		})
	}
}

func TestPacketizeMeasuresPublicationBatch(t *testing.T) {
	withNoGSTLeaks(t, func() {
		flat, _ := packetizeFixture(t)
		packet, err := Packetize(context.Background(), &config.CLI{}, &bus.Seg{Data: flat}, 0)
		require.NoError(t, err)
		require.GreaterOrEqual(t, packet.BatchDuration, packet.Duration,
			"a complete publication batch includes the full audio timeline")
		var video time.Duration
		for _, sample := range packet.Video {
			video += sample.Duration
		}
		require.GreaterOrEqual(t, packet.BatchDuration, video)
	})
	for _, offset := range []time.Duration{0, 250 * time.Millisecond} {
		t.Run(offset.String(), func(t *testing.T) {
			withNoGSTLeaks(t, func() {
				flat := runSynthPipeline(t, context.Background(), fmt.Sprintf(
					"videotestsrc num-buffers=30 ! video/x-raw,width=160,height=120,framerate=30/1 ! x264enc tune=zerolatency speed-preset=ultrafast ! h264parse ! mp4mux name=mux ! appsink name=sink audiotestsrc num-buffers=50 samplesperbuffer=960 timestamp-offset=%d ! audio/x-raw,rate=48000,channels=1 ! audioconvert ! opusenc ! mux.", offset))
				packet, err := Packetize(context.Background(), &config.CLI{}, &bus.Seg{Data: flat}, 0)
				require.NoError(t, err)
				require.InDelta(t, packet.Duration+offset, packet.BatchDuration, float64(40*time.Millisecond),
					"batch span includes the gap before a later audio track; audio pacing duration stays separate")
			})
		})
	}
}

// Both benchmark inputs contain the same real GoP. Fixture parsing and
// presentation synthesis happen before the timed packetization loop.
func packetizeFixture(tb testing.TB) (flat, canonical []byte) {
	tb.Helper()
	fixture, err := os.ReadFile(getFixture("sample-segment.mp4"))
	require.NoError(tb, err)
	ctx := context.Background()
	canonicalMP4, err := muxl.RunMuxlCanonicalize(ctx, fixture, nil)
	require.NoError(tb, err)
	events, err := unwrapMuxlEvents(ctx, canonicalMP4)
	require.NoError(tb, err)
	_, tracks := catalogAndTracks(events)
	require.NotEmpty(tb, tracks)
	canonical = concatTracksByID(tracks)
	var presentation bytes.Buffer
	require.NoError(tb, muxl.RunMuxlWrap(ctx, bytes.NewReader(canonical), "flat", &presentation))
	return presentation.Bytes(), canonical
}

func BenchmarkPacketize(b *testing.B) {
	gstinit.InitGST()
	flat, canonical := packetizeFixture(b)
	for _, tc := range []struct {
		name string
		seg  *bus.Seg
	}{
		{name: "flat", seg: &bus.Seg{Data: flat}},
		{name: "canonical", seg: &bus.Seg{Muxl: canonical}},
	} {
		b.Run(tc.name, func(b *testing.B) {
			ctx := context.Background()
			cli := &config.CLI{}
			_, err := Packetize(ctx, cli, tc.seg, 0)
			require.NoError(b, err)
			b.ReportAllocs()
			b.SetBytes(int64(len(tc.seg.Data) + len(tc.seg.Muxl)))
			for b.Loop() {
				packet, err := Packetize(ctx, cli, tc.seg, 0)
				if err != nil {
					b.Fatal(err)
				}
				if len(packet.Video) == 0 || len(packet.Audio) == 0 {
					b.Fatal("packetization lost a track")
				}
			}
		})
	}
}

// captionSEINAL builds a minimal valid closed-caption SEI NAL (payload_type 4,
// user_data_registered_itu_t_t35, ATSC A/53 "GA94", two CEA-608 control-code
// pairs) — the kind of NAL a stream with embedded captions carries. Raw NAL
// bytes, no length/start-code framing.
func captionSEINAL() []byte {
	t35 := []byte{
		0xb5,       // itu_t_t35_country_code: United States
		0x00, 0x31, // itu_t_t35_provider_code: ATSC
		'G', 'A', '9', '4', // user_identifier
		0x03,             // user_data_type_code: cc_data
		0x40 | 0x02,      // process_cc_data_flag, cc_count=2
		0xff,             // em_data
		0xfc, 0x94, 0xae, // cc_valid, NTSC field 1: ENM
		0xfc, 0x94, 0x20, // cc_valid, NTSC field 1: RCL
		0xff, // marker_bits
	}
	sei := []byte{0x06, 0x04, byte(len(t35))}
	sei = append(sei, t35...)
	return append(sei, 0x80) // rbsp_trailing_bits
}

// makeTrailingCaptionSEIFlatMP4 synthesizes the sample shape MistServer
// produces for a stream with embedded closed captions: a flat fragmented MP4
// whose video samples end with a caption SEI *after* the frame's slice.
// Returns the mp4 and how many samples carry the trailing SEI. When
// h264parse re-parses such a stream it splits each trailing SEI into its own
// slice-less, timestamp-less AU — the shape Packetize must not emit as a
// standalone video frame.
func makeTrailingCaptionSEIFlatMP4(t *testing.T, ctx context.Context, frames, seiEvery int) ([]byte, int) {
	t.Helper()
	gstinit.InitGST()

	// Encode raw AUs in avc stream-format (length-prefixed NALs), so appending
	// a length-prefixed SEI to a sample is valid surgery.
	type au struct {
		data []byte
		pts  gst.ClockTime
		dur  gst.ClockTime
	}
	aus := []au{}
	var vcaps *gst.Caps
	encElem, err := gst.ParseLaunch(fmt.Sprintf(
		"videotestsrc num-buffers=%d ! video/x-raw,width=320,height=240,framerate=30/1 ! x264enc tune=zerolatency speed-preset=ultrafast key-int-max=30 ! h264parse ! video/x-h264,stream-format=avc,alignment=au ! appsink name=sink", frames))
	require.NoError(t, err)
	encPipeline := encElem.(gst.Pipeline)
	sinkEle := encPipeline.GetByName("sink")
	require.NotNil(t, sinkEle)
	sinkEle.(app.AppSink).SetCallbacks(&app.AppSinkCallbacks{
		NewSample: func(sink app.AppSink) gst.FlowReturn {
			sample := sink.PullSample()
			if sample == nil {
				return gst.FlowEOS
			}
			if vcaps == nil {
				vcaps = sample.GetCaps()
			}
			buffer := sample.GetBuffer()
			data, err := copyBufferData(buffer)
			if err != nil {
				return gst.FlowError
			}
			aus = append(aus, au{
				data: data,
				pts:  buffer.PTS(),
				dur:  buffer.Duration(),
			})
			return gst.FlowOK
		},
	})
	busErr := make(chan error, 1)
	go func() { busErr <- gstpipeline.HandleBusMessages(ctx, encPipeline) }()
	require.NotEqual(t, gst.StateChangeFailure, encPipeline.SetState(gst.StatePlaying))
	require.NoError(t, <-busErr)
	require.NotEqual(t, gst.StateChangeFailure, encPipeline.SetState(gst.StateNull))
	require.Len(t, aus, frames)
	require.NotNil(t, vcaps)

	// x264enc offsets its output timestamps by a huge constant (its
	// negative-DTS avoidance trick). Rebase to zero so the video timeline
	// lines up with the audio track below — mismatched timelines make qtmux
	// wait forever for the tracks to interleave.
	base := aus[0].pts
	for i := range aus {
		aus[i].pts -= base
	}

	// The surgery: append a caption SEI to every seiEvery-th sample. seiEvery
	// must not divide frames evenly — a trailing SEI on the very last frame
	// has no following frame to ride with and is (acceptably) dropped, which
	// would confuse the survival assertion.
	require.NotZero(t, frames%seiEvery)
	sei := captionSEINAL()
	prefixed := make([]byte, 4+len(sei))
	binary.BigEndian.PutUint32(prefixed, uint32(len(sei)))
	copy(prefixed[4:], sei)
	seiCount := 0
	for i := seiEvery - 1; i < len(aus)-1; i += seiEvery {
		aus[i].data = append(aus[i].data, prefixed...)
		seiCount++
	}
	require.NotZero(t, seiCount)

	// Remux the doctored AUs (plus an Opus track, which Packetize requires)
	// into a fragmented MP4.
	audioBuffers := (frames*48000/30)/1024 + 1
	// Pad names are explicit: the appsrc's caps aren't known at parse time, so
	// without them gst-parse guesses which mux request pad to link (and
	// guesses wrong).
	muxElem, err := gst.ParseLaunch(strings.Join([]string{
		"mp4mux name=mux fragment-duration=500 ! appsink name=sink",
		"appsrc name=vsrc format=time ! mux.video_0",
		fmt.Sprintf("audiotestsrc num-buffers=%d samplesperbuffer=1024 ! audio/x-raw,rate=48000,channels=2 ! audioconvert ! opusenc ! mux.audio_0", audioBuffers),
	}, "\n"))
	require.NoError(t, err)
	muxPipeline := muxElem.(gst.Pipeline)
	vsrcEle := muxPipeline.GetByName("vsrc")
	require.NotNil(t, vsrcEle)
	vsrcEle.SetObjectProperty("caps", vcaps)
	idx := 0
	vsrcEle.(app.AppSrc).SetCallbacks(&app.AppSrcCallbacks{
		NeedData: func(self app.AppSrc, _ uint) {
			if idx >= len(aus) {
				self.EndOfStream()
				return
			}
			a := aus[idx]
			idx++
			buffer := gst.NewBufferWrappedBytes(glib.NewBytes(a.data))
			buffer.SetPTS(a.pts)
			buffer.SetDuration(a.dur)
			self.PushBuffer(buffer)
		},
	})
	outSinkEle := muxPipeline.GetByName("sink")
	require.NotNil(t, outSinkEle)
	var out bytes.Buffer
	outSinkEle.(app.AppSink).SetCallbacks(&app.AppSinkCallbacks{
		NewSample: gstpipeline.WriterNewSample(ctx, &out),
	})
	busErr2 := make(chan error, 1)
	go func() { busErr2 <- gstpipeline.HandleBusMessages(ctx, muxPipeline) }()
	require.NotEqual(t, gst.StateChangeFailure, muxPipeline.SetState(gst.StatePlaying))
	require.NoError(t, <-busErr2)
	require.NotEqual(t, gst.StateChangeFailure, muxPipeline.SetState(gst.StateNull))
	require.NotEmpty(t, out.Bytes())
	return out.Bytes(), seiCount
}

// countCaptionSEIs counts caption SEI NALs (nal type 6, payload_type 4) in
// byte-stream H264 data.
func countCaptionSEIs(data []byte) int {
	count := 0
	for i := 0; i+4 < len(data); i++ {
		if data[i] != 0 || data[i+1] != 0 {
			continue
		}
		var nalIdx int
		if data[i+2] == 1 {
			nalIdx = i + 3
		} else if data[i+2] == 0 && i+5 < len(data) && data[i+3] == 1 {
			nalIdx = i + 4
		} else {
			continue
		}
		if data[nalIdx]&0x1f == 6 && data[nalIdx+1] == 0x04 {
			count++
		}
		i = nalIdx // skip the matched start code (else a 4-byte code re-matches as 3-byte)
	}
	return count
}

// TestPacketizeTrailingCaptionSEI: streams with embedded closed captions
// carry trailing caption SEIs that h264parse splits into slice-less,
// timestamp-less AUs. Packetize must fold those into the next real frame —
// not emit them as standalone video "frames", which inflate the frame count
// (skewing the sender's synthesized timing) and break strict WebRTC decoders
// (iOS VideoToolbox errors on a picture-less access unit).
func TestPacketizeTrailingCaptionSEI(t *testing.T) {
	withNoGSTLeaks(t, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		const frames = 60
		flat, seiCount := makeTrailingCaptionSEIFlatMP4(t, ctx, frames, 7)

		packet, err := Packetize(context.Background(), &config.CLI{}, &bus.Seg{Data: flat}, 0)
		require.NoError(t, err)
		require.NotNil(t, packet)

		// Exactly one output sample per input frame — caption SEIs must not
		// become frames of their own.
		require.Equal(t, frames, len(packet.Video))
		totalSEIs := 0
		for i, v := range packet.Video {
			require.True(t, hasVideoSlice(v.Data), "video sample %d has no picture", i)
			totalSEIs += countCaptionSEIs(v.Data)
			// Real per-sample timing: ~33ms at 30fps, no sample burned by a
			// zero-length caption "frame". The final sample uses its native
			// buffer duration rather than a following timestamp.
			if i < len(packet.Video)-1 {
				require.InDelta(t, 33*time.Millisecond, v.Duration, float64(10*time.Millisecond),
					"video sample %d duration", i)
			}
		}
		// ...and the captions must survive, riding with real frames.
		require.Equal(t, seiCount, totalSEIs)
		require.NotEmpty(t, packet.Audio)
	})
}

// TestFinalizeSampleDurations covers the duration synthesis rules: durations
// come from successive timestamps (preserving gaps from dropped frames), the
// buffer's own duration is the fallback, and the final sample stretches to
// the end of the segment when the track would otherwise end early.
func TestFinalizeSampleDurations(t *testing.T) {
	ms := func(n int) time.Duration { return time.Duration(n) * time.Millisecond }

	t.Run("UniformTimeline", func(t *testing.T) {
		raw := []rawSample{
			{ts: ms(0), hasTS: true, bufDur: ms(33), hasDur: true},
			{ts: ms(33), hasTS: true, bufDur: ms(33), hasDur: true},
			{ts: ms(66), hasTS: true, bufDur: ms(34), hasDur: true},
		}
		out := finalizeSampleDurations(raw, ms(100))
		require.Equal(t, []time.Duration{ms(33), ms(33), ms(34)},
			[]time.Duration{out[0].Duration, out[1].Duration, out[2].Duration})
	})

	t.Run("GapFromDroppedFrames", func(t *testing.T) {
		// An encoder under bandwidth pressure sent two frames, dropped ~1s,
		// then sent another: the gap belongs to the sample before it.
		raw := []rawSample{
			{ts: ms(0), hasTS: true, bufDur: ms(33), hasDur: true},
			{ts: ms(33), hasTS: true, bufDur: ms(33), hasDur: true},
			{ts: ms(1033), hasTS: true, bufDur: ms(33), hasDur: true},
		}
		out := finalizeSampleDurations(raw, ms(1066))
		require.Equal(t, ms(33), out[0].Duration)
		require.Equal(t, ms(1000), out[1].Duration)
		require.Equal(t, ms(33), out[2].Duration)
	})

	t.Run("LastSampleStretchesToSegmentEnd", func(t *testing.T) {
		// Fill a known track span when the last sample's native duration
		// alone would leave its timeline short.
		raw := []rawSample{
			{ts: ms(0), hasTS: true, bufDur: ms(33), hasDur: true},
		}
		out := finalizeSampleDurations(raw, ms(4000))
		require.Equal(t, ms(4000), out[0].Duration)
	})

	t.Run("NoStretchWhenTrackFillsSegment", func(t *testing.T) {
		// Video already spans past the (audio-derived) total: leave it alone.
		raw := []rawSample{
			{ts: ms(0), hasTS: true, bufDur: ms(33), hasDur: true},
			{ts: ms(33), hasTS: true, bufDur: ms(34), hasDur: true},
		}
		out := finalizeSampleDurations(raw, ms(50))
		require.Equal(t, ms(33), out[0].Duration)
		require.Equal(t, ms(34), out[1].Duration)
	})

	t.Run("Empty", func(t *testing.T) {
		require.Empty(t, finalizeSampleDurations(nil, ms(1000)))
	})
}

// TestPacketizeSingleTrackSegment: a segment can arrive with only one track —
// notably video-with-no-audio, seen in the wild when an encoder under
// bandwidth pressure sheds everything but keyframes and a whole GoP's worth
// of audio goes missing. ConcatDemuxBin pre-wires both branches, and the
// demux only EOSes pads it actually created, so before the no-more-pads
// backstop the trackless branch never completed: Packetize hung until its
// timeout and the segment vanished from WebRTC playback entirely. It must
// complete promptly with the missing track empty instead.
func TestPacketizeSingleTrackSegment(t *testing.T) {
	t.Run("VideoOnly", func(t *testing.T) {
		withNoGSTLeaks(t, func() {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			flat := runSynthPipeline(t, ctx,
				"videotestsrc num-buffers=30 ! video/x-raw,width=320,height=240,framerate=30/1 ! x264enc tune=zerolatency speed-preset=ultrafast ! h264parse ! mp4mux fragment-duration=500 ! appsink name=sink")
			packet, err := Packetize(context.Background(), &config.CLI{}, &bus.Seg{Data: flat}, 0)
			require.NoError(t, err)
			require.Equal(t, 30, len(packet.Video))
			require.Empty(t, packet.Audio)
			// Duration falls back to the video span when there's no audio to
			// derive it from — the sender's latency accounting needs the time
			// this segment actually occupies. 30 frames at 30fps ≈ 1s.
			require.InDelta(t, time.Second, packet.Duration, float64(100*time.Millisecond))
		})
	})
	t.Run("AudioOnly", func(t *testing.T) {
		withNoGSTLeaks(t, func() {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			flat := runSynthPipeline(t, ctx,
				"audiotestsrc num-buffers=48 samplesperbuffer=1024 ! audio/x-raw,rate=48000,channels=2 ! audioconvert ! opusenc ! mp4mux fragment-duration=500 ! appsink name=sink")
			packet, err := Packetize(context.Background(), &config.CLI{}, &bus.Seg{Data: flat}, 0)
			require.NoError(t, err)
			require.Empty(t, packet.Video)
			require.NotEmpty(t, packet.Audio)
		})
	})
}

func TestPacketizeInvalid(t *testing.T) {
	// cur := goleak.IgnoreCurrent()
	// defer goleak.VerifyNone(t, cur)
	withNoGSTLeaks(t, func() {
		rng := rand.New(rand.NewSource(42))
		randomData := make([]byte, 1024*1024) // 1MB
		_, err := rng.Read(randomData)
		require.NoError(t, err)
		packet, err := Packetize(context.Background(), &config.CLI{}, &bus.Seg{
			Data: randomData,
		}, 0)
		require.Error(t, err)
		require.Nil(t, packet)
	})
}
