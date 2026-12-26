package media

import (
	"bytes"
	"context"
	"encoding/binary"
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"stream.place/streamplace/pkg/bus"
	"stream.place/streamplace/pkg/config"
	"stream.place/streamplace/pkg/muxl"
)

func canonicalFixtureEvents(tb testing.TB, fixture string) ([]byte, []*muxl.MuxlEvent) {
	tb.Helper()
	input, err := os.ReadFile(getFixture(fixture))
	require.NoError(tb, err)
	ctx := context.Background()
	canonical, err := muxl.RunMuxlCanonicalize(ctx, input, nil)
	require.NoError(tb, err)
	events, err := unwrapMuxlEvents(ctx, canonical)
	require.NoError(tb, err)
	return canonical, events
}

func makeLengthPrefixedNAL(nal []byte) []byte {
	out := make([]byte, 4+len(nal))
	binary.BigEndian.PutUint32(out, uint32(len(nal)))
	copy(out[4:], nal)
	return out
}

func TestH264HasBSlice(t *testing.T) {
	// first_mb_in_slice = 0 (ue: 1), slice_type:
	//   I-slice (2 -> ue: 011), P-slice (0 -> ue: 1), B-slice (1 -> ue: 010), B-slice (6 -> ue: 00111)
	iSlice := makeLengthPrefixedNAL([]byte{0x65, 0xb8, 0x00}) // IDR, ue(0)=1, ue(2)=011 -> 1011_1000
	pSlice := makeLengthPrefixedNAL([]byte{0x41, 0xc0, 0x00}) // P,   ue(0)=1, ue(0)=1   -> 1100_0000
	bSlice := makeLengthPrefixedNAL([]byte{0x01, 0xa0, 0x00}) // B,   ue(0)=1, ue(1)=010 -> 1010_0000
	// Emulation prevention: 00 00 03 01 -> RBSP 00 00 01 (zeros + leading 1) -> ue(15)... test non-VCL then B-slice
	seiPlusB := append(makeLengthPrefixedNAL([]byte{0x06, 0x05, 0x00}), bSlice...)
	// first_mb_in_slice=0, slice_type=6 (B) with 00 00 03 in prefix before slice header check
	bSlice6 := makeLengthPrefixedNAL([]byte{0x01, 0x9c, 0x00}) // 1_00111_00 -> ue(0)=1, ue(6)=00111

	require.False(t, h264HasBSlice(iSlice, 4))
	require.False(t, h264HasBSlice(pSlice, 4))
	require.True(t, h264HasBSlice(bSlice, 4))
	require.True(t, h264HasBSlice(bSlice6, 4))
	require.True(t, h264HasBSlice(seiPlusB, 4))
}

func TestParseMuxlEventsMediaData(t *testing.T) {
	cases := []struct {
		fixture string
		video   string
		audio   string
		width   int
		height  int
		rate    int
	}{
		{"h264-opus-frag.mp4", "h264", "opus", 320, 240, 48000},
		{"av1-aac-frag.mp4", "av1", "aac", 160, 120, 48000},
	}
	for _, tc := range cases {
		t.Run(tc.fixture, func(t *testing.T) {
			_, events := canonicalFixtureEvents(t, tc.fixture)
			md, err := parseMuxlEventsMediaData(events)
			require.NoError(t, err)
			require.Len(t, md.Video, 1)
			require.Len(t, md.Audio, 1)
			require.Equal(t, tc.video, md.Video[0].Codec)
			require.Equal(t, tc.audio, md.Audio[0].Codec)
			require.Equal(t, tc.width, md.Video[0].Width)
			require.Equal(t, tc.height, md.Video[0].Height)
			require.Equal(t, tc.rate, md.Audio[0].Rate)
			require.False(t, md.Video[0].BFrames)
			require.Positive(t, md.Duration)
			require.Positive(t, md.BatchDuration)
		})
	}
}

func TestPacketizeMuxlPureGo(t *testing.T) {
	for _, fixture := range []string{"h264-opus-frag.mp4", "sample-segment.mp4"} {
		t.Run(fixture, func(t *testing.T) {
			canonical, events := canonicalFixtureEvents(t, fixture)
			pkt, err := Packetize(context.Background(), &config.CLI{}, &bus.Seg{
				Muxl:       canonical,
				MuxlEvents: events,
			}, 0)
			require.NoError(t, err)
			require.NotEmpty(t, pkt.Video)
			require.NotEmpty(t, pkt.Audio)
			require.Positive(t, pkt.Duration)
			require.GreaterOrEqual(t, pkt.BatchDuration, pkt.Duration)

			keyframes := 0
			for i, sample := range pkt.Video {
				require.True(t, bytes.HasPrefix(sample.Data, []byte{0, 0, 0, 1}), "sample %d Annex-B prefix", i)
				require.True(t, hasVideoSlice(sample.Data), "sample %d contains VCL slice", i)
				sps, pps := false, false
				for _, typ := range h264NALTypes(sample.Data) {
					switch typ {
					case 7:
						sps = true
					case 8:
						pps = true
					case 5:
						keyframes++
						require.True(t, sps && pps, "sample %d IDR must carry SPS and PPS", i)
					}
				}
			}
			require.Positive(t, keyframes, "fixture must contain at least one IDR")
		})
	}
}

func BenchmarkParseMuxlEventsMediaData(b *testing.B) {
	_, events := canonicalFixtureEvents(b, "sample-segment.mp4")
	_, err := parseMuxlEventsMediaData(events)
	require.NoError(b, err)
	b.ReportAllocs()
	for b.Loop() {
		if _, err := parseMuxlEventsMediaData(events); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkPacketizeMuxlPureGo(b *testing.B) {
	canonical, events := canonicalFixtureEvents(b, "sample-segment.mp4")
	seg := &bus.Seg{Muxl: canonical, MuxlEvents: events}
	ctx := context.Background()
	cli := &config.CLI{}
	_, err := Packetize(ctx, cli, seg, 0)
	require.NoError(b, err)
	b.ReportAllocs()
	for b.Loop() {
		if _, err := Packetize(ctx, cli, seg, 0); err != nil {
			b.Fatal(err)
		}
	}
}

func TestSegmentTimingContext(t *testing.T) {
	ingest := time.Date(2026, 12, 25, 16, 0, 0, 0, time.UTC)
	signed := ingest.Add(1005 * time.Millisecond)
	ctx := withSegmentTiming(context.Background(), segmentTiming{
		ingestStart: ingest,
		signedAt:    signed,
	})
	got := segmentTimingFromContext(ctx)
	require.Equal(t, ingest, got.ingestStart)
	require.Equal(t, signed, got.signedAt)

	// Missing context falls back to signedAt and signedAt - batchDuration.
	fb := resolveSegmentTiming(segmentTimingFromContext(context.Background()), signed, time.Second)
	require.Equal(t, signed, fb.signedAt)
	require.Equal(t, signed.Add(-time.Second), fb.ingestStart)
}
