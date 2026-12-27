package spxrpc

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/labstack/echo/v4"
	"golang.org/x/time/rate"

	"stream.place/streamplace/pkg/log"
	"stream.place/streamplace/pkg/moderation"
	"stream.place/streamplace/pkg/vod"
)

// The lexgen stub streams its reader with no Content-Length; NewServer
// registers HandleGetClip over it so a client knows the clip's size up front.
func (s *Server) handlePlaceStreamLiveGetClip(ctx context.Context, end string, start string, streamer string) (io.Reader, error) {
	return nil, stubMisrouted("getClip")
}

// HandleGetClip serves place.stream.live.getClip: the streamer's published
// segments starting in [start, end], as a flat MP4. Any signed-in caller may
// clip — an OAuth session, or a service-auth token bound to this method, which
// is how a third-party app holding the rpc scope calls it through its PDS.
func (s *Server) canClip(ctx context.Context, callerDID, streamerDID string) (bool, error) {
	if s.cli != nil && s.cli.DisableClips {
		return false, nil
	}
	if callerDID == streamerDID {
		return true, nil
	}
	meta, err := s.model.GetMetadataConfiguration(ctx, streamerDID)
	if err != nil {
		return false, err
	}
	policy := "on"
	okBy := "all"
	if meta != nil {
		rec, err := meta.ToStreamplaceMetadataConfiguration()
		if err != nil {
			return false, err
		}
		if rec.DistributionPolicy != nil {
			if rec.DistributionPolicy.ClippingPolicy != nil && *rec.DistributionPolicy.ClippingPolicy != "" {
				policy = *rec.DistributionPolicy.ClippingPolicy
			}
			if rec.DistributionPolicy.ClippingOKBy != nil && *rec.DistributionPolicy.ClippingOKBy != "" {
				okBy = *rec.DistributionPolicy.ClippingOKBy
			}
		}
	}
	switch policy {
	case "off":
		return false, nil
	case "mods":
		return moderation.NewPermissionChecker(s.model).HasPermission(ctx, callerDID, streamerDID, moderation.PermissionClip)
	case "on", "everyone":
		if okBy == "all" {
			return true, nil
		}
		hasPerm, err := moderation.NewPermissionChecker(s.model).HasPermission(ctx, callerDID, streamerDID, moderation.PermissionClip)
		if err != nil {
			return false, err
		}
		if hasPerm {
			return true, nil
		}
		switch okBy {
		case "mods":
			return false, nil
		case "followers":
			follow, err := s.model.GetUserFollowingUser(ctx, callerDID, streamerDID)
			return follow != nil, err
		case "streamerFollows":
			follow, err := s.model.GetUserFollowingUser(ctx, streamerDID, callerDID)
			return follow != nil, err
		default:
			return false, nil
		}
	default:
		return false, nil
	}
}

func (s *Server) allowClipRate(callerDID string) bool {
	if s.clipLimiters == nil {
		return true
	}
	v, found := s.clipLimiters.Get(callerDID)
	if !found {
		lim := rate.NewLimiter(rate.Every(3*time.Second), 4)
		_ = s.clipLimiters.Add(callerDID, lim, 0)
		v, _ = s.clipLimiters.Get(callerDID)
	}
	lim, ok := v.(*rate.Limiter)
	if !ok {
		return true
	}
	return lim.Allow()
}

func (s *Server) HandleGetClip(c echo.Context) error {
	ctx := c.Request().Context()
	caller := GetCaller(ctx)
	if caller == nil {
		return echo.NewHTTPError(http.StatusUnauthorized, "AuthenticationRequired")
	}
	if !s.allowClipRate(caller.DID) {
		log.Warn(ctx, "getClip: rate limit exceeded", "caller", caller.DID)
		return echo.NewHTTPError(http.StatusTooManyRequests, "RateLimitExceeded")
	}
	start, err := time.Parse(time.RFC3339, c.QueryParam("start"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "start must be a datetime")
	}
	end, err := time.Parse(time.RFC3339, c.QueryParam("end"))
	if err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "end must be a datetime")
	}
	if !end.After(start) || end.Sub(start) > vod.MaxClipDuration {
		return echo.NewHTTPError(http.StatusBadRequest, "end must be after start, by at most "+vod.MaxClipDuration.String())
	}
	did, err := s.resolveStreamer(ctx, c.QueryParam("streamer"))
	if err != nil {
		return err
	}
	if banned, err := s.accountBanned(did); err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, err.Error())
	} else if banned {
		return echo.NewHTTPError(http.StatusForbidden, "StreamUnavailable")
	}
	allowed, err := s.canClip(ctx, caller.DID, did)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, err.Error())
	}
	if !allowed {
		return echo.NewHTTPError(http.StatusForbidden, "ClipNotAllowed")
	}

	releaseSem := func() {}
	if s.clipSem != nil {
		select {
		case s.clipSem <- struct{}{}:
			released := false
			releaseSem = func() {
				if !released {
					released = true
					<-s.clipSem
				}
			}
			defer releaseSem()
		default:
			log.Warn(ctx, "getClip: concurrency limit reached", "streamer", did, "caller", caller.DID)
			return echo.NewHTTPError(http.StatusServiceUnavailable, "ClipUnavailable")
		}
	}

	clip, err := vod.FindClipWithCache(ctx, s.statefulDB, s.playbackStore, s.mm, s.clipCache, did, start, end, false)
	switch {
	case errors.Is(err, vod.ErrClipNotFound):
		return echo.NewHTTPError(http.StatusNotFound, "ClipNotFound")
	case errors.Is(err, vod.ErrClipUnavailable):
		return echo.NewHTTPError(http.StatusServiceUnavailable, "ClipUnavailable")
	case err != nil:
		return echo.NewHTTPError(http.StatusInternalServerError, err.Error())
	}
	defer clip.Close()
	if s.clipCache != nil {
		if err := s.clipCache.Save(did, clip); err != nil {
			log.Warn(ctx, "getClip: failed to cache clip to disk", "streamer", did, "error", err)
		}
	}
	header, err := clip.Header(ctx)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, err.Error())
	}
	releaseSem()

	h := c.Response().Header()
	h.Set("Content-Type", "video/mp4")
	h.Set("Content-Length", strconv.FormatInt(int64(len(header))+clip.BodySize(), 10))
	if startMs := clip.FirstStartMs(); startMs > 0 {
		h.Set("X-Clip-Start", time.UnixMilli(startMs).UTC().Format(time.RFC3339Nano))
		h.Set("Access-Control-Expose-Headers", "Content-Length, X-Clip-Start")
	}
	c.Response().WriteHeader(http.StatusOK)
	if _, err := c.Response().Write(header); err != nil {
		return nil
	}
	if err := clip.WriteSegments(ctx, c.Response()); err != nil {
		// The status is already sent; the short body tells the client.
		log.Warn(ctx, "getClip: writing clip body failed", "streamer", did, "error", err)
	}
	return nil
}
