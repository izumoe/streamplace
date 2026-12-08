package spxrpc

import (
	"container/list"
	"fmt"
	"math"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
	"golang.org/x/time/rate"
	"stream.place/streamplace/pkg/config"
)

// HandleMoqSession maintains an app-reported lease, not proof of a relay
// subscription. Only the signed session ID is stable across renewals.
func (s *Server) HandleMoqSession(c echo.Context) error {
	ctx := c.Request().Context()
	did, err := s.resolveStreamer(ctx, c.QueryParam("streamer"))
	if err != nil {
		return err
	}
	var body struct {
		SID    string `json:"sid"`
		Closed bool   `json:"closed"`
	}
	c.Request().Body = http.MaxBytesReader(c.Response(), c.Request().Body, 2048)
	if err := c.Bind(&body); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "InvalidSession")
	}
	if body.Closed {
		sess, err := s.verifySession(ctx, body.SID, did, sessionClient(c))
		if err != nil {
			return err
		}
		s.mm.CloseMoqSession(did, sess.ID)
		return c.NoContent(http.StatusNoContent)
	}
	if banned, err := s.accountBanned(did); err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError)
	} else if banned {
		return echo.NewHTTPError(http.StatusForbidden, "StreamUnavailable")
	}
	w, published := s.mm.GetLiveWindow(did)
	if w == nil {
		return echo.NewHTTPError(http.StatusNotFound, "StreamNotLive")
	}
	sess, err := s.resolveSession(ctx, body.SID, did, sessionClient(c), false)
	if err != nil {
		return err
	}
	if !published {
		if err := s.preliveAccess(c, did, sess.Session); err != nil {
			return err
		}
	}
	s.mm.TouchMoqSession(did, sess.ID)
	c.Response().Header().Set("Cache-Control", "no-store")
	return c.JSON(http.StatusOK, map[string]string{"sid": sess.SID})
}

const (
	maxMoqLimiterExpiresIn = time.Hour
	maxMoqLimiterKeys      = 65536
)

type moqVisitor struct {
	key      string
	limiter  *rate.Limiter
	lastSeen time.Time
}

type boundedRateLimiterStore struct {
	mu        sync.Mutex
	rate      rate.Limit
	burst     int
	expiresIn time.Duration
	maxKeys   int
	visitors  map[string]*list.Element
	lru       *list.List
}

func newBoundedRateLimiterStore(r rate.Limit, burst int, expiresIn time.Duration, maxKeys int) *boundedRateLimiterStore {
	return &boundedRateLimiterStore{
		rate:      r,
		burst:     burst,
		expiresIn: expiresIn,
		maxKeys:   maxKeys,
		visitors:  make(map[string]*list.Element),
		lru:       list.New(),
	}
}

func (s *boundedRateLimiterStore) Allow(identifier string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := time.Now()
	for back := s.lru.Back(); back != nil; {
		v := back.Value.(*moqVisitor)
		if now.Sub(v.lastSeen) <= s.expiresIn {
			break
		}
		prev := back.Prev()
		s.lru.Remove(back)
		delete(s.visitors, v.key)
		back = prev
	}

	if elem, ok := s.visitors[identifier]; ok {
		v := elem.Value.(*moqVisitor)
		v.lastSeen = now
		s.lru.MoveToFront(elem)
		return v.limiter.AllowN(now, 1), nil
	}

	if s.maxKeys > 0 && len(s.visitors) >= s.maxKeys {
		if back := s.lru.Back(); back != nil {
			v := back.Value.(*moqVisitor)
			s.lru.Remove(back)
			delete(s.visitors, v.key)
		}
	}

	v := &moqVisitor{
		key:      identifier,
		limiter:  rate.NewLimiter(s.rate, s.burst),
		lastSeen: now,
	}
	s.visitors[identifier] = s.lru.PushFront(v)
	return v.limiter.AllowN(now, 1), nil
}

func trustedIPExtractor(cli *config.CLI) (echo.IPExtractor, error) {
	if len(cli.MoqSessionTrustedProxies) > 0 {
		options := []echo.TrustOption{echo.TrustLoopback(false), echo.TrustLinkLocal(false), echo.TrustPrivateNet(false)}
		for _, cidr := range cli.MoqSessionTrustedProxies {
			_, network, err := net.ParseCIDR(cidr)
			if err != nil {
				return nil, fmt.Errorf("invalid trusted proxy %q: %w", cidr, err)
			}
			options = append(options, echo.TrustIPRange(network))
		}
		return echo.ExtractIPFromXFFHeader(options...), nil
	}
	if cli.BehindHTTPSProxy {
		return echo.ExtractIPFromXFFHeader(
			echo.TrustLoopback(true),
			echo.TrustLinkLocal(false),
			echo.TrustPrivateNet(true),
		), nil
	}
	return echo.ExtractIPDirect(), nil
}

// moqSessionLimiter bounds analytics work independently of media requests.
func moqSessionLimiter(cli *config.CLI) (echo.MiddlewareFunc, error) {
	extractIP, err := trustedIPExtractor(cli)
	if err != nil {
		return nil, err
	}
	if cli.MoqSessionRateLimit == 0 {
		return func(next echo.HandlerFunc) echo.HandlerFunc { return next }, nil
	}
	// Eviction must not grant a fresh burst before the old budget can refill,
	// bounded to avoid retaining stale buckets indefinitely.
	expiresIn := middleware.DefaultRateLimiterMemoryStoreConfig.ExpiresIn
	refillNanos := math.Ceil(float64(cli.MoqSessionRateBurst) / float64(cli.MoqSessionRateLimit) * float64(time.Second))
	if refillNanos >= float64(maxMoqLimiterExpiresIn) {
		expiresIn = maxMoqLimiterExpiresIn
	} else {
		expiresIn = max(expiresIn, time.Duration(refillNanos))
	}
	return middleware.RateLimiterWithConfig(middleware.RateLimiterConfig{
		Store:               newBoundedRateLimiterStore(rate.Limit(cli.MoqSessionRateLimit), cli.MoqSessionRateBurst, expiresIn, maxMoqLimiterKeys),
		IdentifierExtractor: func(c echo.Context) (string, error) { return extractIP(c.Request()), nil },
		DenyHandler: func(c echo.Context, _ string, _ error) error {
			c.Response().Header().Set("Retry-After", "1")
			return echo.NewHTTPError(http.StatusTooManyRequests, "rate limit exceeded")
		},
	}), nil
}
