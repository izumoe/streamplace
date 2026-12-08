package spxrpc

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"

	"github.com/labstack/echo/v4"

	"stream.place/streamplace/pkg/bdasl"
	"stream.place/streamplace/pkg/blob"
	"stream.place/streamplace/pkg/log"
	"stream.place/streamplace/pkg/placestream"
	"stream.place/streamplace/pkg/vod"
)

var errStoryboardNotFound = xrpcError(http.StatusNotFound, "StoryboardNotFound", "the video has no storyboard yet")

func (s *Server) handlePlaceStreamPlaybackGetVideoStoryboard(ctx context.Context, uri string) (*placestream.PlaybackGetVideoStoryboard_Output, error) {
	return nil, stubMisrouted("getVideoStoryboard")
}

func (s *Server) handlePlaceStreamPlaybackGetVideoStoryboardSheet(ctx context.Context, cid string, sheet int) (io.Reader, error) {
	return nil, stubMisrouted("getVideoStoryboardSheet")
}

// HandleGetVideoStoryboard answers with the video's storyboard, or schedules
// its generation and answers StoryboardNotFound.
func (s *Server) HandleGetVideoStoryboard(c echo.Context) error {
	ctx := c.Request().Context()
	rawURI := c.QueryParam("uri")
	if rawURI == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "uri is required")
	}
	aturi, err := s.normalizeURI(ctx, rawURI)
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "uri must be a valid AT-URI: "+err.Error())
	}
	if aturi.Collection() != videoCollection {
		return echo.NewHTTPError(http.StatusBadRequest,
			fmt.Sprintf("UnsupportedCollection: %s", aturi.Collection()))
	}
	if s.playbackStore == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "playback store not configured")
	}
	uri, did := aturi.String(), aturi.Authority().String()
	if err := s.gateVideo(uri, did); err != nil {
		return err
	}
	resolved, err := s.resolveVideoBlob(ctx, uri)
	if err != nil {
		return err
	}
	if err := s.gateVideoBlob(ctx, resolved.blobCID); err != nil {
		return err
	}
	meta, err := s.fetchMetafile(ctx, resolved.blobCID)
	if err != nil {
		return err
	}
	cid := resolved.blobCID
	sb, err := vod.ReadStoryboard(ctx, s.playbackStore, cid)
	if errors.Is(err, blob.ErrNotFound) {
		if s.statefulDB != nil {
			if err := s.statefulDB.EnqueueVODStoryboard(ctx, cid); err != nil {
				log.Error(ctx, "playback: enqueue storyboard failed", "cid", cid, "error", err)
			}
		}
		return errStoryboardNotFound
	}
	if err != nil {
		log.Error(ctx, "playback: read storyboard failed", "cid", cid, "error", err)
		return echo.NewHTTPError(http.StatusInternalServerError, err.Error())
	}
	effectiveStart, effectiveEnd := composeClipBounds(resolved.clipStartMS, resolved.clipEndMS, nil, nil)
	out := &placestream.PlaybackGetVideoStoryboard_Output{
		Interval: int64(sb.Interval),
		OffsetMs: storyboardOffsetMS(meta, effectiveStart, effectiveEnd),
		Width:    int64(sb.Width),
		Height:   int64(sb.Height),
		Cols:     int64(sb.Cols),
		Rows:     int64(sb.Rows),
		Count:    int64(sb.Count),
		Sheets:   make([]string, sb.Sheets),
	}
	for i := range out.Sheets {
		out.Sheets[i] = "/xrpc/place.stream.playback.getVideoStoryboardSheet?" + url.Values{"cid": {cid}, "sheet": {strconv.Itoa(i)}}.Encode()
	}
	c.Response().Header().Set("Cache-Control", "public, max-age=300")
	return c.JSON(http.StatusOK, out)
}

// HandleGetVideoStoryboardSheet serves one sprite sheet, gated like the blob
// it was rendered from.
func (s *Server) HandleGetVideoStoryboardSheet(c echo.Context) error {
	ctx := c.Request().Context()
	cid := c.QueryParam("cid")
	if _, err := bdasl.Parse(cid); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "cid must be a BDASL CID")
	}
	sheet, err := strconv.Atoi(c.QueryParam("sheet"))
	if err != nil || sheet < 0 {
		return echo.NewHTTPError(http.StatusBadRequest, "sheet must be a non-negative integer")
	}
	if err := s.gateVideoBlob(ctx, cid); err != nil {
		return err
	}
	if s.playbackStore == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "playback store not configured")
	}
	r, err := s.playbackStore.Open(ctx, vod.StoryboardSheetKey(cid, sheet))
	if errors.Is(err, blob.ErrNotFound) {
		return errStoryboardNotFound
	}
	if err != nil {
		log.Error(ctx, "playback: open storyboard sheet failed", "cid", cid, "sheet", sheet, "error", err)
		return echo.NewHTTPError(http.StatusInternalServerError, err.Error())
	}
	defer r.Close()
	return serveBlobRange(c, r, "image/jpeg")
}

// storyboardOffsetMS is where a clip's playback time 0, the start of its first
// served video segment, falls on the blob's timeline.
func storyboardOffsetMS(meta *vod.Metafile, start, end *int64) int64 {
	videos := tracksOfType(meta, "video")
	if start == nil || len(videos) == 0 {
		return 0
	}
	track := meta.Tracks[videos[0]]
	served, _ := filterSegments(track.Segments, track.Timescale, start, end)
	if len(served) == 0 {
		return 0
	}
	var ticks uint64
	for _, seg := range track.Segments {
		if seg.Offset == served[0].Offset {
			break
		}
		ticks += seg.DurationTicks
	}
	return ticksToDuration(ticks, track.Timescale).Milliseconds()
}
