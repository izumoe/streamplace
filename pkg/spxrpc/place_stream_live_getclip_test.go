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

	"stream.place/streamplace/pkg/blob"
	"stream.place/streamplace/pkg/config"
	"stream.place/streamplace/pkg/media"
	"stream.place/streamplace/pkg/muxl"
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
		require.GreaterOrEqual(t, len(got), 8)
		require.Equal(t, "ftyp", string(got[4:8]))
	})
}
