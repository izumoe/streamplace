package media

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/abema/go-mp4"
	"github.com/bluesky-social/indigo/atproto/atcrypto"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
	"golang.org/x/sync/errgroup"
	"stream.place/streamplace/pkg/aqtime"
	"stream.place/streamplace/pkg/atproto"
	"stream.place/streamplace/pkg/bus"
	c2patypes "stream.place/streamplace/pkg/c2patypes"
	"stream.place/streamplace/pkg/constants"
	"stream.place/streamplace/pkg/crypto/signers"
	"stream.place/streamplace/pkg/localdb"
	"stream.place/streamplace/pkg/log"
	"stream.place/streamplace/pkg/muxl"
	"stream.place/streamplace/pkg/spmetrics"
)

// segmentValidation mirrors one entry of muxl-sign `verify`'s output: the
// manifest + cert + validation results for a single canonical segment (one
// track). Provenance is validated in-wasm now, so this replaces the old
// iroh-streamplace get_manifest_and_cert ManifestAndCert blob.
type segmentValidation struct {
	TrackID           uint32                      `json:"track_id"`
	Manifest          c2patypes.Manifest          `json:"manifest"`
	Cert              string                      `json:"cert"`
	ValidationResults c2patypes.ValidationResults `json:"validation_results"`
	ValidationState   string                      `json:"validation_state"`
}

func (mm *MediaManager) ValidateMP4(ctx context.Context, input io.Reader, local bool) error {
	return mm.validateMP4(ctx, input, local, "", nil)
}

// ValidateReplicatedMP4 validates a segment a peer sent as streamer's,
// refusing one signed by anyone else before it is deduplicated or has any
// effect: whatever a peer names, only the signature says whose it is.
func (mm *MediaManager) ValidateReplicatedMP4(ctx context.Context, input io.Reader, streamer string) error {
	if streamer == "" {
		return fmt.Errorf("replicated segment has no named streamer")
	}
	return mm.validateMP4(ctx, input, false, streamer, nil)
}

func (mm *MediaManager) validateMP4(ctx context.Context, input io.Reader, local bool, streamer string, audioSigner *muxl.SignerInput) error {
	tracer := otel.Tracer("signer")
	ctx, span := tracer.Start(ctx, "ValidateMP4")
	defer span.End()

	_, readSpan := tracer.Start(ctx, "ValidateMP4.ReadInput")
	buf, err := io.ReadAll(input)
	readSpan.SetAttributes(attribute.Int("bytes", len(buf)))
	readSpan.End()
	if err != nil {
		return fmt.Errorf("failed to read input: %w", err)
	}

	validateStart := time.Now()
	vs, playable, err := mm.validateSource(ctx, buf, local, streamer)
	if err != nil {
		return err
	}
	if vs == nil {
		return nil // already have this segment
	}
	timing := resolveSegmentTiming(segmentTimingFromContext(ctx), vs.meta.StartTime.Time(), vs.mediaData.BatchDuration)
	vs.ingestStart = timing.ingestStart
	vs.signedAt = timing.signedAt
	vs.validateDone = time.Now()
	vs.validateDuration = vs.validateDone.Sub(validateStart)

	// Complete the segment to carry both AAC and Opus. A single-codec segment is
	// fed to the stream's continuous transcoder, which distributes the completed
	// dual-codec segment asynchronously at its input boundary. Everything else
	// — already dual-codec, no audio, audio-only, an exotic codec, or no node
	// signer — is distributed as-is, immediately.
	if target, need := audioCompletionTargetFromMedia(vs.mediaData); need {
		if audioSigner != nil && target == "opus" {
			return mm.feedStreamTranscoder(ctx, vs, buf, target, *audioSigner)
		}
		if cert, keyPEM, serr := mm.transcodeSigner(); serr == nil {
			return mm.feedStreamTranscoder(ctx, vs, buf, target, muxl.SignerInput{CertPEM: cert, KeyPEM: keyPEM})
		} else {
			log.Warn(ctx, "node transcode signer unavailable, distributing single-codec", "error", serr)
		}
	}
	return mm.distributeSegment(ctx, vs, buf, playable)
}

// validatedSegment carries the per-segment context derived from validating the
// SOURCE segment. It is threaded through to distributeSegment, which may run
// later (and over the COMPLETED dual-codec bytes) when codec completion is
// async — the metadata still comes from the source.
type validatedSegment struct {
	meta                *SegmentMetadata
	manifest            *c2patypes.Manifest
	mediaData           *localdb.SegmentMediaData
	label               string
	repoDID             string
	signingKeyDID       string
	local               bool
	playbackPublished   bool
	publisherGeneration uint64
	muxlEvents          []*muxl.MuxlEvent
	ingestStart         time.Time
	signedAt            time.Time
	validateDone        time.Time
	validateDuration    time.Duration
}

// Source and completed frames each pass the normal validation gates. They do
// not depend on a matching frame having survived a worker reconnect.
func (mm *MediaManager) consumeSourcePhase(ctx context.Context, segment []byte, streamer string, source bool) (*bus.Seg, error) {
	if streamer == "" {
		return nil, fmt.Errorf("worker source phase has no named streamer")
	}
	earlyPlayback := mm.cli.MaximumLiveBitrate == 0
	if source && !earlyPlayback {
		return nil, nil // the director must admit the completed segment's bitrate first
	}
	vs, playable, err := mm.validateSource(ctx, segment, true, streamer)
	if err != nil || vs == nil {
		return nil, err
	}
	if !source {
		// The source phase owns playback, including dropping a rejected GoP.
		// Completion still reaches every canonical consumer exactly as usual.
		vs.playbackPublished = earlyPlayback
		return nil, mm.distributeSegment(ctx, vs, segment, playable)
	}
	timing := resolveSegmentTiming(segmentTimingFromContext(ctx), vs.meta.StartTime.Time(), vs.mediaData.BatchDuration)
	seg := &bus.Seg{
		Filepath:      vs.label,
		Data:          playable,
		Muxl:          segment,
		MuxlEvents:    vs.muxlEvents,
		BatchDuration: vs.mediaData.BatchDuration,
		IngestStart:   timing.ingestStart,
		SignedAt:      timing.signedAt,
		Published:     vs.meta.Published,
	}
	packetizeStart := time.Now()
	packet, err := Packetize(ctx, mm.cli, seg, 0)
	packetizeDur := time.Since(packetizeStart)
	if err != nil {
		log.Debug(ctx, "source has no compatible WebRTC packets", "error", err)
	} else {
		seg.PacketizedData = packet
	}
	if err := mm.CheckPublisherGeneration(vs.repoDID, vs.publisherGeneration); err != nil {
		return nil, err
	}
	mm.bus.PublishSegment(ctx, vs.repoDID, PlaybackSourceRendition, seg)
	if seg.PacketizedData != nil {
		mm.bus.PublishSegment(ctx, vs.repoDID, WebRTCSourceRendition, seg)
	}
	now := time.Now()
	var e2eMS, gopMS, postSignMS int64
	if !timing.ingestStart.IsZero() {
		e2e := now.Sub(timing.ingestStart)
		e2eMS = e2e.Milliseconds()
		spmetrics.SegmentE2EAvailableDuration.WithLabelValues(vs.repoDID, "early").Observe(float64(e2eMS))
	}
	if !timing.signedAt.IsZero() {
		postSign := now.Sub(timing.signedAt)
		postSignMS = postSign.Milliseconds()
		spmetrics.SegmentPostSignDuration.WithLabelValues(vs.repoDID, "early").Observe(float64(postSignMS))
		if !timing.ingestStart.IsZero() {
			gopMS = timing.signedAt.Sub(timing.ingestStart).Milliseconds()
		}
	}
	log.Log(ctx, "segment available for playback",
		"user", vs.repoDID,
		"segmentID", vs.label,
		"path", "early",
		"e2e_ms", e2eMS,
		"gop_ms", gopMS,
		"post_sign_ms", postSignMS,
		"packetize_ms", packetizeDur.Milliseconds(),
	)
	return seg, nil
}

// validateSource verifies + media-parses a bare canonical .m4s, resolves the
// streamer identity, and runs the dedup / distribution-policy / content /
// allow-list checks. It returns the per-segment context and source
// presentation, or (nil, nil, nil) when already known. The flat MP4 is separate
// so asynchronous codec completion retains only source metadata. A non-empty
// streamer must be the segment's signed creator.
func (mm *MediaManager) validateSource(ctx context.Context, buf []byte, local bool, streamer string) (*validatedSegment, []byte, error) {
	tracer := otel.Tracer("signer")

	valid, err := ValidateMP4Media(ctx, buf)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to validate MP4 media: %w", err)
	}
	meta := valid.Meta
	pub := valid.Pub
	if streamer != "" && meta.Creator != streamer {
		return nil, nil, fmt.Errorf("segment signed by %s, not %s", meta.Creator, streamer)
	}
	if strings.HasPrefix(meta.Creator, constants.DID_KEY_PREFIX) && meta.Creator != pub.DIDKey() {
		return nil, nil, fmt.Errorf("creator %s does not match signing certificate %s", meta.Creator, pub.DIDKey())
	}

	if !local {
		if err := mm.trustSegmentTracks(ctx, valid, meta.Creator); err != nil {
			return nil, nil, err
		}
	}

	if valid.Manifest.Label == nil {
		return nil, nil, fmt.Errorf("segment manifest has no label")
	}
	label := *valid.Manifest.Label
	if mm.model != nil {
		_, dbSpan := tracer.Start(ctx, "ValidateMP4.LocalDB.GetSegment")
		oldSeg, err := mm.localDB.GetSegment(label)
		dbSpan.End()
		if err != nil {
			return nil, nil, fmt.Errorf("failed to get old segment: %w", err)
		}
		if oldSeg != nil {
			log.Warn(ctx, "segment already exists, skipping", "segmentID", label)
			return nil, nil, nil
		}
	}

	var allowedBroadcasters []string
	if meta.MetadataConfiguration != nil && meta.MetadataConfiguration.DistributionPolicy != nil {
		allowedBroadcasters = meta.MetadataConfiguration.DistributionPolicy.AllowedBroadcasters
	}
	allowed := constants.DefaultAllowEveryoneToDistribute
	if allowedBroadcasters != nil {
		allowed = slices.Contains(allowedBroadcasters, constants.AllBroadcasters) || slices.Contains(allowedBroadcasters, fmt.Sprintf("did:web:%s", mm.cli.BroadcasterHost))
	}
	if !allowed {
		return nil, nil, fmt.Errorf("broadcaster %s is not allowed to distribute content. Allowed broadcasters: %v", fmt.Sprintf("did:web:%s", mm.cli.BroadcasterHost), allowedBroadcasters)
	}

	var repoDID, signingKeyDID string
	// special case for test signers that are only signed with a key
	if strings.HasPrefix(meta.Creator, constants.DID_KEY_PREFIX) {
		signingKeyDID = meta.Creator
		repoDID = meta.Creator
	} else {
		atCtx, atSpan := tracer.Start(ctx, "ValidateMP4.SyncBlueskyRepoCached")
		repo, err := mm.atsync.SyncBlueskyRepoCached(atCtx, meta.Creator)
		atSpan.End()
		if err != nil {
			return nil, nil, err
		}
		modelCtx, modelSpan := tracer.Start(ctx, "ValidateMP4.GetSigningKey")
		signingKey, err := mm.model.GetSigningKey(modelCtx, pub.DIDKey(), repo.DID)
		modelSpan.End()
		if err != nil {
			return nil, nil, err
		}
		if signingKey == nil {
			return nil, nil, fmt.Errorf("no signing key found for %s", pub.DIDKey())
		}
		repoDID = repo.DID
		signingKeyDID = signingKey.DID
	}

	var generation uint64
	if local {
		var err error
		generation, err = mm.checkPublisherContext(ctx, repoDID)
		if err != nil {
			return nil, nil, fmt.Errorf("got valid segment, but user %s is not allowed: %w", repoDID, err)
		}
	} else {
		if !mm.ShouldSyndicate(repoDID) {
			return nil, nil, fmt.Errorf("node does not syndicate %s", repoDID)
		}
	}

	// Defense in depth: a banned streamer's ingest worker is torn down
	// (watchKeyRevocation), but if that ever misses — a raced ban, a failed kill,
	// a worker that somehow lived — this is the chokepoint every ingest path
	// converges on, so refusing here keeps banned content from being distributed
	// regardless.
	_, labelSpan := tracer.Start(ctx, "ValidateMP4.streamerIsBanned")
	banned, err := mm.streamerIsBanned(repoDID)
	labelSpan.End()
	if err != nil {
		return nil, nil, fmt.Errorf("check labels for %s: %w", repoDID, err)
	}
	if banned {
		return nil, nil, fmt.Errorf("got valid segment, but user %s is banned", repoDID)
	}

	// Apply content filtering after metadata is parsed
	if mm.cli.ContentFilters != nil {
		if err := mm.applyContentFilters(ctx, meta); err != nil {
			return nil, nil, err
		}
	}

	return &validatedSegment{
		meta:                meta,
		manifest:            valid.Manifest,
		mediaData:           valid.MediaData,
		label:               label,
		repoDID:             repoDID,
		signingKeyDID:       signingKeyDID,
		local:               local,
		publisherGeneration: generation,
		muxlEvents:          valid.MuxlEvents,
	}, valid.Playable, nil
}

// streamerIsBanned reports whether repoDID currently carries an active ban
// label. It's the defense-in-depth gate validateSource applies so a banned
// streamer's segments are refused even if their ingest worker wasn't torn down.
// Returns false when there's no model (the minimal worker/test managers);
// enforcement runs in main, which has the model + label feed.
func (mm *MediaManager) streamerIsBanned(repoDID string) (bool, error) {
	if mm.model == nil {
		return false, nil
	}
	labels, err := mm.model.GetActiveLabels(repoDID)
	if err != nil {
		return false, err
	}
	return atproto.IsBanned(labels...), nil
}

// distributeSegment archives the segment, folds it into the streamer's live-HLS
// window, and notifies subscribers. seg is the bytes to store/distribute — the
// completed dual-codec segment when completion ran, else the validated source
// segment; vs carries the metadata derived from the source. May be invoked
// synchronously from ValidateMP4 or asynchronously from the stream transcoder,
// so it takes its own (non-request) context in the latter case. playable is the
// source presentation, or nil when codec completion changed the segment.
func (mm *MediaManager) distributeSegment(ctx context.Context, vs *validatedSegment, seg, playable []byte) error {
	meta := vs.meta
	if vs.local {
		var err error
		ctx, err = mm.PublisherContext(ctx, vs.repoDID, vs.publisherGeneration)
		if err != nil {
			return err
		}
	} else if !mm.ShouldSyndicate(vs.repoDID) {
		return fmt.Errorf("node does not syndicate %s", vs.repoDID)
	}

	// Segments are no longer written to disk, but a Segment DB row is still kept
	// (dedup, /segment metadata, live playlists). delete_after governs when that
	// row is reaped by the cleaner — and reaps any legacy .m4s left on disk by an
	// older build. Every row gets an expiry capped at SegmentArchiveRetention
	// (default 1h); a -1 ("indefinite archival") distribution policy no longer
	// pins it forever, and an explicit *shorter* policy expiry still wins.
	// SegmentArchiveRetention <= 0 is the operator opt-out (keep rows until
	// manually cleaned).
	var deleteAfter *time.Time
	if mm.cli.SegmentArchiveRetention > 0 {
		expiry := time.Now().Add(mm.cli.SegmentArchiveRetention).UTC()
		if meta.DistributionPolicy != nil && meta.DistributionPolicy.DeleteAfterSeconds != nil {
			if secs := *meta.DistributionPolicy.DeleteAfterSeconds; secs >= 0 {
				if policyExpiry := meta.StartTime.Time().Add(time.Duration(secs) * time.Second); policyExpiry.Before(expiry) {
					expiry = policyExpiry
				}
			}
		}
		deleteAfter = &expiry
	}
	dbSeg := &localdb.Segment{
		ID:                 vs.label,
		SigningKeyDID:      vs.signingKeyDID,
		RepoDID:            vs.repoDID,
		StartTime:          meta.StartTime.Time(),
		Title:              meta.Title,
		Size:               len(seg),
		MediaData:          vs.mediaData,
		ContentWarnings:    localdb.ContentWarningsSlice(meta.ContentWarnings),
		ContentRights:      meta.ContentRights,
		DistributionPolicy: meta.DistributionPolicy,
		DeleteAfter:        deleteAfter,
		Published:          meta.Published,
	}
	// The archived bytes are the bare canonical .m4s. The local distribution
	// pipelines (HLS transmux, WebRTC, transcode, thumbnail) still consume a
	// presentation MP4, so synthesize a flat MP4 over the canonical segments for
	// the notification's Data field; the segment bytes (and their signatures)
	// pass through verbatim in the mdat envelope. Replication forwarders instead
	// ship the bare canonical Muxl bytes (see the iroh and websocket senders),
	// which a receiving node re-validates unchanged.
	feedCtx := context.WithoutCancel(ctx)
	var events []*muxl.MuxlEvent
	var feedErr error
	if playable != nil && len(vs.muxlEvents) > 0 {
		events = vs.muxlEvents
	} else {
		events, feedErr = unwrapMuxlEvents(feedCtx, seg)
	}
	var audioTranscodeDur time.Duration
	if playable == nil {
		if !vs.validateDone.IsZero() {
			audioTranscodeDur = time.Since(vs.validateDone)
		}
		playable = seg
	}
	if feedErr != nil {
		events = nil
		log.Error(ctx, "live-hls: window feed failed", "streamer", vs.repoDID, "error", feedErr)
	} else if !vs.local {
		// Renditions arrive independently of replicated sources. Their audio must
		// be available before any source subscriber starts distribution.
		mm.rememberSourceAudio(vs.repoDID, vs.label, events)
	}
	if vs.local {
		if err := mm.CheckPublisherGeneration(vs.repoDID, vs.publisherGeneration); err != nil {
			return err
		}
	}
	hlsReady := make(chan struct{})
	mm.segBuffersMut.Lock()
	previousHLS := mm.bufferSegmentLocked(vs.repoDID, meta.StartTime.Time(), meta.Published, vs.local, seg, vs.publisherGeneration, vs.label, hlsReady)

	mm.notifySubscribers(ctx, &NewSegmentNotification{
		Segment:                dbSeg,
		Data:                   playable,
		Muxl:                   seg,
		MuxlEvents:             events,
		Metadata:               meta,
		IngestStart:            vs.ingestStart,
		SignedAt:               vs.signedAt,
		ValidateDuration:       vs.validateDuration,
		AudioTranscodeDuration: audioTranscodeDur,
		Local:                  vs.local,
		PublisherGeneration:    vs.publisherGeneration,
		PlaybackPublished:      vs.playbackPublished,
	})
	mm.segBuffersMut.Unlock()
	go func() {
		defer close(hlsReady)
		if previousHLS != nil {
			<-previousHLS
		}
		if feedErr == nil {
			mm.feedLiveWindowEvents(feedCtx, vs.repoDID, events, meta.StartTime.Time(), meta.Published)
		}
	}()

	aqt := aqtime.FromTime(meta.StartTime.Time())
	now := time.Now()
	var gopMS, postSignMS, e2eIngestMS int64
	if !vs.signedAt.IsZero() {
		postSignMS = now.Sub(vs.signedAt).Milliseconds()
		if !vs.ingestStart.IsZero() {
			gopMS = vs.signedAt.Sub(vs.ingestStart).Milliseconds()
		}
	}
	if !vs.ingestStart.IsZero() {
		e2eIngestMS = now.Sub(vs.ingestStart).Milliseconds()
	}
	log.Log(ctx, "successfully ingested segment",
		"user", vs.repoDID,
		"signingKey", vs.signingKeyDID,
		"timestamp", aqt.FileSafeString(),
		"segmentID", vs.label,
		"gop_ms", gopMS,
		"validate_ms", vs.validateDuration.Milliseconds(),
		"audio_transcode_ms", audioTranscodeDur.Milliseconds(),
		"post_sign_ms", postSignMS,
		"e2e_ingest_ms", e2eIngestMS,
	)
	return nil
}

// applyContentFilters applies content filtering based on configured rules
func (mm *MediaManager) applyContentFilters(ctx context.Context, meta *SegmentMetadata) error {
	// Check content warnings (if enabled)
	if mm.cli.ContentFilters.ContentWarnings.Enabled {
		for _, warning := range meta.ContentWarnings {
			if mm.isWarningBlocked(warning) {
				reason := fmt.Sprintf("content warning blocked: %s", warning)
				log.Log(ctx, "content filtered",
					"reason", reason,
					"filter_type", "content_warning",
					"creator", meta.Creator,
					"warning", warning)
				return fmt.Errorf("content filtered: %s", reason)
			}
		}
	}

	// Check distribution policy (if enabled)
	if mm.cli.ContentFilters.DistributionPolicy.Enabled && meta.DistributionPolicy != nil {
		if meta.DistributionPolicy.DeleteAfterSeconds != nil && *meta.DistributionPolicy.DeleteAfterSeconds != constants.IndefiniteArchival {
			expiresAt := meta.StartTime.Time().Add(time.Duration(*meta.DistributionPolicy.DeleteAfterSeconds) * time.Second)
			if time.Now().After(expiresAt) {
				reason := fmt.Sprintf("distribution policy expired: segment expires at %s", expiresAt)
				log.Log(ctx, "content filtered",
					"reason", reason,
					"filter_type", "distribution_policy",
					"creator", meta.Creator,
					"start_time", meta.StartTime,
					"expires_at", expiresAt)
				return fmt.Errorf("content filtered: %s", reason)
			}
		}
	}

	return nil
}

// isWarningBlocked checks if a content warning is in the blocked list
func (mm *MediaManager) isWarningBlocked(warning string) bool {
	for _, blocked := range mm.cli.ContentFilters.ContentWarnings.BlockedWarnings {
		if warning == blocked {
			return true
		}
	}
	return false
}

type ValidationResult struct {
	// Playable holds the canonical segment bytes for downstream consumers.
	Playable         []byte
	MuxlEvents       []*muxl.MuxlEvent
	Pub              *atcrypto.PublicKeyK256
	Meta             *SegmentMetadata
	MediaData        *localdb.SegmentMediaData
	Manifest         *c2patypes.Manifest
	Cert             string
	trackSigningKeys map[uint32]string
	verifiedSegments []segmentValidation
}

func ValidateMP4Media(ctx context.Context, buf []byte) (*ValidationResult, error) {
	g, ctx := errgroup.WithContext(ctx)
	var mediaData *localdb.SegmentMediaData
	var events []*muxl.MuxlEvent
	var validationResult *ValidationResult
	g.Go(func() error {
		var err error
		events, err = unwrapMuxlEvents(ctx, buf)
		if err != nil {
			return fmt.Errorf("unwrap segment for media parse: %w", err)
		}
		mediaData, err = parseMuxlEventsMediaData(events)
		return err
	})
	g.Go(func() error {
		var err error
		validationResult, err = ValidateMP4MediaC2PA(ctx, buf)
		return err
	})
	err := g.Wait()
	if err != nil {
		return nil, err
	}
	validationResult.MediaData = mediaData
	validationResult.Playable = buf
	validationResult.MuxlEvents = events
	for _, video := range mediaData.Video {
		video.SigningKey = validationResult.trackSigningKeys[video.TrackID]
	}
	for _, audio := range mediaData.Audio {
		audio.SigningKey = validationResult.trackSigningKeys[audio.TrackID]
	}
	return validationResult, nil
}

// Wrap synthesizes these headers from the signed catalog. Reuse that result
// rather than opening another WASM module to rediscover the same metadata.
func readAudioTrackMetadata(playable []byte, data *localdb.SegmentMediaData) error {
	reader := bytes.NewReader(playable)
	tracks, err := mp4.ExtractBox(reader, nil, mp4.BoxPath{mp4.BoxTypeMoov(), mp4.BoxTypeTrak()})
	if err != nil {
		return err
	}
	for _, track := range tracks {
		headers, err := mp4.ExtractBoxWithPayload(reader, track, mp4.BoxPath{mp4.BoxTypeTkhd()})
		if err != nil {
			return err
		}
		if len(headers) != 1 {
			return fmt.Errorf("track must have one header")
		}
		header := headers[0].Payload.(*mp4.Tkhd)
		for _, audio := range data.Audio {
			if audio.TrackID != header.TrackID {
				continue
			}
			audio.AlternateGroup = uint32(uint16(header.AlternateGroup))
			names, err := mp4.ExtractBox(reader, track, mp4.BoxPath{mp4.BoxTypeUdta(), mp4.StrToBoxType("name")})
			if err != nil {
				return err
			}
			if len(names) > 1 {
				return fmt.Errorf("audio track has multiple labels")
			}
			if len(names) == 1 {
				name := names[0]
				audio.Label = string(playable[name.Offset+name.HeaderSize : name.Offset+name.Size])
			}
		}
	}
	return nil
}

func ValidateMP4MediaData(ctx context.Context, buf []byte) (*localdb.SegmentMediaData, error) {
	tracer := otel.Tracer("signer")
	// Drives a gst pipeline (qtdemux + h264parse + opusparse + appsinks) —
	// any tail here means a gst element is misbehaving, not the c2pa
	// signing stack.
	mdCtx, mdSpan := tracer.Start(ctx, "ValidateMP4Media.ParseSegmentMediaData")
	mediaData, err := ParseSegmentMediaData(mdCtx, buf)
	mdSpan.End()
	if err != nil {
		return nil, err
	}
	return mediaData, nil
}

// validate a signed mp4 file unto itself, ignoring whether this user is allowed and whatnot
func ValidateMP4MediaC2PA(ctx context.Context, buf []byte) (*ValidationResult, error) {
	tracer := otel.Tracer("signer")
	ctx, span := tracer.Start(ctx, "ValidateMP4Media", trace.WithAttributes(
		attribute.Int("bytes", len(buf)),
	))
	defer span.End()

	// Validate every canonical segment entirely inside the muxl wasm. `verify`
	// unwraps any wrapper — a bare .m4s stream, a MUXL fMP4, or the legacy
	// signed flat MP4 — into its per-track signed segments and runs c2pa-rs's
	// Reader over each as the standalone "m4s" asset it was signed as. This
	// replaces the iroh-streamplace get_manifest_and_cert binding: the c2pa
	// dependency no longer leaves the wasm sandbox.
	_, verifySpan := tracer.Start(ctx, "ValidateMP4Media.muxl.Verify")
	out, err := muxl.RunMuxlVerify(ctx, bytes.NewReader(buf))
	verifySpan.End()
	if err != nil {
		return nil, fmt.Errorf("muxl verify failed: %w", err)
	}

	segments, err := parseVerifiedSegments([]byte(out))
	if err != nil {
		return nil, err
	}
	return metadataFromVerifiedSegments(ctx, segments)
}

func metadataFromVerifiedSegments(ctx context.Context, segments []segmentValidation) (*ValidationResult, error) {
	tracer := otel.Tracer("signer")
	if len(segments) == 0 {
		return nil, fmt.Errorf("no verified segments")
	}

	// Track order can change during replication. The lowest track's first
	// asset keeps the deduplication identity stable; source tracks precede
	// node-signed addenda.
	primary := &segments[0]
	for i := range segments {
		if segments[i].TrackID < primary.TrackID {
			primary = &segments[i]
		}
	}

	_, certSpan := tracer.Start(ctx, "ValidateMP4Media.ParseES256KCert")
	pub, err := signers.ParseES256KCert([]byte(primary.Cert))
	certSpan.End()
	if err != nil {
		return nil, err
	}

	certKeys := map[string]string{primary.Cert: pub.DIDKey()}
	trackKeys := make(map[uint32]string)
	for _, segment := range segments {
		key, ok := certKeys[segment.Cert]
		if !ok {
			trackPub, err := signers.ParseES256KCert([]byte(segment.Cert))
			if err != nil {
				return nil, err
			}
			key = trackPub.DIDKey()
			certKeys[segment.Cert] = key
		}
		if previous, seen := trackKeys[segment.TrackID]; seen && previous != key {
			trackKeys[segment.TrackID] = ""
		} else if !seen {
			trackKeys[segment.TrackID] = key
		}
	}

	assCtx, assSpan := tracer.Start(ctx, "ValidateMP4Media.ParseSegmentAssertions")
	meta, err := ParseSegmentAssertions(assCtx, &primary.Manifest)
	assSpan.End()
	if err != nil {
		return nil, err
	}
	restricted, err := audioPublicationRestricted(segments)
	if err != nil {
		return nil, err
	}
	meta.Published = meta.Published && !restricted
	valid := &ValidationResult{
		Pub:              pub,
		Meta:             meta,
		Manifest:         &primary.Manifest,
		Cert:             primary.Cert,
		trackSigningKeys: trackKeys,
		verifiedSegments: segments,
	}
	// A batch spanning a source policy change stays private. Node-signed
	// addenda have independent metadata and cannot change source policy.
	for i := range segments {
		segment := &segments[i]
		if segment == primary || segment.Cert != primary.Cert {
			continue
		}
		other, err := ParseSegmentAssertions(ctx, &segment.Manifest)
		if err != nil {
			// Derivatives may omit source metadata, but must bind to an original in this batch.
			if len(segment.Manifest.Ingredients) > 0 && (errors.Is(err, ErrMissingMetadata) || errors.Is(err, ErrInvalidMetadata)) {
				if err := checkRenditionIngredient(*segment, valid); err != nil {
					return nil, err
				}
				continue
			}
			return nil, fmt.Errorf("track %d segment metadata: %w", segment.TrackID, err)
		}
		if meta.Published != other.Published || meta.Creator != other.Creator || !sameContentPolicy(meta, other) {
			meta.Published = false
		}
	}

	return valid, nil
}

func sameContentPolicy(left, right *SegmentMetadata) bool {
	return reflect.DeepEqual(left.ContentWarnings, right.ContentWarnings) &&
		reflect.DeepEqual(left.ContentRights, right.ContentRights) &&
		reflect.DeepEqual(left.DistributionPolicy, right.DistributionPolicy) &&
		reflect.DeepEqual(left.MetadataConfiguration, right.MetadataConfiguration)
}

func parseVerifiedSegments(out []byte) ([]segmentValidation, error) {
	var doc struct {
		Segments []segmentValidation `json:"segments"`
	}
	err := json.Unmarshal(out, &doc)
	if err != nil {
		return nil, fmt.Errorf("failed to unmarshal verify output: %w", err)
	}
	if len(doc.Segments) == 0 {
		return nil, fmt.Errorf("no signed canonical segments found in input")
	}

	// Every track's segment must validate — a tampered audio track fails the
	// whole GoP, not just the primary one.
	for _, seg := range doc.Segments {
		if am := seg.ValidationResults.ActiveManifest; am != nil && len(am.Failure) > 0 {
			bs, _ := json.Marshal(am.Failure)
			return nil, fmt.Errorf("track %d active manifest has failures: %s", seg.TrackID, string(bs))
		}
		if seg.ValidationState == "Invalid" {
			return nil, fmt.Errorf("track %d canonical segment failed c2pa validation", seg.TrackID)
		}
	}

	return doc.Segments, nil
}

// An audio derivative may lower publication across a codec-history boundary.
// It cannot raise the source's visibility or replace its validation gates.
func audioPublicationRestricted(segments []segmentValidation) (bool, error) {
	restricted := false
	for _, segment := range segments {
		for _, assertion := range segment.Manifest.Assertions {
			if assertion.Label != audioPublicationAssertion {
				continue
			}
			data, ok := assertion.Data.(map[string]any)
			if !ok {
				return false, fmt.Errorf("invalid audio publication assertion")
			}
			published, ok := data["published"].(bool)
			if !ok {
				return false, fmt.Errorf("audio publication assertion has no published boolean")
			}
			restricted = restricted || !published
		}
	}
	return restricted, nil
}

// ErrUntrustedTranscoder identifies valid media signed by an unauthorized transcoder.
var ErrUntrustedTranscoder = errors.New("untrusted transcoder")

// trustSegmentTracks refuses a segment carrying a track neither signed by the
// streamer nor a transcode from a trusted transcoder.
func (mm *MediaManager) trustSegmentTracks(ctx context.Context, valid *ValidationResult, streamer string) error {
	for _, key := range valid.trackSigningKeys {
		if key == valid.Pub.DIDKey() {
			continue
		}
		if err := mm.trustTranscoder(ctx, key, streamer); err != nil {
			return fmt.Errorf("segment track: %w", err)
		}
	}
	for _, asset := range valid.verifiedSegments {
		if valid.trackSigningKeys[asset.TrackID] == valid.Pub.DIDKey() {
			continue
		}
		for _, video := range valid.MediaData.Video {
			if video.TrackID == asset.TrackID {
				if err := checkRenditionIngredient(asset, valid); err != nil {
					return err
				}
				break
			}
		}
	}
	return nil
}

func checkRenditionIngredient(asset segmentValidation, source *ValidationResult) error {
	if len(asset.Manifest.Ingredients) == 0 {
		return fmt.Errorf("rendition track %d has no source ingredient", asset.TrackID)
	}
	for _, ingredient := range asset.Manifest.Ingredients {
		found := false
		if ingredient.ActiveManifest != nil {
			for _, original := range source.verifiedSegments {
				if len(original.Manifest.Ingredients) == 0 && source.trackSigningKeys[original.TrackID] == source.Pub.DIDKey() && original.Manifest.Label != nil && *original.Manifest.Label == *ingredient.ActiveManifest {
					found = true
					break
				}
			}
		}
		if !found {
			return fmt.Errorf("rendition track %d source ingredient does not belong to the admitted source", asset.TrackID)
		}
	}
	return nil
}

// trustTranscoder reports whether key may transcode streamer's stream: the
// streamer, this node's station, or one of --trusted-transcoders.
func (mm *MediaManager) trustTranscoder(ctx context.Context, key, streamer string) error {
	if key == streamer && strings.HasPrefix(streamer, constants.DID_KEY_PREFIX) {
		return nil
	}
	// This node's own station: the key it signs its own transcodes with.
	if cert, _, err := mm.transcodeSigner(); err == nil {
		pub, err := signers.ParseES256KCert(cert)
		if err != nil {
			return fmt.Errorf("own station key: %w", err)
		}
		if pub.DIDKey() == key {
			return nil
		}
	}
	// The streamer, one of whose signing keys signs its source segments.
	if mm.model != nil && !strings.HasPrefix(streamer, constants.DID_KEY_PREFIX) {
		if mm.atsync != nil {
			if _, err := mm.atsync.SyncBlueskyRepoCached(ctx, streamer); err != nil {
				return err
			}
		}
		signingKey, err := mm.model.GetSigningKey(ctx, key, streamer)
		if err != nil {
			return err
		}
		if signingKey != nil {
			return nil
		}
	}
	var unresolved []string
	for _, trusted := range mm.cli.TrustedTranscoders {
		if strings.HasPrefix(trusted, constants.DID_KEY_PREFIX) {
			if trusted == key {
				return nil
			}
			continue
		}
		if mm.atsync == nil {
			continue
		}
		ident, err := mm.atsync.IdentityDirectory().LookupDID(ctx, syntax.DID(trusted))
		if err == nil {
			var pub atcrypto.PublicKey
			if pub, err = ident.PublicKey(); err == nil && pub.DIDKey() == key {
				return nil
			}
		}
		if err != nil {
			unresolved = append(unresolved, fmt.Sprintf("%s (%s)", trusted, err))
		}
	}
	if len(unresolved) > 0 {
		return fmt.Errorf("%w: signed by %s, trusted neither by %s nor by this node, whose trusted transcoders %s could not be resolved", ErrUntrustedTranscoder, key, streamer, strings.Join(unresolved, ", "))
	}
	return fmt.Errorf("%w: signed by %s, a transcoder trusted neither by %s nor by this node", ErrUntrustedTranscoder, key, streamer)
}
