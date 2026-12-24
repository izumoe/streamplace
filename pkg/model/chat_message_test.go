package model

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/atdata"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm/logger"
	"stream.place/streamplace/pkg/placestream"
)

// TestMostRecentChatMessagesRetention: a node serves chat only inside its
// retention window, so a viewer arriving the next day lands on an empty chat
// instead of yesterday's conversation. The filter is a read, not a delete --
// the rows stay indexed -- and a zero cutoff still serves the full backlog.
func TestMostRecentChatMessagesRetention(t *testing.T) {
	ctx := context.Background()
	mod := indexedTestDB(t)

	now := time.Now().UTC()
	rec := &placestream.ChatMessage{
		LexiconTypeID: "place.stream.chat.message",
		Text:          "hello",
		CreatedAt:     now.Format(time.RFC3339),
		Streamer:      "did:plc:streamer",
	}
	var buf bytes.Buffer
	require.NoError(t, rec.MarshalCBOR(&buf))
	body := buf.Bytes()

	require.NoError(t, mod.CreateChatMessage(ctx, &ChatMessage{
		CID:             "bafyold",
		URI:             "at://did:plc:chatter/place.stream.chat.message/3lold",
		CreatedAt:       now.Add(-25 * time.Hour),
		ChatMessage:     &body,
		RepoDID:         "did:plc:chatter",
		StreamerRepoDID: "did:plc:streamer",
		IndexedAt:       &now,
	}))
	require.NoError(t, mod.CreateChatMessage(ctx, &ChatMessage{
		CID:             "bafyrecent",
		URI:             "at://did:plc:chatter/place.stream.chat.message/3lrecent",
		CreatedAt:       now.Add(-time.Hour),
		ChatMessage:     &body,
		RepoDID:         "did:plc:chatter",
		StreamerRepoDID: "did:plc:streamer",
		IndexedAt:       &now,
	}))

	all, err := mod.MostRecentChatMessages(ctx, "did:plc:streamer", time.Time{})
	require.NoError(t, err)
	require.Len(t, all, 2, "a zero cutoff serves the whole backlog")

	recent, err := mod.MostRecentChatMessages(ctx, "did:plc:streamer", now.Add(-24*time.Hour))
	require.NoError(t, err)
	require.Len(t, recent, 1, "a message older than the window is withheld")
	require.Equal(t,
		"at://did:plc:chatter/place.stream.chat.message/3lrecent", recent[0].Uri)

	require.Equal(t, int64(2), countRows(t, mod, &ChatMessage{}),
		"withholding history must not delete it")
}

func TestChatSnapshotReadsHonorCancellation(t *testing.T) {
	mod := indexedTestDB(t)
	mod.DB.Logger = logger.Discard
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	for _, tc := range []struct {
		name string
		read func() error
	}{
		{"history", func() error { _, err := mod.MostRecentChatMessages(ctx, "did:plc:streamer", time.Time{}); return err }},
		{"message", func() error {
			_, err := mod.GetChatMessage(ctx, "at://did:plc:author/place.stream.chat.message/one")
			return err
		}},
		{"pin", func() error { _, err := mod.GetActivePinnedRecord(ctx, "did:plc:streamer"); return err }},
		{"chat profile", func() error { _, err := mod.GetChatProfile(ctx, "did:plc:author"); return err }},
		{"verification profile", func() error { _, err := mod.GetBskyProfile(ctx, "did:plc:author", false); return err }},
	} {
		t.Run(tc.name, func(t *testing.T) { require.ErrorIs(t, tc.read(), context.Canceled) })
	}
}

func TestChatMessageAndVodCommentPreserveNonSpecFacets(t *testing.T) {
	now := time.Now().UTC()
	facets := []any{
		map[string]any{
			"features": []any{
				map[string]any{
					"$type": "place.stream.richtext.facet#emote",
					"name":  "tux",
					"ref": map[string]any{
						"cid": "bafkreife4q4aucn6n3v6elkagmtdzfdr5cdusfrg5ewr6zpcwluy7g7one",
						"uri": "at://did:plc:o6xucog6fghiyrvp7pyqxcs3/place.stream.emote.item/3mg6w5qqzxi25",
					},
				},
			},
			"index": map[string]any{
				"byteStart": 0,
				"byteEnd":   5,
			},
		},
		map[string]any{
			"features": []any{
				map[string]any{
					"$type": "app.bsky.richtext.facet#link",
					"uri":   "https://stream.place",
				},
			},
			"index": map[string]any{
				"byteStart": 6,
				"byteEnd":   26,
			},
		},
	}

	encodeCBOR := func(t *testing.T, fields map[string]any) ([]byte, []any) {
		t.Helper()
		encoded, err := json.Marshal(fields)
		require.NoError(t, err)
		data, err := atdata.UnmarshalJSON(encoded)
		require.NoError(t, err)
		raw, err := atdata.MarshalCBOR(data)
		require.NoError(t, err)
		var normalized map[string]any
		require.NoError(t, json.Unmarshal(encoded, &normalized))
		return raw, normalized["facets"].([]any)
	}

	assertFacets := func(t *testing.T, want []any, actual map[string]any) {
		t.Helper()
		got, ok := actual["record"].(map[string]any)["facets"].([]any)
		require.True(t, ok, "expected facets slice in marshaled record")
		require.Len(t, got, len(want))
		for i := range want {
			wantFacet := want[i].(map[string]any)
			gotFacet := got[i].(map[string]any)
			require.Equal(t, wantFacet["features"], gotFacet["features"])
			require.Equal(t, wantFacet["index"], gotFacet["index"])
		}
	}

	t.Run("chat message", func(t *testing.T) {
		raw, wantFacets := encodeCBOR(t, map[string]any{
			"$type":     "place.stream.chat.message",
			"createdAt": now.Format(time.RFC3339Nano),
			"streamer":  "did:plc:o6xucog6fghiyrvp7pyqxcs3",
			"text":      ":tux: https://stream.place",
			"facets":    facets,
		})
		cm := &ChatMessage{
			CID:             "bafychat",
			URI:             "at://did:plc:author/place.stream.chat.message/1",
			CreatedAt:       now,
			ChatMessage:     &raw,
			RepoDID:         "did:plc:author",
			StreamerRepoDID: "did:plc:o6xucog6fghiyrvp7pyqxcs3",
			IndexedAt:       &now,
		}
		view, err := cm.ToStreamplaceMessageView()
		require.NoError(t, err)
		out, err := json.Marshal(view)
		require.NoError(t, err)
		var actual map[string]any
		require.NoError(t, json.Unmarshal(out, &actual))
		assertFacets(t, wantFacets, actual)
	})

	t.Run("vod comment", func(t *testing.T) {
		raw, wantFacets := encodeCBOR(t, map[string]any{
			"$type":     "place.stream.vod.comment",
			"createdAt": now.Format(time.RFC3339Nano),
			"video":     "at://did:plc:o6xucog6fghiyrvp7pyqxcs3/place.stream.video/1",
			"text":      ":tux: https://stream.place",
			"facets":    facets,
		})
		vc := &VodComment{
			CID:       "bafycomment",
			URI:       "at://did:plc:author/place.stream.vod.comment/1",
			CreatedAt: now,
			Comment:   &raw,
			RepoDID:   "did:plc:author",
			VideoURI:  "at://did:plc:o6xucog6fghiyrvp7pyqxcs3/place.stream.video/1",
			IndexedAt: &now,
		}
		view, err := vc.ToStreamplaceCommentView()
		require.NoError(t, err)
		out, err := json.Marshal(view)
		require.NoError(t, err)
		var actual map[string]any
		require.NoError(t, json.Unmarshal(out, &actual))
		assertFacets(t, wantFacets, actual)
	})
}
