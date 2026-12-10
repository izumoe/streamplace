package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/julienschmidt/httprouter"
	"github.com/stretchr/testify/require"

	"stream.place/streamplace/pkg/bdasl"
	"stream.place/streamplace/pkg/blob"
	"stream.place/streamplace/pkg/muxl"
	"stream.place/streamplace/pkg/vod"
)

func TestHandleVODTransfer(t *testing.T) {
	ctx := t.Context()
	cli, mod := newOriginRecoveryTestNode(t)
	store, err := blob.NewFileStore(t.TempDir())
	require.NoError(t, err)

	_, thisFile, _, ok := runtime.Caller(0)
	require.True(t, ok)
	fixturePath := filepath.Join(filepath.Dir(thisFile), "..", "..", "test", "fixtures", "h264-opus-frag.mp4")
	fixture, err := os.ReadFile(fixturePath)
	require.NoError(t, err)

	// Build a canonical flat MP4 whose content CID is the BDASL of the bare
	// fragments alone (matching the on-wire shape served by getVideoBlob).
	canonical, err := muxl.RunMuxlCanonicalize(ctx, fixture, nil)
	require.NoError(t, err)
	events := make(chan *muxl.MuxlEvent, 16)
	unwrapDone := make(chan error, 1)
	go func() {
		unwrapDone <- muxl.RunMuxlUnwrapEvents(ctx, bytes.NewReader(canonical), events)
		close(events)
	}()
	var frags bytes.Buffer
	for ev := range events {
		for _, data := range ev.Tracks {
			frags.Write(data)
		}
	}
	require.NoError(t, <-unwrapDone)
	require.NotEmpty(t, frags.Bytes())

	contentCID := bdasl.CID(frags.Bytes())
	var flat bytes.Buffer
	require.NoError(t, muxl.RunMuxlWrap(ctx, bytes.NewReader(frags.Bytes()), "flat", &flat))
	flatBytes := flat.Bytes()
	require.Equal(t, "ftyp", string(flatBytes[4:8]))

	const ownerDID = "did:plc:transferowner"
	videoURI := "at://" + ownerDID + "/place.stream.video/v1"
	trackURI := "at://" + ownerDID + "/place.stream.media.track/t1"
	putHostedVideo(t, mod, videoURI, trackURI, contentCID)

	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/xrpc/place.stream.playback.getVideoBlob", r.URL.Path)
		require.Equal(t, contentCID, r.URL.Query().Get("cid"))
		require.Equal(t, ownerDID, r.URL.Query().Get("did"))
		_, _ = w.Write(flatBytes)
	}))
	t.Cleanup(source.Close)

	a := &StreamplaceAPI{
		CLI:           cli,
		Model:         mod,
		PlaybackStore: store,
	}
	handler := a.HandleVODTransfer(ctx)

	post := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/vod-transfer", bytes.NewBufferString(body))
		rec := httptest.NewRecorder()
		handler(rec, req, httprouter.Params{})
		return rec
	}

	t.Run("rejects missing source", func(t *testing.T) {
		rec := post(`{"uri":"` + videoURI + `"}`)
		require.Equal(t, http.StatusBadRequest, rec.Code)
	})

	t.Run("rejects missing uri and cid", func(t *testing.T) {
		rec := post(`{"source":"` + source.URL + `"}`)
		require.Equal(t, http.StatusBadRequest, rec.Code)
	})

	t.Run("pulls VOD by URI and indexes origin", func(t *testing.T) {
		payload, err := json.Marshal(vodTransferRequest{Source: source.URL, URI: videoURI})
		require.NoError(t, err)
		rec := post(string(payload))
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

		var res vod.TransferResult
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &res))
		require.Equal(t, contentCID, res.ContentCID)
		require.True(t, res.Downloaded)
		require.Greater(t, res.TrackCount, 0)

		rc, err := store.Open(ctx, vod.BlobsPrefix+contentCID+".mp4")
		require.NoError(t, err)
		defer rc.Close()
		got, err := io.ReadAll(io.NewSectionReader(rc, 0, rc.Size()))
		require.NoError(t, err)
		require.Equal(t, flatBytes, got)
	})
}
