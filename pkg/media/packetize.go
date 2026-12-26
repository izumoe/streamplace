package media

import (
	"bytes"
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/abema/go-mp4"
	"github.com/go-gst/go-gst/pkg/gst"
	app "github.com/go-gst/go-gst/pkg/gstapp"
	"github.com/google/uuid"
	"stream.place/streamplace/pkg/bus"
	"stream.place/streamplace/pkg/config"
	"stream.place/streamplace/pkg/constants"
	"stream.place/streamplace/pkg/gstpipeline"
	"stream.place/streamplace/pkg/log"
	"stream.place/streamplace/pkg/muxl"
)

// hasVideoSlice reports whether byte-stream H264 data contains a VCL NAL
// (coded slice, nal_unit_type 1–5) — i.e. an actual picture, as opposed to
// bare parameter sets or SEI metadata.
func hasVideoSlice(data []byte) bool {
	for i := 0; i+3 < len(data); i++ {
		if data[i] != 0 || data[i+1] != 0 {
			continue
		}
		var nalIdx int
		if data[i+2] == 1 {
			nalIdx = i + 3
		} else if data[i+2] == 0 && i+4 < len(data) && data[i+3] == 1 {
			nalIdx = i + 4
		} else {
			continue
		}
		if nalIdx < len(data) {
			if t := data[nalIdx] & 0x1f; t >= 1 && t <= 5 {
				return true
			}
		}
		i = nalIdx // skip the matched start code (else a 4-byte code re-matches as 3-byte)
	}
	return false
}

// take in a segment and return a bunch of packets suitable for webrtc
func Packetize(ctx context.Context, cli *config.CLI, seg *bus.Seg, videoID uint32) (*bus.PacketizedSegment, error) {

	uu, err := uuid.NewV7()
	if err != nil {
		return nil, fmt.Errorf("failed to generate UUID: %w", err)
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	ctx = log.WithLogValues(ctx, "func", "Packetize", "uuid", uu.String())

	if len(seg.Muxl) > 0 {
		events := seg.MuxlEvents
		if len(events) == 0 {
			var err error
			events, err = unwrapMuxlEvents(ctx, seg.Muxl)
			if err != nil {
				return nil, err
			}
		}
		return packetizeMuxlEvents(events, videoID)
	}

	audio := []muxl.MuxlAudioConfig{{}}
	var audioStarts []time.Duration
	cli.DumpDebugSegment(ctx, fmt.Sprintf("packetize-input-%s.mp4", uu.String()), bytes.NewReader(seg.Data))

	pipelineSlice := []string{
		fmt.Sprintf("%s name=videoparse ! video/x-h264,stream-format=byte-stream ! appsink sync=false name=videoappsink", constants.Queue2Big),
	}

	for i := range audio {
		pipelineSlice = append(pipelineSlice, fmt.Sprintf("%s name=audioparse%d ! appsink sync=false name=audioappsink%d", constants.Queue2Big, i, i))
	}

	pipelineElem, err := gst.ParseLaunch(strings.Join(pipelineSlice, "\n"))
	if err != nil {
		return nil, fmt.Errorf("failed to create GStreamer pipeline: %w", err) //nolint:all
	}
	pipeline, ok := pipelineElem.(gst.Pipeline)
	if !ok {
		return nil, fmt.Errorf("failed to create GStreamer pipeline: not a pipeline")
	}

	demuxBin, err := ConcatDemuxBin(ctx, seg, true, len(audio))
	if err != nil {
		return nil, fmt.Errorf("failed to create concat bin: %w", err)
	}

	if !pipeline.Add(demuxBin) {
		return nil, fmt.Errorf("failed to add demux bin to bin")
	}

	demuxBinPadVideoSrc := demuxBin.GetStaticPad("video_0")
	if demuxBinPadVideoSrc == nil {
		return nil, fmt.Errorf("failed to get demux bin video src pad")
	}

	videoParse := pipeline.GetByName("videoparse")
	if videoParse == nil {
		return nil, fmt.Errorf("failed to get video parse element")
	}

	linked := demuxBinPadVideoSrc.Link(videoParse.GetStaticPad("sink"))
	if linked != gst.PadLinkOK {
		return nil, fmt.Errorf("failed to link demux bin video src pad to video parse element: %v", linked)
	}

	for i := range audio {
		src := demuxBin.GetStaticPad(fmt.Sprintf("audio_%d", i))
		parse := pipeline.GetByName(fmt.Sprintf("audioparse%d", i))
		if src == nil || parse == nil {
			return nil, fmt.Errorf("missing audio branch %d", i)
		}
		if result := src.Link(parse.GetStaticPad("sink")); result != gst.PadLinkOK {
			return nil, fmt.Errorf("link audio branch %d: %v", i, result)
		}
	}

	videoSink := pipeline.GetByName("videoappsink")
	if videoSink == nil {
		return nil, fmt.Errorf("failed to get video appsink element")
	}

	videoOutput := []rawSample{}
	audioOutput := make([][]rawSample, len(audio))
	var videoBatch sampleSpan
	audioBatches := make([]sampleSpan, len(audio))
	// eosCh := make(chan struct{})

	// Slice-less video data (parameter sets / SEI metadata with no picture)
	// held back for the next real frame. Streams with embedded closed captions
	// carry a trailing caption SEI after some frames' slices; when h264parse
	// re-parses the byte stream it splits that SEI into its own timestamp-less
	// AU. Sent to WebRTC as a standalone "frame" it breaks strict decoders
	// (iOS VideoToolbox errors on a picture-less access unit, and with PLI
	// unanswered the picture stays broken until the next keyframe). Prepending
	// it to the following frame is where a caption SEI normally lives, so
	// caption-aware receivers still get it. A remainder at EOS has no frame to
	// ride with and is dropped.
	var pendingVideo []byte

	videoSink.(app.AppSink).SetCallbacks(&app.AppSinkCallbacks{
		NewSample: func(sink app.AppSink) gst.FlowReturn {
			sample := sink.PullSample()
			if sample == nil {
				return gst.FlowEOS
			}

			buffer := sample.GetBuffer()
			if buffer == nil {
				return gst.FlowError
			}

			info, ok := buffer.Map(gst.MapRead)
			if !ok {
				log.Error(ctx, "failed to map video buffer")
				return gst.FlowError
			}
			defer info.Unmap()
			samples := info.Data()

			if !hasVideoSlice(samples) {
				pendingVideo = append(pendingVideo, samples...)
				return gst.FlowOK
			}
			if pendingVideo != nil {
				samples = append(pendingVideo, samples...)
				pendingVideo = nil
			} else {
				// the mapping is gone once this callback returns
				samples = bytes.Clone(samples)
			}

			raw := newRawSample(samples, buffer)
			videoOutput = append(videoOutput, raw)
			timestamp := sample.GetSegment().ToRunningTime(gst.FormatTime, uint64(buffer.PTS()))
			videoBatch.include(gst.ClockTime(timestamp), raw.bufDur)

			return gst.FlowOK
		},
		EOS: func(sink app.AppSink) {
			log.Debug(ctx, "videoappsink EOSFunc")
		},
	})

	segDur := time.Duration(0)
	main := mainAudioGroup(audio)

	for i, config := range audio {
		audioSink := pipeline.GetByName(fmt.Sprintf("audioappsink%d", i))
		if audioSink == nil {
			return nil, fmt.Errorf("missing audio sink %d", i)
		}
		audioSink.(app.AppSink).SetCallbacks(&app.AppSinkCallbacks{
			NewSample: func(sink app.AppSink) gst.FlowReturn {
				sample := sink.PullSample()
				if sample == nil {
					log.Warn(ctx, "audioappsink NewSampleFunc EOS")
					return gst.FlowEOS
				}

				buffer := sample.GetBuffer()
				if buffer == nil {
					return gst.FlowError
				}

				samples, err := copyBufferData(buffer)
				if err != nil {
					log.Error(ctx, "failed to read audio buffer", "error", err)
					return gst.FlowError
				}
				// log.Warn(ctx, "audioappsink NewSampleFunc", "sample", len(samples))

				raw := newRawSample(samples, buffer)
				audioOutput[i] = append(audioOutput[i], raw)
				timestamp := sample.GetSegment().ToRunningTime(gst.FormatTime, uint64(buffer.PTS()))
				audioBatches[i].include(gst.ClockTime(timestamp), raw.bufDur)

				dur, ok := clockTimeDuration(buffer.Duration())
				if ok {
					if config.AlternateGroup == main {
						segDur += dur
					}
				} else {
					log.Error(ctx, "no audio duration", "samples", len(samples))
					return gst.FlowError
				}

				return gst.FlowOK
			},
			EOS: func(sink app.AppSink) {
				log.Debug(ctx, "audioappsink EOSFunc")
			},
		})

	}

	busErr := make(chan error)
	go func() {
		err := gstpipeline.HandleBusMessages(ctx, pipeline)
		if err != nil {
			log.Log(ctx, "pipeline error", "error", err)
		}
		busErr <- err
	}()

	if ret := pipeline.SetState(gst.StatePlaying); ret == gst.StateChangeFailure {
		return nil, fmt.Errorf("failed to set pipeline to playing state")
	}

	defer func() {
		if ret := pipeline.SetState(gst.StateNull); ret == gst.StateChangeFailure {
			log.Error(ctx, "failed to set pipeline to null state")
		}
		if !pipeline.Remove(demuxBin) {
			log.Error(ctx, "failed to remove demux bin from bin")
		}
	}()

	err = <-busErr
	if err != nil {
		return nil, fmt.Errorf("packetize pipeline error filename=%s, error=%w", seg.Filepath, err)
	}

	// Opus packet rounding does not determine the video timeline. Its own
	// timestamps and final buffer duration also preserve sparse-frame gaps.
	var videoDuration time.Duration
	if len(videoOutput) > 0 {
		first, last := videoOutput[0], videoOutput[len(videoOutput)-1]
		if first.hasTS && last.hasTS {
			videoDuration = last.ts - first.ts + last.bufDur
		}
	}
	video := finalizeSampleDurations(videoOutput, videoDuration)
	// segDur is audio-derived; a video-only segment would report Duration 0,
	// throwing off the sender's latency bookkeeping (the segment occupies the
	// sender for its full video span). Fall back to the video timeline.
	duration := segDur
	if duration == 0 {
		for _, s := range video {
			duration += s.Duration
		}
	}
	batch := videoBatch
	for _, audioBatch := range audioBatches {
		if audioBatch.valid {
			batch.include(gst.ClockTime(audioBatch.start), audioBatch.end-audioBatch.start)
		}
	}
	packet := &bus.PacketizedSegment{Video: video, Duration: duration, BatchDuration: batch.end - batch.start}
	var mainStart time.Duration
	for i, config := range audio {
		if config.AlternateGroup == main {
			mainStart = audioBatches[i].start
			if audioStarts != nil {
				mainStart = audioStarts[i]
			}
			break
		}
	}
	for i, config := range audio {
		span := audioBatches[i]
		total := span.end - span.start
		if config.AlternateGroup == main {
			total = segDur
		}
		samples := finalizeSampleDurations(audioOutput[i], total)
		if config.AlternateGroup == main {
			packet.Audio = samples
		} else {
			start := span.start
			if audioStarts != nil {
				start = audioStarts[i]
			}
			packet.Stems = append(packet.Stems, bus.PacketizedStem{Group: config.AlternateGroup, Offset: start - mainStart, Audio: samples})
		}
	}
	sort.Slice(packet.Stems, func(i, j int) bool { return packet.Stems[i].Group < packet.Stems[j].Group })
	return packet, nil
}

// Each appsink records its own running-time span, including edit-list offsets;
// combining them after EOS avoids sharing state across native threads.
type sampleSpan struct {
	start time.Duration
	end   time.Duration
	valid bool
}

func (span *sampleSpan) include(timestamp gst.ClockTime, duration time.Duration) {
	pts, ok := clockTimeDuration(timestamp)
	if !ok || duration < 0 || pts+duration < pts {
		return
	}
	end := pts + duration
	if !span.valid {
		span.start, span.end, span.valid = pts, end, true
		return
	}
	span.start = min(span.start, pts)
	span.end = max(span.end, end)
}

// rawSample is a demuxed sample plus the source timing needed to compute its
// WebRTC duration: its decode timestamp (DTS when the container carries one —
// decode order is monotonic even with B-frames — else PTS) and the buffer's
// own duration as a fallback.
type rawSample struct {
	data   []byte
	ts     time.Duration
	hasTS  bool
	bufDur time.Duration
	hasDur bool
}

func newRawSample(data []byte, buffer *gst.Buffer) rawSample {
	rs := rawSample{data: data}
	if ts, ok := clockTimeDuration(buffer.DTS()); ok {
		rs.ts, rs.hasTS = ts, true
	} else if pts, ok := clockTimeDuration(buffer.PTS()); ok {
		rs.ts, rs.hasTS = pts, true
	}
	if dur, ok := clockTimeDuration(buffer.Duration()); ok {
		rs.bufDur, rs.hasDur = dur, true
	}
	return rs
}

// finalizeSampleDurations converts raw buffer timing into the per-sample
// durations the WebRTC sender stamps and paces by. Each sample lasts until
// the next sample's timestamp — the source timeline, so non-uniform spacing
// (an encoder shedding frames under bandwidth pressure) is preserved instead
// of being respaced evenly. The last sample has no successor: it gets its own
// buffer duration, stretched to fill out the segment (total) when the track
// would otherwise end early — a sparse track's final frame must hold until
// the segment ends or its timeline falls behind the other track's.
func finalizeSampleDurations(raw []rawSample, total time.Duration) []bus.PacketizedSample {
	out := make([]bus.PacketizedSample, len(raw))
	var span time.Duration
	for i, rs := range raw {
		dur := rs.bufDur
		if i+1 < len(raw) && rs.hasTS && raw[i+1].hasTS && raw[i+1].ts > rs.ts {
			dur = raw[i+1].ts - rs.ts
		}
		out[i] = bus.PacketizedSample{Data: rs.data, Duration: dur}
		span += dur
	}
	if len(out) > 0 && total > span {
		out[len(out)-1].Duration += total - span
	}
	return out
}

func ticksToDuration(ticks uint64, timescale uint32) time.Duration {
	if timescale == 0 {
		return 0
	}
	scale := uint64(timescale)
	return time.Duration(ticks/scale)*time.Second + time.Duration(ticks%scale)*time.Second/time.Duration(scale)
}

func signedTicksToDuration(ticks int64, timescale uint32) time.Duration {
	if timescale == 0 {
		return 0
	}
	if ticks < 0 {
		return -ticksToDuration(uint64(-ticks), timescale)
	}
	return ticksToDuration(uint64(ticks), timescale)
}

func extractAVCConfig(initMP4 []byte) (lengthSize int, sps [][]byte, pps [][]byte, err error) {
	lengthSize = 4
	if len(initMP4) == 0 {
		return lengthSize, nil, nil, nil
	}
	r := bytes.NewReader(initMP4)
	for _, entryType := range []mp4.BoxType{mp4.BoxTypeAvc1(), mp4.StrToBoxType("avc3")} {
		boxes, err := mp4.ExtractBoxWithPayload(r, nil, mp4.BoxPath{
			mp4.BoxTypeMoov(),
			mp4.BoxTypeTrak(),
			mp4.BoxTypeMdia(),
			mp4.BoxTypeMinf(),
			mp4.BoxTypeStbl(),
			mp4.BoxTypeStsd(),
			entryType,
			mp4.BoxTypeAvcC(),
		})
		if err != nil {
			return lengthSize, nil, nil, err
		}
		if len(boxes) == 0 {
			continue
		}
		avcc, ok := boxes[0].Payload.(*mp4.AVCDecoderConfiguration)
		if !ok {
			continue
		}
		lengthSize = int(avcc.LengthSizeMinusOne) + 1
		if lengthSize < 1 || lengthSize > 4 {
			lengthSize = 4
		}
		for _, s := range avcc.SequenceParameterSets {
			sps = append(sps, s.NALUnit)
		}
		for _, p := range avcc.PictureParameterSets {
			pps = append(pps, p.NALUnit)
		}
		return lengthSize, sps, pps, nil
	}
	return lengthSize, nil, nil, nil
}

func readNALSize(b []byte, lengthSize int) (int, bool) {
	if len(b) < lengthSize {
		return 0, false
	}
	var n uint32
	for i := range lengthSize {
		n = (n << 8) | uint32(b[i])
	}
	return int(n), true
}

func avcToAnnexB(sample []byte, lengthSize int, sps, pps [][]byte) []byte {
	hasIDR, hasSPS, hasPPS := false, false, false
	nalCount := 0
	for off := 0; off < len(sample); {
		size, ok := readNALSize(sample[off:], lengthSize)
		if !ok || size <= 0 || off+lengthSize+size > len(sample) {
			break
		}
		nalType := sample[off+lengthSize] & 0x1f
		switch nalType {
		case 7:
			hasSPS = true
		case 8:
			hasPPS = true
		case 5:
			hasIDR = true
		}
		nalCount++
		off += lengthSize + size
	}
	extra := 0
	prependParams := hasIDR && (!hasSPS || !hasPPS)
	if prependParams {
		for _, s := range sps {
			extra += 4 + len(s)
		}
		for _, p := range pps {
			extra += 4 + len(p)
		}
	}
	out := make([]byte, 0, len(sample)+nalCount*4+extra)
	insertedParams := !prependParams
	for off := 0; off < len(sample); {
		size, ok := readNALSize(sample[off:], lengthSize)
		if !ok || size <= 0 || off+lengthSize+size > len(sample) {
			break
		}
		nal := sample[off+lengthSize : off+lengthSize+size]
		nalType := nal[0] & 0x1f
		// Match h264parse: keep any leading AUD (type 9) before prepended SPS/PPS.
		if !insertedParams && nalType != 9 {
			for _, s := range sps {
				out = append(out, 0, 0, 0, 1)
				out = append(out, s...)
			}
			for _, p := range pps {
				out = append(out, 0, 0, 0, 1)
				out = append(out, p...)
			}
			insertedParams = true
		}
		out = append(out, 0, 0, 0, 1)
		out = append(out, nal...)
		off += lengthSize + size
	}
	return out
}

func packetizeMuxlEvents(events []*muxl.MuxlEvent, videoID uint32) (*bus.PacketizedSegment, error) {
	var initEv *muxl.MuxlEvent
	var cat *muxl.MuxlCatalog
	for _, ev := range events {
		if ev.Type == "init" {
			initEv = ev
			if ev.Catalog != nil {
				cat = ev.Catalog
			}
		}
	}
	if cat == nil {
		return nil, fmt.Errorf("canonical segment has no catalog")
	}
	videoCfg, ok := primaryVideoTrack(cat, videoID, "avc1")
	if !ok {
		return nil, fmt.Errorf("canonical segment has no H264 video track")
	}
	allAudio := audioTracks(cat)
	main := mainAudioGroup(allAudio)
	var selectedAudio []muxl.MuxlAudioConfig
	hasMainOpus := false
	for _, a := range mainAudioTracks(allAudio) {
		if isOpusCodec(a.Codec) {
			selectedAudio = append(selectedAudio, a)
			hasMainOpus = true
			break
		}
	}
	if !hasMainOpus {
		return nil, fmt.Errorf("canonical segment has no Opus audio track")
	}
	selectedAudio = append(selectedAudio, stemOpusTracks(allAudio)...)

	videoKey := strconv.FormatUint(uint64(videoCfg.TrackID()), 10)
	var videoInit []byte
	if initEv != nil {
		videoInit = initEv.TrackInits[videoKey]
	}
	lengthSize, sps, pps, err := extractAVCConfig(videoInit)
	if err != nil {
		return nil, fmt.Errorf("extract avcC: %w", err)
	}

	var videoOutput []rawSample
	var pendingVideo []byte
	var videoBatch sampleSpan
	videoScale := videoCfg.Timescale()

	audioOutput := make([][]rawSample, len(selectedAudio))
	audioBatches := make([]sampleSpan, len(selectedAudio))
	audioStarts := make([]time.Duration, len(selectedAudio))
	audioHasStart := make([]bool, len(selectedAudio))
	segDur := time.Duration(0)

	for _, ev := range events {
		if ev.Type != "segment" && ev.Type != "signed-segment" {
			continue
		}
		if trackBytes := ev.Tracks[videoKey]; len(trackBytes) > 0 {
			samples := ev.Samples[videoKey]
			dtsTicks := ev.FirstDecodeTimes[videoKey]
			for i, size32 := range samples.Sizes {
				if i >= len(samples.Offsets) {
					return nil, fmt.Errorf("video track %s missing offset for sample %d", videoKey, i)
				}
				off := samples.Offsets[i]
				size := uint64(size32)
				if off > uint64(len(trackBytes)) || size > uint64(len(trackBytes))-off {
					return nil, fmt.Errorf("video track %s sample %d out of bounds", videoKey, i)
				}
				var durTicks uint32
				if i < len(samples.Durations) {
					durTicks = samples.Durations[i]
				}
				var cts int32
				if i < len(samples.CtsOffsets) {
					cts = samples.CtsOffsets[i]
				}
				dts := ticksToDuration(dtsTicks, videoScale)
				dur := ticksToDuration(uint64(durTicks), videoScale)
				pts := dts + signedTicksToDuration(int64(cts), videoScale)
				dtsTicks += uint64(durTicks)

				annexB := avcToAnnexB(trackBytes[off:off+size], lengthSize, sps, pps)
				if !hasVideoSlice(annexB) {
					pendingVideo = append(pendingVideo, annexB...)
					continue
				}
				if pendingVideo != nil {
					annexB = append(pendingVideo, annexB...)
					pendingVideo = nil
				}
				videoOutput = append(videoOutput, rawSample{
					data:   annexB,
					ts:     dts,
					hasTS:  true,
					bufDur: dur,
					hasDur: dur > 0,
				})
				videoBatch.include(gst.ClockTime(pts), dur)
			}
		}

		for k, aCfg := range selectedAudio {
			aKey := strconv.FormatUint(uint64(aCfg.TrackID()), 10)
			trackBytes := ev.Tracks[aKey]
			if len(trackBytes) == 0 {
				continue
			}
			aScale := aCfg.Timescale()
			samples := ev.Samples[aKey]
			dtsTicks := ev.FirstDecodeTimes[aKey]
			for i, size32 := range samples.Sizes {
				if i >= len(samples.Offsets) {
					return nil, fmt.Errorf("audio track %s missing offset for sample %d", aKey, i)
				}
				off := samples.Offsets[i]
				size := uint64(size32)
				if off > uint64(len(trackBytes)) || size > uint64(len(trackBytes))-off {
					return nil, fmt.Errorf("audio track %s sample %d out of bounds", aKey, i)
				}
				var durTicks uint32
				if i < len(samples.Durations) {
					durTicks = samples.Durations[i]
				}
				var cts int32
				if i < len(samples.CtsOffsets) {
					cts = samples.CtsOffsets[i]
				}
				dts := ticksToDuration(dtsTicks, aScale)
				dur := ticksToDuration(uint64(durTicks), aScale)
				pts := dts + signedTicksToDuration(int64(cts), aScale)
				if !audioHasStart[k] {
					audioStarts[k] = pts
					audioHasStart[k] = true
				}
				dtsTicks += uint64(durTicks)

				sampleData := bytes.Clone(trackBytes[off : off+size])
				audioOutput[k] = append(audioOutput[k], rawSample{
					data:   sampleData,
					ts:     dts,
					hasTS:  true,
					bufDur: dur,
					hasDur: dur > 0,
				})
				audioBatches[k].include(gst.ClockTime(pts), dur)
				if aCfg.AlternateGroup == main {
					segDur += dur
				}
			}
		}
	}

	var videoDuration time.Duration
	if len(videoOutput) > 0 {
		first, last := videoOutput[0], videoOutput[len(videoOutput)-1]
		if first.hasTS && last.hasTS {
			videoDuration = last.ts - first.ts + last.bufDur
		}
	}
	video := finalizeSampleDurations(videoOutput, videoDuration)
	duration := segDur
	if duration == 0 {
		for _, s := range video {
			duration += s.Duration
		}
	}
	batch := videoBatch
	for _, ab := range audioBatches {
		if ab.valid {
			batch.include(gst.ClockTime(ab.start), ab.end-ab.start)
		}
	}
	packet := &bus.PacketizedSegment{Video: video, Duration: duration, BatchDuration: batch.end - batch.start}
	var mainStart time.Duration
	for k, aCfg := range selectedAudio {
		if aCfg.AlternateGroup == main {
			mainStart = audioStarts[k]
			break
		}
	}
	for k, aCfg := range selectedAudio {
		span := audioBatches[k]
		total := span.end - span.start
		if aCfg.AlternateGroup == main {
			total = segDur
		}
		samples := finalizeSampleDurations(audioOutput[k], total)
		if aCfg.AlternateGroup == main {
			packet.Audio = samples
		} else {
			packet.Stems = append(packet.Stems, bus.PacketizedStem{
				Group:  aCfg.AlternateGroup,
				Offset: audioStarts[k] - mainStart,
				Audio:  samples,
			})
		}
	}
	sort.Slice(packet.Stems, func(i, j int) bool { return packet.Stems[i].Group < packet.Stems[j].Group })
	return packet, nil
}
