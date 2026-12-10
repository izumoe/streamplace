package vod

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"

	"stream.place/streamplace/pkg/aqhttp"
	"stream.place/streamplace/pkg/bdasl"
	"stream.place/streamplace/pkg/blob"
	"stream.place/streamplace/pkg/config"
	"stream.place/streamplace/pkg/log"
	"stream.place/streamplace/pkg/muxl"
)

// transferMimeType is the MIME we record on the media.origin for a
// transferred blob. Every VOD content + init blob is a fragmented MP4.
const transferMimeType = "video/mp4"

// TransferResult summarizes a completed VOD transfer for the caller (the
// internal admin endpoint).
type TransferResult struct {
	// ContentCID is the BDASL CID of the primary blob we now host.
	ContentCID string `json:"contentCid"`
	// Size is the primary blob's size in bytes.
	Size int64 `json:"size"`
	// DID is the account whose track the blob was fetched for (used for
	// the source's egress attribution + labeler check).
	DID string `json:"did"`
	// InitCIDs are the per-track init segment CIDs we regenerated and
	// wrote locally, deduplicated and sorted.
	InitCIDs []string `json:"initCids"`
	// TrackCount is the number of tracks in the regenerated metafile.
	TrackCount int `json:"trackCount"`
	// Downloaded is false when the content blob was already present
	// locally and the network fetch was skipped.
	Downloaded bool `json:"downloaded"`
}

// TransferVOD pulls a content-addressed VOD blob from a remote Streamplace
// node into this node's playback store, regenerates the playback sidecars
// (metafile + per-track init segments) locally from the blob, and publishes
// a place.stream.media.origin attestation that this node now hosts it.
//
// Only the primary content blob crosses the network. The metafile and the
// per-track init segments are deterministically derivable from it (via
// `muxl unwrap`), so we rebuild them locally rather than fetch them — the
// wire protocol is a single content-addressed GET against the source's
// existing place.stream.playback.getVideoBlob endpoint, and no
// non-content-addressed surface is required on the source.
//
// The fetched bytes are verified against contentCID before they're
// published; a source that serves the wrong bytes fails the transfer
// rather than poisoning the store. The published origin is byte-for-byte
// what the normal processing pipeline emits (rkey = CID), so it's
// idempotent across retries and indistinguishable from a locally-produced
// VOD once indexed.
//
// sourceBaseURL is the origin node's base URL (e.g. "https://source.example").
// contentCID is the primary blob's BDASL CID. did is an account that owns a
// track in the blob — the source's getVideoBlob requires it for egress
// attribution and labeler enforcement on content blobs.
func TransferVOD(ctx context.Context, cli *config.CLI, store blob.Store, httpClient *http.Client, sourceBaseURL, contentCID, did string) (*TransferResult, error) {
	ctx = log.WithLogValues(ctx, "func", "TransferVOD", "cid", contentCID, "did", did)
	ctx, span := vodTracer.Start(ctx, "vod.TransferVOD", trace.WithAttributes(
		attribute.String("cid", contentCID),
		attribute.String("did", did),
	))
	defer span.End()

	if _, err := bdasl.Parse(contentCID); err != nil {
		return nil, fmt.Errorf("invalid content CID %q: %w", contentCID, err)
	}
	if did == "" {
		return nil, fmt.Errorf("did is required")
	}
	base, err := url.Parse(sourceBaseURL)
	if err != nil || base.Scheme == "" || base.Host == "" {
		return nil, fmt.Errorf("invalid source base URL %q", sourceBaseURL)
	}
	if httpClient == nil {
		httpClient = defaultTransferHTTPClient()
	}

	key := BlobsPrefix + contentCID + ".mp4"

	// Skip the (potentially multi-gigabyte) download if we already hold
	// the blob. Sidecars are regenerated unconditionally below so a prior
	// transfer that died after the download still converges.
	downloaded := false
	size, err := existingBlobSize(ctx, store, key)
	switch {
	case errors.Is(err, blob.ErrNotFound):
		size, err = downloadContentBlob(ctx, httpClient, store, base, key, contentCID, did)
		if err != nil {
			span.RecordError(err)
			span.SetStatus(codes.Error, "download")
			return nil, err
		}
		downloaded = true
	case err != nil:
		return nil, fmt.Errorf("stat existing blob: %w", err)
	default:
		log.Log(ctx, "vod transfer: content blob already present, skipping download", "cid", contentCID, "size", size)
	}

	meta, initCIDs, err := ensureSidecars(ctx, store, contentCID, size)
	if err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "regenerate")
		return nil, fmt.Errorf("regenerate sidecars: %w", err)
	}

	if err := PublishOrigin(ctx, cli, contentCID, size, transferMimeType); err != nil {
		span.RecordError(err)
		span.SetStatus(codes.Error, "origin")
		return nil, fmt.Errorf("publish origin: %w", err)
	}

	span.SetAttributes(
		attribute.Int64("size", size),
		attribute.Int("track_count", len(meta.Tracks)),
		attribute.Bool("downloaded", downloaded),
	)
	span.SetStatus(codes.Ok, "")
	log.Log(ctx, "vod transfer complete",
		"cid", contentCID,
		"size", size,
		"tracks", len(meta.Tracks),
		"initCids", len(initCIDs),
		"downloaded", downloaded,
	)
	return &TransferResult{
		ContentCID: contentCID,
		Size:       size,
		DID:        did,
		InitCIDs:   initCIDs,
		TrackCount: len(meta.Tracks),
		Downloaded: downloaded,
	}, nil
}

func defaultTransferHTTPClient() *http.Client {
	tr := aqhttp.NewTrustedTransport()
	if base, ok := tr.Base.(*http.Transport); ok {
		base.ResponseHeaderTimeout = 30 * time.Second
	}
	return &http.Client{Transport: tr}
}

type metaStreamResult struct {
	cid       string
	size      int64
	foundMDAT bool
	phys      []byte
	err       error
}

type blobHeaderInfo struct {
	foundMDAT bool
}

// openFragmentTail skips top-level MP4 header boxes until the fragment stream:
// right after the flat outer mdat header, or at the first segment box for
// legacy [init][segments] blobs.
func openFragmentTail(r io.Reader) (io.Reader, blobHeaderInfo, error) {
	var offset int64
	var hdr [8]byte
	var hdr16 [16]byte
	for {
		if _, err := io.ReadFull(r, hdr[:]); err != nil {
			return nil, blobHeaderInfo{}, fmt.Errorf("read box header at %d: %w", offset, err)
		}
		size32 := uint64(binary.BigEndian.Uint32(hdr[0:4]))
		boxType := string(hdr[4:8])
		rawHdr := hdr[:]
		boxSize := size32
		if size32 == 1 {
			copy(hdr16[:8], hdr[:])
			if _, err := io.ReadFull(r, hdr16[8:16]); err != nil {
				return nil, blobHeaderInfo{}, fmt.Errorf("read extended box size for %q at %d: %w", boxType, offset, err)
			}
			boxSize = binary.BigEndian.Uint64(hdr16[8:16])
			if boxSize < 16 {
				return nil, blobHeaderInfo{}, fmt.Errorf("invalid extended box size %d for %q at %d", boxSize, boxType, offset)
			}
			rawHdr = hdr16[:]
		} else if size32 != 0 && size32 < 8 {
			return nil, blobHeaderInfo{}, fmt.Errorf("invalid box size %d for %q at %d", size32, boxType, offset)
		}

		switch boxType {
		case "mdat":
			return r, blobHeaderInfo{foundMDAT: true}, nil
		case "moof", "uuid", "styp", "emsg", "sidx":
			return io.MultiReader(bytes.NewReader(append([]byte(nil), rawHdr...)), r), blobHeaderInfo{foundMDAT: false}, nil
		default:
			if boxSize == 0 || boxSize > math.MaxInt64 {
				return nil, blobHeaderInfo{}, fmt.Errorf("box %q has unusable size %d before fragments at %d", boxType, boxSize, offset)
			}
			payload := int64(boxSize) - int64(len(rawHdr))
			if _, err := io.CopyN(io.Discard, r, payload); err != nil {
				return nil, blobHeaderInfo{}, fmt.Errorf("skip box %q at %d: %w", boxType, offset, err)
			}
			offset += int64(boxSize)
		}
	}
}

// existingBlobSize returns the size of the blob at key, or blob.ErrNotFound
// (unwrapped via errors.Is by the caller) if it isn't present.
func existingBlobSize(ctx context.Context, store blob.Store, key string) (int64, error) {
	r, err := store.Open(ctx, key)
	if err != nil {
		return 0, err
	}
	defer r.Close()
	return r.Size(), nil
}

// analyzeContentStream verifies contentCID and builds playback sidecars (writing
// per-track init blobs) in one pass over src while copying bytes into sink.
// For flat [flat-header][fragments] blobs it hashes the physical fragment bytes
// inside mdat and records physical segment byte ranges via RunMuxlMetafiles; for
// legacy [init][segments] blobs it verifies the whole-file CID.
func analyzeContentStream(ctx context.Context, store blob.Store, src io.Reader, sink io.Writer, contentCID string) (*Metafile, int64, error) {
	whole := bdasl.NewWriter()
	unwrapPR, unwrapPW := io.Pipe()
	metaPR, metaPW := io.Pipe()

	type unwrapOutcome struct {
		mb      *metafileBuilder
		initLen int64
		err     error
	}
	unwrapCh := make(chan unwrapOutcome, 1)
	go func() {
		mb := newFragmentMetafileBuilder(ctx, store)
		eventCh := make(chan *muxl.MuxlEvent, 16)
		prodErr := make(chan error, 1)
		go func() {
			err := muxl.RunMuxlUnwrapEvents(ctx, unwrapPR, eventCh)
			close(eventCh)
			_ = unwrapPR.CloseWithError(err)
			prodErr <- err
		}()
		var initLen int64
		var obsErr error
		for ev := range eventCh {
			if ev.Type == "init" && initLen == 0 {
				initLen = int64(len(ev.Data))
			}
			if e := mb.Observe(ev, sortedTrackIDs(ev)); e != nil && obsErr == nil {
				obsErr = e
			}
		}
		err := <-prodErr
		if err == nil {
			err = obsErr
		} else if obsErr != nil {
			err = errors.Join(err, obsErr)
		}
		unwrapCh <- unwrapOutcome{mb: mb, initLen: initLen, err: err}
	}()

	metaCh := make(chan metaStreamResult, 1)
	go func() {
		var err error
		defer func() { _ = metaPR.CloseWithError(err) }()
		tail, hdr, herr := openFragmentTail(metaPR)
		if herr != nil {
			err = herr
			metaCh <- metaStreamResult{err: err}
			return
		}
		if !hdr.foundMDAT {
			_, err = io.Copy(io.Discard, tail)
			metaCh <- metaStreamResult{foundMDAT: false, err: err}
			return
		}
		fragHasher := bdasl.NewWriter()
		fragCounter := &countingWriter{}
		var phys bytes.Buffer
		tee := io.TeeReader(tail, io.MultiWriter(fragHasher, fragCounter))
		err = muxl.RunMuxlMetafiles(ctx, tee, &phys)
		if err == nil {
			_, err = io.Copy(io.Discard, tee)
		}
		metaCh <- metaStreamResult{
			cid:       fragHasher.CID(),
			size:      fragCounter.load(),
			foundMDAT: true,
			phys:      phys.Bytes(),
			err:       err,
		}
	}()

	n, copyErr := io.Copy(io.MultiWriter(sink, whole, unwrapPW, metaPW), src)
	_ = unwrapPW.CloseWithError(copyErr)
	_ = metaPW.CloseWithError(copyErr)

	unw := <-unwrapCh
	metaRes := <-metaCh
	if copyErr != nil {
		if ctx.Err() != nil {
			return nil, 0, ctx.Err()
		}
		return nil, 0, fmt.Errorf("stream blob to store: %w", copyErr)
	}
	if ctx.Err() != nil {
		return nil, 0, ctx.Err()
	}

	wholeCID := whole.CID()
	switch {
	case metaRes.foundMDAT && metaRes.err == nil && metaRes.cid == contentCID:
		if unw.err != nil {
			return nil, 0, fmt.Errorf("verify blob: %w", unw.err)
		}
		meta := unw.mb.Finalize(contentCID, metaRes.size)
		if err := applyPhysicalMetafiles(meta, metaRes.phys, metaRes.size); err != nil {
			return nil, 0, fmt.Errorf("physical metafile: %w", err)
		}
		if metaRes.size > n {
			return nil, 0, fmt.Errorf("canonical fragments (%d bytes) exceed blob size (%d)", metaRes.size, n)
		}
		meta.FlatHeaderSize = n - metaRes.size
		return meta, n, nil

	case !metaRes.foundMDAT && metaRes.err == nil && wholeCID == contentCID:
		if unw.err != nil {
			return nil, 0, fmt.Errorf("verify blob: %w", unw.err)
		}
		if unw.initLen == 0 {
			return nil, 0, fmt.Errorf("legacy blob %s has no leading init segment", contentCID)
		}
		meta := unw.mb.Finalize(contentCID, n)
		for tid, tr := range meta.Tracks {
			for i := range tr.Segments {
				tr.Segments[i].Offset += unw.initLen
			}
			meta.Tracks[tid] = tr
		}
		return meta, n, nil

	case unw.err != nil:
		return nil, 0, fmt.Errorf("verify blob: %w", unw.err)
	case metaRes.err != nil:
		return nil, 0, fmt.Errorf("verify fragment stream: %w", metaRes.err)
	default:
		return nil, 0, fmt.Errorf("CID mismatch: source served a blob with canonical-fragment CID %s and whole-file CID %s, expected %s (%d bytes)", metaRes.cid, wholeCID, contentCID, n)
	}
}

// downloadContentBlob streams the blob from the source node's getVideoBlob
// endpoint into the store, verifying its CID and building its playback sidecars
// (per-track init blobs and metafile JSON) in a single pass. The store write
// is only Completed once verification passes.
func downloadContentBlob(ctx context.Context, httpClient *http.Client, store blob.Store, base *url.URL, key, contentCID, did string) (int64, error) {
	endpoint := strings.TrimRight(base.String(), "/") + "/xrpc/place.stream.playback.getVideoBlob"
	u, err := url.Parse(endpoint)
	if err != nil {
		return 0, fmt.Errorf("build getVideoBlob URL: %w", err)
	}
	u.RawQuery = url.Values{"cid": {contentCID}, "did": {did}}.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return 0, fmt.Errorf("build request: %w", err)
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return 0, fmt.Errorf("fetch blob from %s: %w", base.Redacted(), err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return 0, fmt.Errorf("source returned %s for cid %s: %s", resp.Status, contentCID, strings.TrimSpace(string(body)))
	}

	w, err := store.NewWriter(ctx, key, transferMimeType)
	if err != nil {
		return 0, fmt.Errorf("open store writer: %w", err)
	}
	// Close aborts the staged bytes unless Complete ran first, so a CID
	// mismatch or copy error discards the partial blob.
	defer w.Close()

	meta, n, err := analyzeContentStream(ctx, store, resp.Body, w, contentCID)
	if err != nil {
		return 0, err
	}
	if err := w.Complete(); err != nil {
		return 0, fmt.Errorf("complete store write: %w", err)
	}
	if err := writeMetafile(ctx, store, contentCID, meta); err != nil {
		return 0, fmt.Errorf("write metafile: %w", err)
	}
	log.Log(ctx, "vod transfer: downloaded content blob", "cid", contentCID, "bytes", n, "source", base.Redacted())
	return n, nil
}

// ensureSidecars returns the playback sidecars for an already-stored
// content blob, regenerating them only if they're not already present.
func ensureSidecars(ctx context.Context, store blob.Store, contentCID string, size int64) (*Metafile, []string, error) {
	meta, err := readMetafile(ctx, store, contentCID)
	if err == nil {
		log.Log(ctx, "vod transfer: sidecars already present, skipping regeneration", "cid", contentCID)
		return meta, dedupedInitCIDs(meta), nil
	}
	if !errors.Is(err, blob.ErrNotFound) {
		return nil, nil, fmt.Errorf("check existing metafile: %w", err)
	}
	return regenerateSidecars(ctx, store, contentCID, size)
}

// regenerateSidecars rebuilds the playback sidecars for an already-stored
// content blob via analyzeContentStream.
func regenerateSidecars(ctx context.Context, store blob.Store, contentCID string, size int64) (*Metafile, []string, error) {
	r, err := store.Open(ctx, BlobsPrefix+contentCID+".mp4")
	if err != nil {
		return nil, nil, fmt.Errorf("open content blob: %w", err)
	}
	defer r.Close()

	meta, _, err := analyzeContentStream(ctx, store, io.NewSectionReader(r, 0, size), io.Discard, contentCID)
	if err != nil {
		return nil, nil, err
	}
	if err := writeMetafile(ctx, store, contentCID, meta); err != nil {
		return nil, nil, err
	}
	return meta, dedupedInitCIDs(meta), nil
}

// dedupedInitCIDs returns the distinct per-track init CIDs from a metafile,
// sorted for a stable result. The builder already wrote each init blob to
// the store; this is just the summary for the transfer result.
func dedupedInitCIDs(meta *Metafile) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(meta.Tracks))
	for _, tr := range meta.Tracks {
		if tr.InitCID == "" {
			continue
		}
		if _, ok := seen[tr.InitCID]; ok {
			continue
		}
		seen[tr.InitCID] = struct{}{}
		out = append(out, tr.InitCID)
	}
	sort.Strings(out)
	return out
}
