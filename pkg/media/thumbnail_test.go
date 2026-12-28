package media

import (
	"bytes"
	"context"
	"fmt"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"runtime"
	"testing"
	"time"

	"github.com/go-gst/go-glib/pkg/gobject/v2"
	"github.com/go-gst/go-gst/pkg/gst"
	"github.com/stretchr/testify/require"
	"golang.org/x/sync/errgroup"
	"stream.place/streamplace/pkg/log"
	"stream.place/streamplace/pkg/muxl"
	"stream.place/streamplace/test/remote"
)

func TestThumbnailDecoderThreads(t *testing.T) {
	withNoGSTLeaks(t, func() {
		for _, name := range []string{"avdec_h264", "avdec_libdav1d"} {
			t.Run(name, func(t *testing.T) {
				decoder := gst.ElementFactoryMake(name, "")
				require.NotNil(t, decoder)
				require.NotEqual(t, gobject.InvalidValue, decoder.ObjectProperty("max-threads"), "software decoder must expose its thread limit")
				decoder.SetObjectProperty("max-threads", int32(8))
				pipeline := gst.NewPipeline("").(gst.Pipeline)
				handler := pipeline.ConnectDeepElementAdded(boundThumbnailDecoderThreads)
				defer pipeline.HandlerDisconnect(handler)
				defer pipeline.SetState(gst.StateNull)
				nested := gst.NewBin("").(gst.Bin)
				require.True(t, pipeline.Add(nested))
				require.True(t, nested.Add(decoder))
				require.Equal(t, int32(min(runtime.NumCPU(), 4)), decoder.ObjectProperty("max-threads"))
				other := gst.ElementFactoryMake(name, "")
				require.Equal(t, int32(0), other.ObjectProperty("max-threads"), "other media pipelines keep automatic threading")
			})
		}
	})
}

var thumbnailTestCases = []struct {
	name      string
	fixtureFn func() string
}{
	{
		name: "SampleSegment",
		fixtureFn: func() string {
			return getFixture("sample-segment.mp4")
		},
	},
}

func TestThumbnail(t *testing.T) {
	for _, tc := range thumbnailTestCases {
		t.Run(tc.name, func(t *testing.T) {
			withNoGSTLeaks(t, func() {
				inputFile, err := os.Open(tc.fixtureFn())
				require.NoError(t, err)
				defer inputFile.Close()
				bs, err := io.ReadAll(inputFile)
				require.NoError(t, err)

				ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				defer cancel()
				ctx = log.WithDebugValue(ctx, map[string]map[string]int{"function": {"Thumbnail": 9}})
				g, ctx := errgroup.WithContext(ctx)

				for i := 0; i < streamplaceTestCount; i++ {
					g.Go(func() error {
						start := time.Now()
						thumbnail := bytes.Buffer{}
						err := Thumbnail(ctx, bytes.NewReader(bs), &thumbnail, "jpeg")
						if err != nil {
							return err
						}
						if thumbnail.Len() == 0 {
							return fmt.Errorf("thumbnail buffer is empty")
						}
						// For jpeg, apply broad range checking for muxl, strict for sample-segment
						require.Greater(t, thumbnail.Len(), 100)
						require.WithinDuration(t, start, time.Now(), 10*time.Second)
						return nil
					})
				}

				err = g.Wait()
				require.NoError(t, err)
			})
		})
	}
}

// TestThumbnailFromSegment exercises the VOD thumbnail decode path
// (thumbnailFromMP4) by hammering the decodebin pipeline on each fixture
// under the leak checker. The fragmented fmp4 fixtures are fed straight to
// decodebin — no muxl flatten — matching what ThumbnailFromSegment now does.
func TestThumbnailFromSegment(t *testing.T) {
	for _, tc := range thumbnailTestCases {
		t.Run(tc.name, func(t *testing.T) {
			withNoGSTLeaks(t, func() {
				bs, err := os.ReadFile(tc.fixtureFn())
				require.NoError(t, err)

				ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
				defer cancel()

				g, ctx := errgroup.WithContext(ctx)
				for i := 0; i < streamplaceTestCount; i++ {
					g.Go(func() error {
						var thumbnail bytes.Buffer
						if err := thumbnailFromMP4(ctx, bs, &thumbnail, "jpeg"); err != nil {
							return err
						}
						if thumbnail.Len() == 0 {
							return fmt.Errorf("thumbnail buffer is empty")
						}
						return nil
					})
				}
				require.NoError(t, g.Wait())
			})
		})
	}
}

// This segment once caused a segfault in gst-libav.
// It doesn't gotta work but it does gotta not crash.
func TestThumbnailKryptonite(t *testing.T) {
	withNoGSTLeaks(t, func() {
		inputFile, err := os.Open(remote.RemoteFixture("46c876d5e6c4124275b8856431833adaad31cb5246caca8ded9dc4d37de400a4/kryptonite-screenshot.mp4"))
		require.NoError(t, err)
		defer inputFile.Close()
		bs, err := io.ReadAll(inputFile)
		require.NoError(t, err)

		thumbnail := bytes.Buffer{}
		err = Thumbnail(context.Background(), bytes.NewReader(bs), &thumbnail, "png")
		require.NoError(t, err)
		require.Greater(t, thumbnail.Len(), 0)
		img, err := png.Decode(bytes.NewReader(thumbnail.Bytes()))
		require.NoError(t, err)
		require.Greater(t, img.Bounds().Dx(), 0)
		require.Greater(t, img.Bounds().Dy(), 0)
	})
}

// This segment once caused the jpeg encoder to stall.
// So now we have snapshot=false.
func TestThumbnailStall(t *testing.T) {
	withNoGSTLeaks(t, func() {
		inputFile, err := os.Open(remote.RemoteFixture("aef704b702d24de7cf2ae453f4def763f3b39f4f353c8a1602f59cb995aafb53/broken-thumbnail.mp4"))
		require.NoError(t, err)
		defer inputFile.Close()
		bs, err := io.ReadAll(inputFile)
		require.NoError(t, err)
		thumbnail := bytes.Buffer{}
		err = Thumbnail(context.Background(), bytes.NewReader(bs), &thumbnail, "jpeg")
		require.NoError(t, err)
		// This is inconsistent. Which is concerning.
		// Testing gave ~22000 bytes
		require.Greater(t, thumbnail.Len(), 20000)
		require.Less(t, thumbnail.Len(), 25000)
	})
}

func TestThumbnailFromEvents(t *testing.T) {
	withNoGSTLeaks(t, func() {
		ctx := log.WithDebugValue(context.Background(), map[string]map[string]int{"function": {"thumbnailFromMP4": 4}})
		raw, err := os.ReadFile(getFixture("sample-segment.mp4"))
		require.NoError(t, err)
		canonical, err := muxl.RunMuxlCanonicalize(ctx, raw, nil)
		require.NoError(t, err)
		events, err := unwrapMuxlEvents(ctx, canonical)
		require.NoError(t, err)

		var out bytes.Buffer
		require.NoError(t, ThumbnailFromEvents(ctx, events, &out, "jpeg"))
		require.Greater(t, out.Len(), 0)
		img, err := jpeg.Decode(bytes.NewReader(out.Bytes()))
		require.NoError(t, err)
		require.Greater(t, img.Bounds().Dx(), 0)
		require.Greater(t, img.Bounds().Dy(), 0)

		var empty bytes.Buffer
		err = ThumbnailFromEvents(ctx, nil, &empty, "jpeg")
		require.ErrorContains(t, err, "thumbnail source has no video")
	})
}
