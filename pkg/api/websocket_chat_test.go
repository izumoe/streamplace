package api

import (
	"bytes"
	"context"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/gorilla/websocket"
	"github.com/ipfs/go-cid"
	"github.com/julienschmidt/httprouter"
	glex "github.com/streamplace/glex/runtime"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"stream.place/streamplace/pkg/access"
	"stream.place/streamplace/pkg/appbsky"
	"stream.place/streamplace/pkg/atproto"
	"stream.place/streamplace/pkg/bus"
	"stream.place/streamplace/pkg/config"
	"stream.place/streamplace/pkg/constants"
	"stream.place/streamplace/pkg/localdb"
	"stream.place/streamplace/pkg/media"
	"stream.place/streamplace/pkg/model"
	"stream.place/streamplace/pkg/placestream"
)

func TestWebsocketChatSnapshotPrecedesConcurrentEvents(t *testing.T) {
	for _, initial := range []bool{true, false} {
		for _, event := range []string{"message", "block", "disconnect"} {
			name := "policy/" + event
			if initial {
				name = "initial/" + event
			}
			t.Run(name, func(t *testing.T) {
				ctx := t.Context()
				const streamer = "did:key:zChatSnapshot"
				const author = "did:plc:chat-author"
				mod, err := model.MakeDB(":memory:")
				require.NoError(t, err)
				db := mod.(*model.DBModel).DB
				sqlDB, err := db.DB()
				require.NoError(t, err)
				t.Cleanup(func() { require.NoError(t, sqlDB.Close()) })
				require.NoError(t, mod.UpdateRepo(&model.Repo{DID: author, Handle: "author.test"}))
				require.NoError(t, mod.UpdateRepo(&model.Repo{DID: streamer, Handle: "streamer.test"}))
				now := time.Now().UTC()
				var liveRecord bytes.Buffer
				require.NoError(t, (&placestream.Livestream{CreatedAt: now.Format(time.RFC3339Nano)}).MarshalCBOR(&liveRecord))
				liveBytes := liveRecord.Bytes()
				require.NoError(t, mod.CreateLivestream(ctx, &model.Livestream{URI: "at://" + streamer + "/place.stream.livestream/live", CID: "live-cid", RepoDID: streamer, CreatedAt: now, Livestream: &liveBytes}))
				// Cancellation errors are asserted at the query boundary below.
				if event == "disconnect" {
					db.Logger = logger.Discard
				}
				addMessage := func(key string) *placestream.ChatDefs_MessageView {
					t.Helper()
					now := time.Now().UTC()
					var encoded bytes.Buffer
					require.NoError(t, (&placestream.ChatMessage{Text: key, Streamer: streamer, CreatedAt: now.Format(time.RFC3339Nano)}).MarshalCBOR(&encoded))
					raw := encoded.Bytes()
					uri := "at://" + author + "/place.stream.chat.message/" + key
					require.NoError(t, mod.CreateChatMessage(ctx, &model.ChatMessage{URI: uri, CID: "cid-" + key, RepoDID: author, StreamerRepoDID: streamer, CreatedAt: now, IndexedAt: &now, ChatMessage: &raw}))
					stored, err := mod.GetChatMessage(ctx, uri)
					require.NoError(t, err)
					view, err := stored.ToStreamplaceMessageView()
					require.NoError(t, err)
					return view
				}
				old := addMessage("old")
				local, err := localdb.MakeDB(":memory:")
				require.NoError(t, err)
				require.NoError(t, local.CreateSegment(&localdb.Segment{
					ID: "segment", RepoDID: streamer, StartTime: now, Published: true,
					MediaData: &localdb.SegmentMediaData{
						Video: []*localdb.SegmentMediadataVideo{{Codec: "h264", Width: 1280, Height: 720, FPSNum: 30, FPSDen: 1}},
						Audio: []*localdb.SegmentMediadataAudio{{Codec: "opus", Rate: 48000, Channels: 2}},
					},
				}))
				localSQL, err := local.(*localdb.LocalDatabase).DB.DB()
				require.NoError(t, err)
				t.Cleanup(func() { require.NoError(t, localSQL.Close()) })
				b := bus.NewBus()
				api := &StreamplaceAPI{CLI: &config.CLI{BroadcasterHost: "node.test"}, Model: mod, LocalDB: local, Bus: b, MediaManager: &media.MediaManager{}, ATSync: &atproto.ATProtoSynchronizer{Model: mod}}
				var armed atomic.Bool
				armed.Store(initial)
				loaded, resume := make(chan struct{}), make(chan struct{})
				queryReturned := make(chan error, 1)
				var resumeOnce sync.Once
				unblock := func() { resumeOnce.Do(func() { close(resume) }) }
				t.Cleanup(unblock)
				require.NoError(t, db.Callback().Query().After("gorm:after_query").Register("pause_chat_snapshot", func(tx *gorm.DB) {
					if tx.Statement.Table == "chat_messages" && armed.CompareAndSwap(true, false) {
						close(loaded)
						select {
						case <-resume:
						case <-tx.Statement.Context.Done():
						}
						queryReturned <- tx.Statement.Context.Err()
					}
				}))
				router := httprouter.New()
				router.GET("/websocket/:repoDID", api.HandleWebsocket(ctx))
				server := httptest.NewServer(router)
				t.Cleanup(server.Close)
				conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/websocket/"+streamer, nil)
				require.NoError(t, err)
				t.Cleanup(func() { conn.Close() })
				frames := make(chan map[string]any, 20)
				readDone := make(chan struct{})
				go func() {
					defer close(readDone)
					for {
						var frame map[string]any
						if err := conn.ReadJSON(&frame); err != nil {
							return
						}
						typ, _ := frame["$type"].(string)
						if typ == "place.stream.chat.defs#messageView" || typ == "place.stream.chat.refresh" || typ == "place.stream.defs#blockView" {
							select {
							case frames <- frame:
							case <-ctx.Done():
								return
							}
						}
					}
				}()
				receive := func() map[string]any {
					t.Helper()
					select {
					case frame := <-frames:
						return frame
					case <-time.After(3 * time.Second):
						t.Fatal("missing chat frame")
						return nil
					}
				}
				if !initial {
					require.Equal(t, old.Uri, receive()["uri"])
					armed.Store(true)
					b.Publish(access.Topic, access.Change{Revision: 1, ChatChanged: true})
				}
				select {
				case <-loaded:
				case <-time.After(3 * time.Second):
					t.Fatal("snapshot query did not reach barrier")
				}
				if event == "disconnect" {
					require.NoError(t, conn.Close())
					select {
					case err := <-queryReturned:
						require.ErrorIs(t, err, context.Canceled)
					case <-time.After(3 * time.Second):
						t.Fatal("socket close did not cancel its pending snapshot query")
					}
					<-readDone
					require.Eventually(t, func() bool {
						api.chatRefreshMu.Lock()
						defer api.chatRefreshMu.Unlock()
						return len(api.chatRefreshes) == 0
					}, time.Second, time.Millisecond)
					return
				}
				if event == "message" {
					b.Publish(streamer, addMessage("new"))
				} else {
					var encoded bytes.Buffer
					record := appbsky.GraphBlock{Subject: author, CreatedAt: time.Now().UTC().Format(time.RFC3339Nano)}
					require.NoError(t, record.MarshalCBOR(&encoded))
					block := &model.Block{RKey: "block-author", RepoDID: streamer, SubjectDID: author, Record: encoded.Bytes(), CreatedAt: time.Now().UTC()}
					require.NoError(t, mod.CreateBlock(ctx, block))
					b.Publish(streamer, placestream.Defs_BlockView{LexiconTypeID: "place.stream.defs#blockView", Blocker: appbsky.ActorDefs_ProfileViewBasic{Did: streamer}, Record: record})
				}
				// A live/moderation event must wait behind the already captured history.
				select {
				case frame := <-frames:
					t.Fatalf("event overtook in-flight snapshot: %s", frame["$type"])
				case <-time.After(100 * time.Millisecond):
				}
				unblock()
				first := receive()
				if initial {
					require.Equal(t, old.Uri, first["uri"])
				} else {
					require.Equal(t, "place.stream.chat.refresh", first["$type"])
					messages := first["messages"].([]any)
					require.Len(t, messages, 1)
					require.Equal(t, old.Uri, messages[0].(map[string]any)["uri"])
				}
				next := receive()
				if event == "message" {
					require.True(t, strings.HasSuffix(next["uri"].(string), "/new"))
				} else {
					require.Equal(t, "place.stream.defs#blockView", next["$type"])
				}
				require.NoError(t, conn.Close())
				<-readDone
			})
		}
	}
}

func TestWebsocketAuthorsCarryIndexedProfile(t *testing.T) {
	ctx := t.Context()
	const streamer = "did:key:zWsAuthors"
	const handle = "authors.test"
	displayName := "Socket Author"
	pronouns := "they/them"
	avatarCID := cid.MustParse("bafkreib2rxk3rybk3aobmv5cjuql3bm2twh4jo5uxyjfxzvjcamdmc76jm")
	wantAvatar := constants.BskyCDNURL("avatar", streamer, avatarCID.String())

	mod, err := model.MakeDB(":memory:")
	require.NoError(t, err)
	sqlDB, err := mod.(*model.DBModel).DB.DB()
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, sqlDB.Close()) })

	require.NoError(t, mod.UpdateRepo(&model.Repo{DID: streamer, Handle: handle}))
	var profileCBOR bytes.Buffer
	require.NoError(t, (&appbsky.ActorProfile{
		DisplayName: &displayName,
		Pronouns:    &pronouns,
		Avatar:      &glex.Blob{Ref: glex.Link(avatarCID), MimeType: "image/png", Size: 68},
	}).MarshalCBOR(&profileCBOR))
	require.NoError(t, mod.UpsertBskyProfile(ctx, syntax.ATURI("at://"+streamer+"/app.bsky.actor.profile/self"), profileCBOR.Bytes(), false))

	now := time.Now().UTC()
	var liveRecord bytes.Buffer
	require.NoError(t, (&placestream.Livestream{CreatedAt: now.Format(time.RFC3339Nano)}).MarshalCBOR(&liveRecord))
	liveBytes := liveRecord.Bytes()
	require.NoError(t, mod.CreateLivestream(ctx, &model.Livestream{
		URI: "at://" + streamer + "/place.stream.livestream/live", CID: "live-cid",
		RepoDID: streamer, CreatedAt: now, Livestream: &liveBytes,
	}))

	addMsg := func(rkey, text string, replyToCID *string) *placestream.ChatDefs_MessageView {
		t.Helper()
		var encoded bytes.Buffer
		require.NoError(t, (&placestream.ChatMessage{
			Text: text, Streamer: streamer, CreatedAt: now.Format(time.RFC3339Nano),
		}).MarshalCBOR(&encoded))
		raw := encoded.Bytes()
		uri := "at://" + streamer + "/place.stream.chat.message/" + rkey
		require.NoError(t, mod.CreateChatMessage(ctx, &model.ChatMessage{
			URI: uri, CID: "cid-" + rkey, RepoDID: streamer, StreamerRepoDID: streamer,
			CreatedAt: now, IndexedAt: &now, ChatMessage: &raw, ReplyToCID: replyToCID,
		}))
		stored, err := mod.GetChatMessage(ctx, uri)
		require.NoError(t, err)
		view, err := stored.ToStreamplaceMessageView()
		require.NoError(t, err)
		return view
	}

	root := addMsg("root", "root message", nil)
	reply := addMsg("reply", "reply message", &root.Cid)
	require.NoError(t, mod.CreatePinnedRecord(ctx, &model.PinnedRecord{
		Uri: "at://" + streamer + "/place.stream.chat.pinnedRecord/pin1", CID: "cid-pin1",
		RepoDID: streamer, PinnedMessage: reply.Uri, PinnedBy: streamer, CreatedAt: now, IndexedAt: &now,
	}))

	local, err := localdb.MakeDB(":memory:")
	require.NoError(t, err)
	localSQL, err := local.(*localdb.LocalDatabase).DB.DB()
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, localSQL.Close()) })
	require.NoError(t, local.CreateSegment(&localdb.Segment{
		ID: "segment", RepoDID: streamer, StartTime: now, Published: true,
		MediaData: &localdb.SegmentMediaData{
			Video: []*localdb.SegmentMediadataVideo{{Codec: "h264", Width: 1280, Height: 720, FPSNum: 30, FPSDen: 1}},
			Audio: []*localdb.SegmentMediadataAudio{{Codec: "opus", Rate: 48000, Channels: 2}},
		},
	}))

	b := bus.NewBus()
	atsync := &atproto.ATProtoSynchronizer{Model: mod}
	api := &StreamplaceAPI{
		CLI:          &config.CLI{BroadcasterHost: "node.test"},
		Model:        mod,
		LocalDB:      local,
		Bus:          b,
		MediaManager: &media.MediaManager{},
		ATSync:       atsync,
	}
	router := httprouter.New()
	router.GET("/websocket/:repoDID", api.HandleWebsocket(ctx))
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)

	checkAuthor := func(t *testing.T, author map[string]any) {
		t.Helper()
		require.Equal(t, streamer, author["did"])
		require.Equal(t, handle, author["handle"])
		require.Equal(t, displayName, author["displayName"])
		require.Equal(t, pronouns, author["pronouns"])
		require.Equal(t, wantAvatar, author["avatar"])
	}

	openWS := func(t *testing.T) (*websocket.Conn, <-chan map[string]any) {
		t.Helper()
		conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/websocket/"+streamer, nil)
		require.NoError(t, err)
		t.Cleanup(func() { _ = conn.Close() })
		frames := make(chan map[string]any, 64)
		go func() {
			for {
				var frame map[string]any
				if err := conn.ReadJSON(&frame); err != nil {
					return
				}
				frames <- frame
			}
		}()
		return conn, frames
	}

	waitFor := func(t *testing.T, frames <-chan map[string]any, match func(map[string]any) bool) map[string]any {
		t.Helper()
		deadline := time.After(3 * time.Second)
		for {
			select {
			case f := <-frames:
				if match(f) {
					return f
				}
			case <-deadline:
				t.Fatal("timed out waiting for expected websocket frame")
			}
		}
	}

	checkSnapshot := func(t *testing.T, frames <-chan map[string]any, wantTexts ...string) {
		t.Helper()
		seen := map[string]bool{}
		wantTotal := 3 + len(wantTexts) // profile + livestream + pin + messages
		deadline := time.After(3 * time.Second)
		for len(seen) < wantTotal {
			select {
			case f := <-frames:
				switch f["$type"] {
				case "app.bsky.actor.defs#profileViewBasic":
					checkAuthor(t, f)
					seen["profile"] = true
				case "place.stream.livestream#livestreamView":
					checkAuthor(t, f["author"].(map[string]any))
					seen["livestream"] = true
				case "place.stream.chat.defs#messageView":
					text := f["record"].(map[string]any)["text"].(string)
					checkAuthor(t, f["author"].(map[string]any))
					if replyTo, ok := f["replyTo"].(map[string]any); ok {
						checkAuthor(t, replyTo["author"].(map[string]any))
					}
					seen["msg:"+text] = true
				case "place.stream.chat.defs#pinnedRecordView":
					msg := f["message"].(map[string]any)
					checkAuthor(t, msg["author"].(map[string]any))
					checkAuthor(t, msg["replyTo"].(map[string]any)["author"].(map[string]any))
					seen["pin"] = true
				}
			case <-deadline:
				t.Fatalf("timed out waiting for snapshot frames; seen=%v", seen)
			}
		}
	}

	// First connection: verify initial snapshot, then live published frame.
	conn1, frames1 := openWS(t)
	checkSnapshot(t, frames1, "root message", "reply message")

	liveMsg := addMsg("live", "live message", &root.Cid)
	atsync.DecorateChatProfiles(ctx, liveMsg)
	b.Publish(streamer, liveMsg)
	gotLive := waitFor(t, frames1, func(f map[string]any) bool {
		if f["$type"] != "place.stream.chat.defs#messageView" {
			return false
		}
		rec, _ := f["record"].(map[string]any)
		return rec["text"] == "live message"
	})
	checkAuthor(t, gotLive["author"].(map[string]any))
	checkAuthor(t, gotLive["replyTo"].(map[string]any)["author"].(map[string]any))
	require.NoError(t, conn1.Close())

	// Reconnect: fresh socket receives the same decorated authors from storage.
	_, frames2 := openWS(t)
	checkSnapshot(t, frames2, "root message", "reply message", "live message")
}
