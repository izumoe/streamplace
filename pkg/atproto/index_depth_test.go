package atproto

import (
	"bytes"
	"context"
	"testing"
	"time"

	indigoatproto "github.com/bluesky-social/indigo/api/atproto"
	"github.com/bluesky-social/indigo/repo"
	glex "github.com/streamplace/glex/runtime"
	"github.com/streamplace/oatproxy/pkg/oatproxy"
	"github.com/stretchr/testify/require"
	"stream.place/streamplace/pkg/access"
	"stream.place/streamplace/pkg/accessctl"
	"stream.place/streamplace/pkg/comatproto"
	"stream.place/streamplace/pkg/config"
	"stream.place/streamplace/pkg/devenv"
	"stream.place/streamplace/pkg/model"
	"stream.place/streamplace/pkg/placestream"
	"stream.place/streamplace/pkg/statedb"
)

func indexingSession(did, handle string) *oatproxy.OAuthSession {
	expires := time.Now().UTC().Add(time.Hour)
	return &oatproxy.OAuthSession{
		DID: did, Handle: handle, DownstreamDPoPJKT: "jkt-" + did,
		DownstreamAccessToken: "local", UpstreamAccessToken: "station",
		UpstreamAccessTokenExp: &expires, UpstreamRefreshToken: "refresh",
	}
}

// liveCommit is the firehose #commit that created the record at path.
func liveCommit(t *testing.T, ctx context.Context, acct *devenv.DevEnvAccount, path string) *indigoatproto.SyncSubscribeRepos_Commit {
	t.Helper()
	blocks, err := comatproto.SyncGetRepo(ctx, acct.XRPC, acct.DID, "")
	require.NoError(t, err)
	car, err := repo.ReadRepoFromCar(ctx, bytes.NewReader(blocks))
	require.NoError(t, err)
	recordCID, _, err := car.GetRecordBytes(ctx, path)
	require.NoError(t, err)
	wire := &comatproto.SyncSubscribeRepos_Commit{
		Repo: acct.DID, Blocks: blocks, Rev: car.SignedCommit().Rev,
		Commit: glex.Link(recordCID), Time: time.Now().UTC().Format(time.RFC3339),
		Ops: []comatproto.SyncSubscribeRepos_RepoOp{{
			Action: "create", Path: path, Cid: glex.Link(recordCID),
		}},
	}
	var buf bytes.Buffer
	require.NoError(t, wire.MarshalCBOR(&buf))
	var evt indigoatproto.SyncSubscribeRepos_Commit
	require.NoError(t, evt.UnmarshalCBOR(bytes.NewReader(buf.Bytes())))
	return &evt
}

// With --index-depth 1 a login backfills the user and the accounts their
// records reference, but no further. Accounts past the cap still have their
// live firehose events indexed, and a live chat in a root's stream brings its
// author into range.
func TestJITIndexingStopsFanOutAtDepth(t *testing.T) {
	dev := devenv.WithDevEnv(t)
	ctx := t.Context()
	atsync, mod := backfillTestSynchronizer(t, dev)
	atsync.CLI.IndexDepth = 1
	ctl, err := accessctl.New(ctx, access.Bootstrap{
		Authority: atsync.CLI.ServerDID(),
		Modes:     map[access.Capability]access.Mode{access.Syndicate: access.Allowlist},
	}, atsync.StatefulDB, atsync.Bus)
	require.NoError(t, err)
	atsync.Access = ctl
	root, streamer, chatter, visitor := dev.CreateAccount(t), dev.CreateAccount(t), dev.CreateAccount(t), dev.CreateAccount(t)
	createBackfillRecord(t, root, "place.stream.chat.message", "", chatMessageRecord(streamer.DID, "root in streamer's chat"))
	createBackfillRecord(t, streamer, "place.stream.chat.message", "", chatMessageRecord(chatter.DID, "streamer in chatter's chat"))
	chatterPath := createBackfillRecord(t, chatter, "place.stream.chat.message", "", chatMessageRecord(streamer.DID, "live from depth 2"))
	visitorPath := createBackfillRecord(t, visitor, "place.stream.chat.message", "", chatMessageRecord(root.DID, "live in root's chat"))

	session := indexingSession(root.DID, root.Handle)
	require.NoError(t, atsync.StatefulDB.CreateOAuthSession(session.DownstreamDPoPJKT, session))
	_, err = atsync.SyncBlueskyRepoCached(ctx, root.DID)
	require.NoError(t, err)

	depthOf := func(did string) *int {
		row, err := atsync.StatefulDB.GetRepo(did)
		require.NoError(t, err)
		if row == nil {
			return nil
		}
		return row.Depth
	}
	require.Eventually(t, func() bool {
		r, err := mod.GetRepo(streamer.DID)
		return err == nil && r != nil && r.Version != ""
	}, 30*time.Second, 50*time.Millisecond, "the streamer root chatted with is one hop out and is backfilled")
	require.Equal(t, 1, *depthOf(streamer.DID))

	// The streamer's walk met the chatter at depth 2: a row to show live
	// events against, but no backfill and no place in the sweep.
	require.Eventually(t, func() bool {
		r, err := mod.GetRepo(chatter.DID)
		return err == nil && r != nil
	}, 30*time.Second, 50*time.Millisecond)
	row, err := mod.GetRepo(chatter.DID)
	require.NoError(t, err)
	require.Empty(t, row.Version, "past the cap: never backfilled")
	require.Nil(t, depthOf(chatter.DID))

	atsync.handleCommitEventOps(ctx, liveCommit(t, ctx, chatter, chatterPath))
	messages, err := mod.MostRecentChatMessages(ctx, streamer.DID, time.Time{})
	require.NoError(t, err)
	var texts []string
	for _, m := range messages {
		texts = append(texts, m.Record.Val.(*placestream.ChatMessage).Text)
	}
	require.Contains(t, texts, "live from depth 2", "past the cap, live events are still indexed")
	row, err = mod.GetRepo(chatter.DID)
	require.NoError(t, err)
	require.Empty(t, row.Version)

	atsync.handleCommitEventOps(ctx, liveCommit(t, ctx, visitor, visitorPath))
	row, err = mod.GetRepo(visitor.DID)
	require.NoError(t, err)
	require.NotEmpty(t, row.Version, "chatting in a root's stream is one hop out")
	require.Equal(t, 1, *depthOf(visitor.DID))

	// A page view backfills the account it names but neither keeps it in the
	// sweep nor follows its references, which leaves the Syndicate button work.
	viewed, ref := dev.CreateAccount(t), dev.CreateAccount(t)
	createBackfillRecord(t, viewed, "place.stream.chat.message", "", chatMessageRecord(ref.DID, "viewed in ref's chat"))
	page, err := atsync.SyncBlueskyRepoCached(ctx, viewed.DID)
	require.NoError(t, err)
	require.NotEmpty(t, page.Version)
	syncing, _, err := atsync.SyncState(ctx, viewed.DID)
	require.NoError(t, err)
	require.False(t, syncing)

	// A completed login whose first sync never ran has no state row yet.
	unsynced := dev.CreateAccount(t)
	pending := indexingSession(unsynced.DID, unsynced.Handle)
	require.NoError(t, atsync.StatefulDB.CreateOAuthSession(pending.DownstreamDPoPJKT, pending))

	candidates, err := atsync.sweepCandidates(ctx)
	require.NoError(t, err)
	require.ElementsMatch(t, []string{root.DID, streamer.DID, visitor.DID, unsynced.DID}, candidates)

	// Syndicating via access.Syndicate makes the viewed account a root: it is
	// re-walked, so the account it referenced comes into range and is backfilled too.
	_, err = ctl.Create(ctx, viewed.DID, access.Syndicate, access.Allow, "", nil)
	require.NoError(t, err)
	_, err = atsync.SyncBlueskyRepoCached(ctx, viewed.DID)
	require.NoError(t, err)
	syncing, syndicated, err := atsync.SyncState(ctx, viewed.DID)
	require.NoError(t, err)
	require.True(t, syncing)
	require.True(t, syndicated)
	require.Eventually(t, func() bool {
		r, err := mod.GetRepo(ref.DID)
		return err == nil && r != nil && r.Version != ""
	}, 30*time.Second, 50*time.Millisecond, "the syndicated account's references are one hop out")
	require.Equal(t, 1, *depthOf(ref.DID))
	candidates, err = atsync.sweepCandidates(ctx)
	require.NoError(t, err)
	require.Subset(t, candidates, []string{viewed.DID, ref.DID})
}

// A walk can find its own repo closer to a root than it was met at: the walk
// is already running, so the closer depth is recorded and its references are
// walked again once it finishes.
func TestJITIndexingRewalksRepoFoundCloserMidWalk(t *testing.T) {
	dev := devenv.WithDevEnv(t)
	ctx := t.Context()
	atsync, mod := backfillTestSynchronizer(t, dev)
	atsync.CLI.IndexDepth = 2
	root, streamer, mid, far := dev.CreateAccount(t), dev.CreateAccount(t), dev.CreateAccount(t), dev.CreateAccount(t)
	createBackfillRecord(t, root, "place.stream.chat.message", "", chatMessageRecord(streamer.DID, "root in streamer's chat"))
	createBackfillRecord(t, streamer, "place.stream.chat.message", "", chatMessageRecord(mid.DID, "streamer in mid's chat"))
	// Walked in rkey order: far is met at depth 3 before mid is found at depth 1.
	createBackfillRecord(t, mid, "place.stream.chat.message", "", chatMessageRecord(far.DID, "mid in far's chat"))
	createBackfillRecord(t, mid, "place.stream.chat.message", "", chatMessageRecord(root.DID, "mid in root's chat"))

	session := indexingSession(root.DID, root.Handle)
	require.NoError(t, atsync.StatefulDB.CreateOAuthSession(session.DownstreamDPoPJKT, session))
	_, err := atsync.SyncBlueskyRepoCached(ctx, root.DID)
	require.NoError(t, err)

	require.Eventually(t, func() bool {
		r, err := mod.GetRepo(far.DID)
		return err == nil && r != nil && r.Version != ""
	}, 30*time.Second, 50*time.Millisecond, "far is two hops out once mid is known to be one")
	row, err := atsync.StatefulDB.GetRepo(mid.DID)
	require.NoError(t, err)
	require.Equal(t, 1, *row.Depth)
}

func TestJITDepthKnownAndRewalkBounds(t *testing.T) {
	ctx := context.Background()
	cli := &config.CLI{
		BroadcasterHost: "example.com",
		DBURL:           ":memory:",
		DataDir:         t.TempDir(),
		IndexDepth:      2,
	}
	mod, err := model.MakeDB(":memory:")
	require.NoError(t, err)
	state, err := statedb.MakeDB(ctx, cli, nil, mod)
	require.NoError(t, err)
	atsync := &ATProtoSynchronizer{
		CLI:        cli,
		Model:      mod,
		StatefulDB: state,
	}

	const did = "did:plc:rewalktest123456"
	one := 1
	require.NoError(t, state.AddRepo(did, &one))
	known, stored, err := atsync.knownDepth(ctx, did)
	require.NoError(t, err)
	require.Equal(t, 1, known)
	require.Equal(t, 1, stored)

	// Shrinking depth from 1 -> 0 with --index-depth=2 still exposes deeper hops (depth 1 -> 2),
	// whereas stored=0 requires no further shrinking.
	require.True(t, atsync.withinIndexDepth(nextDepth(0)))
	zero := 0
	require.NoError(t, state.AddRepo(did, &zero))
	known, stored, err = atsync.knownDepth(ctx, did)
	require.NoError(t, err)
	require.Equal(t, 0, known)
	require.Equal(t, 0, stored)

	// markForRewalk stops immediately when its context is cancelled.
	cctx, cancel := context.WithCancel(ctx)
	cancel()
	require.ErrorIs(t, atsync.markForRewalk(cctx, did), context.Canceled)
}

func TestJITAccessSyndicateRootsAndOpenMode(t *testing.T) {
	ctx := context.Background()
	cli := &config.CLI{
		BroadcasterHost: "example.com",
		DBURL:           ":memory:",
		DataDir:         t.TempDir(),
		IndexDepth:      1,
	}
	mod, err := model.MakeDB(":memory:")
	require.NoError(t, err)
	state, err := statedb.MakeDB(ctx, cli, nil, mod)
	require.NoError(t, err)
	ctl, err := accessctl.New(ctx, access.Bootstrap{
		Authority: cli.ServerDID(),
		Modes:     map[access.Capability]access.Mode{access.Syndicate: access.Off},
	}, state, nil)
	require.NoError(t, err)
	atsync := &ATProtoSynchronizer{
		Access:     ctl,
		CLI:        cli,
		Model:      mod,
		StatefulDB: state,
	}

	const (
		alice  = "did:plc:syndicatedalice"
		random = "did:plc:randomstreamer"
	)
	_, err = ctl.Create(ctx, alice, access.Syndicate, access.Allow, "", nil)
	require.NoError(t, err)

	// Mode off suppresses even explicit allow grants.
	known, stored, err := atsync.knownDepth(ctx, alice)
	require.NoError(t, err)
	require.Equal(t, unknownDepth, known)
	require.Equal(t, unknownDepth, stored)
	syncing, syndicated, err := atsync.SyncState(ctx, alice)
	require.NoError(t, err)
	require.False(t, syncing)
	require.False(t, syndicated)
	candidates, err := atsync.sweepCandidates(ctx)
	require.NoError(t, err)
	require.NotContains(t, candidates, alice)

	// Allowlist makes explicit grants depth-0 roots even without a statedb.Repo row.
	allowlist := access.Allowlist
	require.NoError(t, ctl.SetMode(ctx, access.Syndicate, &allowlist, ctl.Snapshot().Revision()))
	known, stored, err = atsync.knownDepth(ctx, alice)
	require.NoError(t, err)
	require.Equal(t, 0, known)
	require.Equal(t, unknownDepth, stored)
	require.True(t, atsync.inIndexDepth(statedb.Repo{DID: alice}, map[string]bool{}))
	syncing, syndicated, err = atsync.SyncState(ctx, alice)
	require.NoError(t, err)
	require.True(t, syncing)
	require.True(t, syndicated)
	candidates, err = atsync.sweepCandidates(ctx)
	require.NoError(t, err)
	require.Contains(t, candidates, alice)

	// Explicit denial withdraws root status and syndication.
	denial, err := ctl.Create(ctx, alice, access.Syndicate, access.Deny, "paused", nil)
	require.NoError(t, err)
	known, _, err = atsync.knownDepth(ctx, alice)
	require.NoError(t, err)
	require.Equal(t, unknownDepth, known)
	syncing, syndicated, err = atsync.SyncState(ctx, alice)
	require.NoError(t, err)
	require.False(t, syncing)
	require.False(t, syndicated)
	candidates, err = atsync.sweepCandidates(ctx)
	require.NoError(t, err)
	require.NotContains(t, candidates, alice)
	require.NoError(t, ctl.Delete(ctx, denial.ID))

	// Open mode syndicates everyone without making ungranted accounts depth-0 backfill roots.
	open := access.Open
	require.NoError(t, ctl.SetMode(ctx, access.Syndicate, &open, ctl.Snapshot().Revision()))
	syncing, syndicated, err = atsync.SyncState(ctx, random)
	require.NoError(t, err)
	require.False(t, syncing)
	require.True(t, syndicated)
	known, _, err = atsync.knownDepth(ctx, random)
	require.NoError(t, err)
	require.Equal(t, unknownDepth, known)
	candidates, err = atsync.sweepCandidates(ctx)
	require.NoError(t, err)
	require.Contains(t, candidates, alice)
	require.NotContains(t, candidates, random)
}
