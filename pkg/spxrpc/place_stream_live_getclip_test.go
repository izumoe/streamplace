package spxrpc

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"

	"stream.place/streamplace/pkg/appbsky"
	"stream.place/streamplace/pkg/blob"
	"stream.place/streamplace/pkg/config"
	"stream.place/streamplace/pkg/media"
	"stream.place/streamplace/pkg/model"
	"stream.place/streamplace/pkg/muxl"
	"stream.place/streamplace/pkg/placestream"
	"stream.place/streamplace/pkg/s3"
	"stream.place/streamplace/pkg/statedb"
)

func TestHandleGetClip(t *testing.T) {
	ctx := t.Context()
	const streamer = "did:plc:clipstreamer"
	const caller = "did:plc:clipcaller"

	_, thisFile, _, ok := runtime.Caller(0)
	require.True(t, ok)
	fragPath := filepath.Join(filepath.Dir(thisFile), "..", "..", "test", "fixtures", "h264-opus-frag.mp4")
	frag, err := os.ReadFile(fragPath)
	require.NoError(t, err)

	ms, err := media.NewEphemeralMediaSigner("clip-test")
	require.NoError(t, err)
	events := make(chan *muxl.MuxlEvent, 16)
	signErr := make(chan error, 1)
	go func() {
		signErr <- ms.SignSegmentStream(ctx, bytes.NewReader(frag), events, nil)
		close(events)
	}()
	var segs [][]byte
	for ev := range events {
		if ev.Type != "signed-segment" {
			continue
		}
		tids := make([]string, 0, len(ev.Tracks))
		for tid := range ev.Tracks {
			tids = append(tids, tid)
		}
		sort.Strings(tids)
		var seg []byte
		for _, tid := range tids {
			seg = append(seg, ev.Tracks[tid]...)
		}
		segs = append(segs, seg)
	}
	require.NoError(t, <-signErr)
	require.NotEmpty(t, segs)

	state, err := statedb.MakeDB(ctx, &config.CLI{DBURL: ":memory:"}, nil, nil)
	require.NoError(t, err)
	store, err := blob.NewFileStore(t.TempDir())
	require.NoError(t, err)
	m := newTestModel(t)

	t0 := time.UnixMilli(1_760_000_000_000).UTC()
	body := bytes.Join(segs, nil)
	w, err := store.NewWriter(ctx, "clip/rec.m4s", "video/iso.segment")
	require.NoError(t, err)
	_, err = w.Write(body)
	require.NoError(t, err)
	require.NoError(t, w.Complete())

	recID, err := state.RecordStart(ctx, streamer, "bucket", "clip/rec.m4s", "at://"+streamer, t0)
	require.NoError(t, err)
	var index []s3.RecordedSegment
	for i, seg := range segs {
		index = append(index, s3.RecordedSegment{
			StartMs: t0.Add(time.Duration(i) * 2 * time.Second).UnixMilli(),
			Size:    int64(len(seg)),
		})
	}
	require.NoError(t, state.RecordComplete(ctx, recID, 1, int64(len(body)), index))

	s := &Server{
		model:         m,
		statefulDB:    state,
		playbackStore: store,
		mm:            &media.MediaManager{},
	}

	e := echo.New()
	q := url.Values{
		"streamer": {streamer},
		"start":    {t0.Add(-time.Second).Format(time.RFC3339)},
		"end":      {t0.Add(10 * time.Second).Format(time.RFC3339)},
	}
	target := "/xrpc/place.stream.live.getClip?" + q.Encode()

	t.Run("unauthenticated returns 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		rec := httptest.NewRecorder()
		err := s.HandleGetClip(e.NewContext(req, rec))
		he := requireHTTPError(t, err)
		require.Equal(t, http.StatusUnauthorized, he.Code)
	})

	t.Run("authorized caller receives playable flat MP4", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, target, nil).WithContext(
			context.WithValue(ctx, pdsAuthContextKey, caller),
		)
		rec := httptest.NewRecorder()
		require.NoError(t, s.HandleGetClip(e.NewContext(req, rec)))
		require.Equal(t, http.StatusOK, rec.Code)
		require.Equal(t, "video/mp4", rec.Header().Get("Content-Type"))
		got := rec.Body.Bytes()
		require.Equal(t, strconv.Itoa(len(got)), rec.Header().Get("Content-Length"))
		require.Equal(t, t0.UTC().Format(time.RFC3339Nano), rec.Header().Get("X-Clip-Start"))
		require.Contains(t, rec.Header().Get("Access-Control-Expose-Headers"), "X-Clip-Start")
		require.GreaterOrEqual(t, len(got), 8)
		require.Equal(t, "ftyp", string(got[4:8]))
	})

	t.Run("clip policy enforcement", func(t *testing.T) {
		const (
			host            = "node.example"
			follower        = "did:plc:clipfollower"
			streamerFollows = "did:plc:clipfollowedbystreamer"
			clipMod         = "did:plc:clipmod"
			rando           = "did:plc:cliprando"
		)
		s.cli = &config.CLI{BroadcasterHost: host}
		require.NoError(t, m.CreateFollow(ctx, follower, "r1", appbsky.GraphFollow{
			Subject:   streamer,
			CreatedAt: t0.Format(time.RFC3339),
		}))
		require.NoError(t, m.CreateFollow(ctx, streamer, "r2", appbsky.GraphFollow{
			Subject:   streamerFollows,
			CreatedAt: t0.Format(time.RFC3339),
		}))
		modURI, err := syntax.ParseATURI("at://" + streamer + "/place.stream.moderation.permission/mod1")
		require.NoError(t, err)
		require.NoError(t, m.CreateModerationDelegation(ctx, placestream.ModerationPermission{
			Moderator:   clipMod,
			Permissions: []string{"clip"},
			CreatedAt:   t0.Format(time.RFC3339),
		}, modURI))

		setPolicy := func(policy, okBy string) {
			t.Helper()
			if policy == "" && okBy == "" {
				require.NoError(t, m.DeleteMetadataConfiguration(ctx, streamer))
				return
			}
			dp := &placestream.MetadataDistributionPolicy{}
			if policy != "" {
				p := policy
				dp.ClippingPolicy = &p
			}
			if okBy != "" {
				ok := okBy
				dp.ClippingOKBy = &ok
			}
			rec := &placestream.MetadataConfiguration{DistributionPolicy: dp}
			var buf bytes.Buffer
			require.NoError(t, rec.MarshalCBOR(&buf))
			raw := buf.Bytes()
			require.NoError(t, m.CreateMetadataConfiguration(ctx, &model.MetadataConfiguration{
				RepoDID: streamer,
				Record:  &raw,
			}))
		}

		cases := []struct {
			name     string
			disable  bool
			policy   string
			okBy     string
			caller   string
			wantCode int
		}{
			{"node disabled blocks streamer", true, "on", "all", streamer, http.StatusForbidden},
			{"node disabled blocks rando", true, "on", "all", rando, http.StatusForbidden},
			{"unset defaults on+all for rando", false, "", "", rando, http.StatusOK},
			{"on with unset clippingOKBy defaults all", false, "on", "", rando, http.StatusOK},
			{"on+all allows rando", false, "on", "all", rando, http.StatusOK},
			{"off allows streamer", false, "off", "", streamer, http.StatusOK},
			{"off blocks mod", false, "off", "", clipMod, http.StatusForbidden},
			{"off blocks follower", false, "off", "", follower, http.StatusForbidden},
			{"off blocks rando", false, "off", "", rando, http.StatusForbidden},
			{"on+mods allows streamer", false, "on", "mods", streamer, http.StatusOK},
			{"on+mods allows clip mod", false, "on", "mods", clipMod, http.StatusOK},
			{"on+mods blocks follower", false, "on", "mods", follower, http.StatusForbidden},
			{"on+mods blocks rando", false, "on", "mods", rando, http.StatusForbidden},
			{"on+followers allows streamer", false, "on", "followers", streamer, http.StatusOK},
			{"on+followers allows clip mod", false, "on", "followers", clipMod, http.StatusOK},
			{"on+followers allows follower", false, "on", "followers", follower, http.StatusOK},
			{"on+followers blocks streamerFollows", false, "on", "followers", streamerFollows, http.StatusForbidden},
			{"on+followers blocks rando", false, "on", "followers", rando, http.StatusForbidden},
			{"on+streamerFollows allows streamer", false, "on", "streamerFollows", streamer, http.StatusOK},
			{"on+streamerFollows allows clip mod", false, "on", "streamerFollows", clipMod, http.StatusOK},
			{"on+streamerFollows allows followed user", false, "on", "streamerFollows", streamerFollows, http.StatusOK},
			{"on+streamerFollows blocks follower", false, "on", "streamerFollows", follower, http.StatusForbidden},
			{"on+streamerFollows blocks rando", false, "on", "streamerFollows", rando, http.StatusForbidden},
			{"unknown clippingOKBy fails closed to mods", false, "on", "bogus", follower, http.StatusForbidden},
			{"unknown clippingOKBy still allows clip mod", false, "on", "bogus", clipMod, http.StatusOK},
			{"unknown policy fails closed", false, "bogus", "", rando, http.StatusForbidden},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				s.cli.DisableClips = tc.disable
				setPolicy(tc.policy, tc.okBy)
				req := httptest.NewRequest(http.MethodGet, target, nil).WithContext(
					context.WithValue(ctx, pdsAuthContextKey, tc.caller),
				)
				rec := httptest.NewRecorder()
				err := s.HandleGetClip(e.NewContext(req, rec))
				if tc.wantCode == http.StatusOK {
					require.NoError(t, err)
					require.Equal(t, http.StatusOK, rec.Code)
					return
				}
				he := requireHTTPError(t, err)
				require.Equal(t, tc.wantCode, he.Code)
				require.Equal(t, "ClipNotAllowed", he.Message)
			})
		}
	})
}
