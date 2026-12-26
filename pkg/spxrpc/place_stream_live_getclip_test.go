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
		require.Equal(t, strconv.FormatInt(t0.UnixMilli(), 10), rec.Header().Get("X-Clip-Start-Ms"))
		require.Contains(t, rec.Header().Get("Access-Control-Expose-Headers"), "X-Clip-Start-Ms")
		require.GreaterOrEqual(t, len(got), 8)
		require.Equal(t, "ftyp", string(got[4:8]))
	})

	t.Run("clip policy enforcement", func(t *testing.T) {
		const (
			host            = "node.example"
			follower        = "did:plc:clipfollower"
			streamerFollows = "did:plc:clipfollowedbystreamer"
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

		setPolicy := func(policy string) {
			t.Helper()
			if policy == "" {
				require.NoError(t, m.DeleteServerSettings(ctx, host, streamer))
				return
			}
			rec := &placestream.ServerSettings{ClipPolicy: &policy}
			var buf bytes.Buffer
			require.NoError(t, rec.MarshalCBOR(&buf))
			raw := buf.Bytes()
			require.NoError(t, m.UpdateServerSettings(ctx, &model.ServerSettings{
				Server:  host,
				RepoDID: streamer,
				Record:  &raw,
			}))
		}

		cases := []struct {
			name     string
			disable  bool
			policy   string
			caller   string
			wantCode int
		}{
			{"node disabled blocks streamer", true, "on", streamer, http.StatusForbidden},
			{"node disabled blocks rando", true, "on", rando, http.StatusForbidden},
			{"unset defaults on for rando", false, "", rando, http.StatusOK},
			{"on allows rando", false, "on", rando, http.StatusOK},
			{"off allows streamer", false, "off", streamer, http.StatusOK},
			{"off blocks follower", false, "off", follower, http.StatusForbidden},
			{"off blocks rando", false, "off", rando, http.StatusForbidden},
			{"following allows streamer", false, "following", streamer, http.StatusOK},
			{"following allows follower", false, "following", follower, http.StatusOK},
			{"following blocks streamerFollows", false, "following", streamerFollows, http.StatusForbidden},
			{"following blocks rando", false, "following", rando, http.StatusForbidden},
			{"streamerFollows allows streamer", false, "streamerFollows", streamer, http.StatusOK},
			{"streamerFollows allows followed user", false, "streamerFollows", streamerFollows, http.StatusOK},
			{"streamerFollows blocks follower", false, "streamerFollows", follower, http.StatusForbidden},
			{"streamerFollows blocks rando", false, "streamerFollows", rando, http.StatusForbidden},
			{"unknown policy fails closed", false, "bogus", rando, http.StatusForbidden},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				s.cli.DisableClips = tc.disable
				setPolicy(tc.policy)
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
