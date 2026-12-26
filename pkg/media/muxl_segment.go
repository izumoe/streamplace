package media

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"sort"
	"sync"
	"time"

	"github.com/go-gst/go-gst/pkg/gst"
	app "github.com/go-gst/go-gst/pkg/gstapp"
	"stream.place/streamplace/pkg/config"
	"stream.place/streamplace/pkg/gstpipeline"
	"stream.place/streamplace/pkg/log"
	"stream.place/streamplace/pkg/muxl"
)

// SignSegmentStreamFunc drives muxl-sign's streaming per-segment signer over an
// fMP4 input, emitting one signed-segment event per GoP on eventCh. It is the
// only thing muxlSignSegmentElem needs from a signer, so the isolated ingest
// worker can supply a key-PEM-backed closure without a full MediaSigner (and
// without the model/DB a MediaSignerLocal carries).
type SignSegmentStreamFunc func(ctx context.Context, input io.Reader, eventCh chan *muxl.MuxlEvent) error

// MuxlSignSegmentElem builds the gstreamer bin that muxes the incoming
// video+audio into a fragmented MP4 stream, then drives muxl-sign's streaming
// per-segment signer over it. For each GoP it assembles the bare canonical
// .m4s — the per-track signed [c2pa-uuid][muxl-uuid][moof][mdat] runs
// concatenated in track-id order — and hands it to onSegment. That bare .m4s
// is exactly what gets stored, verified, and replicated; no flat MP4 is
// produced here. Presentation headers are synthesized downstream (ValidateMP4
// / playback) only when needed.
func MuxlSignSegmentElem(ctx context.Context, cli *config.CLI, ms MediaSigner, videoTrackCount int, onSegment func(ctx context.Context, segment []byte) error) (gst.Element, error) {
	elem, _, err := muxlSignSegmentElem(ctx, cli, func(ctx context.Context, input io.Reader, events chan *muxl.MuxlEvent) error {
		return ms.SignSegmentStream(ctx, input, events, nil)
	}, videoTrackCount, onSegment)
	return elem, err
}

// muxlSignSegmentElem is MuxlSignSegmentElem's core, parameterized by the raw
// sign-stream function and additionally returning a done channel that closes
// once every signed segment has been drained to onSegment (the signer goroutine
// has finished and the event loop has emptied). The isolated ingest worker waits
// on it to guarantee all segment frames are flushed before it signals a clean
// end-of-stream.
func muxlSignSegmentElem(ctx context.Context, cli *config.CLI, signStream SignSegmentStreamFunc, videoTrackCount int, onSegment func(ctx context.Context, segment []byte) error) (gst.Element, <-chan struct{}, error) {
	if videoTrackCount < 1 || videoTrackCount > MaxRTMPVideoTracks {
		return nil, nil, fmt.Errorf("expected 1 to %d video tracks, got %d", MaxRTMPVideoTracks, videoTrackCount)
	}
	ctx = log.WithLogValues(ctx, "func", "MuxlSignSegmentElem")
	bin := gst.NewBin("muxl-segment-bin").(gst.Bin)
	elem := gst.ElementFactoryMakeWithProperties("mp4mux", map[string]any{
		"name":              "fmp4mux",
		"fragment-mode":     int32(0),
		"fragment-duration": uint32(1),
	})
	if elem == nil {
		return nil, nil, fmt.Errorf("failed to create mp4mux element")
	}
	if !bin.Add(elem) {
		return nil, nil, fmt.Errorf("failed to add mp4mux to bin")
	}

	var gopStartsMu sync.Mutex
	var gopStarts []time.Time
	var sawFirst bool
	for i := range videoTrackCount {
		videoPad := elem.RequestPadSimple("video_%u")
		if videoPad == nil {
			return nil, nil, fmt.Errorf("failed to get video pad %d", i)
		}
		// Older replication peers pair raw decode ticks across renditions.
		// Set one video clock before signing, including mixed frame rates.
		videoPad.SetObjectProperty("trak-timescale", uint32(90000))
		videoGhost := gst.NewGhostPad(fmt.Sprintf("video_%d", i), videoPad)
		if videoGhost == nil || !bin.AddPad(videoGhost) {
			return nil, nil, fmt.Errorf("failed to add video ghost pad %d", i)
		}
		if i == 0 {
			videoGhost.AddProbe(gst.PadProbeTypeBuffer, func(_ gst.Pad, info *gst.PadProbeInfo) gst.PadProbeReturn {
				buf := info.GetBuffer()
				if buf == nil {
					return gst.PadProbeOK
				}
				defer gst.UnsafeBufferUnref(buf)
				isKey := !buf.HasFlags(gst.BufferFlagDeltaUnit)
				gopStartsMu.Lock()
				if !sawFirst || isKey {
					sawFirst = true
					if len(gopStarts) >= 64 {
						gopStarts = append(gopStarts[:0], gopStarts[1:]...)
					}
					gopStarts = append(gopStarts, time.Now())
				}
				gopStartsMu.Unlock()
				return gst.PadProbeOK
			})
		}
	}
	audioPad := elem.RequestPadSimple("audio_%u")
	if audioPad == nil {
		return nil, nil, fmt.Errorf("failed to get audio pad")
	}
	audioGhost := gst.NewGhostPad("audio_0", audioPad)
	if audioGhost == nil {
		return nil, nil, fmt.Errorf("failed to create audio ghost pad")
	}
	if ok := bin.AddPad(audioGhost); !ok {
		return nil, nil, fmt.Errorf("failed to add audio ghost pad to bin")
	}

	// sync=false: this sink feeds the signer, not a display — render as fast as
	// upstream produces. The default (sync=true) made the appsink wait on the
	// pipeline clock per buffer, pacing the whole ingest graph at realtime:
	// harmless for a live source arriving at 1x, but it throttled tests/replays
	// and kept the graph's queues near-full for no benefit. Every other appsink
	// in the tree already sets this.
	appsink := gst.ElementFactoryMakeWithProperties("appsink", map[string]any{
		"name": "muxl-appsink",
		"sync": false,
	})
	if appsink == nil {
		return nil, nil, fmt.Errorf("failed to create appsink element")
	}
	if !bin.Add(appsink) {
		return nil, nil, fmt.Errorf("failed to add appsink to bin")
	}
	if !elem.Link(appsink) {
		return nil, nil, fmt.Errorf("failed to link mp4mux to appsink")
	}

	r, w := io.Pipe()
	go func() {
		<-ctx.Done()
		r.Close()
	}()

	// Cancellation closes the input pipe to flush the final GoP. Keep the
	// signer and event drain alive until that GoP reaches the caller.
	drainCtx := context.WithoutCancel(ctx)

	// Stream the fMP4 through the per-segment signer; each event carries one
	// GoP's per-track signed canonical segments.
	eventCh := make(chan *muxl.MuxlEvent, 16)
	go func() {
		err := signStream(drainCtx, r, eventCh)
		close(eventCh)
		if err != nil && ctx.Err() == nil {
			log.Error(ctx, "error running muxl sign-segment", "error", err)
		}
	}()
	done := make(chan struct{})
	go func() {
		defer close(done)
		var pending []map[string][]byte
		var contributed [MaxRTMPVideoTracks + 1]bool
		var trackIDs [MaxRTMPVideoTracks + 1]string
		publish := func() {
			segment := concatTracksSorted(pending...)
			clear(pending)
			pending = pending[:0]
			clear(contributed[:])
			cli.DumpDebugSegment(drainCtx, "muxl_signed_segment.m4s", bytes.NewReader(segment))
			var ingestStart time.Time
			gopStartsMu.Lock()
			if len(gopStarts) > 0 {
				ingestStart = gopStarts[0]
				gopStarts = gopStarts[1:]
			}
			gopStartsMu.Unlock()
			segCtx := withSegmentTiming(drainCtx, segmentTiming{
				ingestStart: ingestStart,
				signedAt:    time.Now(),
			})
			if err := onSegment(segCtx, segment); err != nil {
				log.Error(drainCtx, "error handling signed segment", "error", err)
			}
		}
		for ev := range eventCh {
			if ev.Type == "init" {
				i := 0
				for id := range ev.TrackInits {
					if i == len(trackIDs) {
						break
					}
					trackIDs[i] = id
					i++
				}
			}
			if ev.Type != "signed-segment" {
				continue
			}
			pending = append(pending, ev.Tracks)
			// Muxl cuts at every video's keyframe, so an event can hold just
			// one track. Publish as soon as every requested video and audio
			// track has contributed, retaining their signed bytes verbatim.
			ready := true
			if videoTrackCount > 1 {
				for i := range videoTrackCount + 1 {
					contributed[i] = contributed[i] || len(ev.Tracks[trackIDs[i]]) > 0
					ready = ready && contributed[i]
				}
			}
			if ready {
				publish()
			}
		}
		// The final native drain may end with a partial batch. Preserve it
		// and let the ordinary validation reject missing video or audio.
		if len(pending) > 0 {
			publish()
		}
	}()

	appsink.(app.AppSink).SetCallbacks(&app.AppSinkCallbacks{
		NewSample: gstpipeline.WriterNewSample(ctx, w),
	})

	return bin, done, nil
}

// concatTracksSorted preserves signed event order and joins each event's
// per-track canonical bytes in the same order as muxl's event byte channel.
func concatTracksSorted(events ...map[string][]byte) []byte {
	size := 0
	for _, tracks := range events {
		for _, track := range tracks {
			size += len(track)
		}
	}
	out := make([]byte, 0, size)
	var keys []string
	for _, tracks := range events {
		keys = keys[:0]
		for k := range tracks {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			out = append(out, tracks[k]...)
		}
	}
	return out
}
