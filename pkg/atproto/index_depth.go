package atproto

import (
	"context"
	"fmt"
	"math"
	"slices"
	"time"

	"stream.place/streamplace/pkg/access"
	"stream.place/streamplace/pkg/log"
	"stream.place/streamplace/pkg/statedb"
)

// --index-depth caps how far a JIT node's backfills fan out. Depth 0 is a root
// (own, syndicated or logged-in account); a repo met through a depth-d repo is
// at d+1. Repos past the cap get only their live firehose events indexed.

// unknownDepth is a repo with no known path to a root, e.g. one met on the
// firehose.
const unknownDepth = math.MaxInt

// requestDepth is how an explicit request (a page view, an API call) serves
// the account it names: backfilled like a hop out, but neither recorded nor
// fanned out from, so the sweep and deepener never take it on.
const requestDepth = 1

type indexDepthKey struct{}

// withIndexDepth makes depth the evidence for any repo synced under ctx.
func withIndexDepth(ctx context.Context, depth int) context.Context {
	return context.WithValue(ctx, indexDepthKey{}, depth)
}

// depthEvidence is ctx's evidence, if ctx comes from a record or a sweep
// rather than a request.
func depthEvidence(ctx context.Context) (int, bool) {
	d, ok := ctx.Value(indexDepthKey{}).(int)
	return d, ok
}

func nextDepth(d int) int {
	if d == unknownDepth {
		return d
	}
	return d + 1
}

func depthPtr(d int) *int {
	if d == unknownDepth {
		return nil
	}
	return &d
}

// jitIndexing reports whether --index-depth caps backfills. Without it no depth
// is computed or recorded, so an unlimited node pays nothing for this.
func (atsync *ATProtoSynchronizer) jitIndexing() bool {
	return atsync.CLI != nil && atsync.CLI.IndexDepth > 0
}

func (atsync *ATProtoSynchronizer) withinIndexDepth(depth int) bool {
	return !atsync.jitIndexing() || depth <= atsync.CLI.IndexDepth
}

type accessSnapshotter interface {
	Snapshot() *access.Snapshot
}

func (atsync *ATProtoSynchronizer) syndicationDisabled() bool {
	return atsync.CLI != nil && atsync.CLI.DisableSyndication
}

func (atsync *ATProtoSynchronizer) accessSnapshot() *access.Snapshot {
	if atsync.Access != nil {
		if provider, ok := atsync.Access.(accessSnapshotter); ok {
			if snap := provider.Snapshot(); snap != nil {
				return snap
			}
		}
	}
	if atsync.CLI != nil {
		if bootstrap, err := atsync.CLI.AccessBootstrap(); err == nil {
			if snap, err := access.NewSnapshot(bootstrap, 0, nil, nil); err == nil {
				return snap
			}
		}
	}
	return nil
}

// isNamedRoot reports whether did is one of this node's own accounts or has an
// explicit access.Syndicate allowance (open mode / "*" rebroadcasts everyone
// without indexing everyone).
func (atsync *ATProtoSynchronizer) isNamedRoot(did string) bool {
	if did == "" {
		return false
	}
	if atsync.CLI != nil && (did == atsync.CLI.ServerDID() || did == atsync.CLI.BroadcasterDID()) {
		return true
	}
	if atsync.syndicationDisabled() {
		return false
	}
	if snap := atsync.accessSnapshot(); snap != nil {
		return snap.HasExplicitAllow(did, access.Syndicate)
	}
	return atsync.CLI != nil && did != "*" && slices.Contains(atsync.CLI.Syndicate, did)
}

func (atsync *ATProtoSynchronizer) isSyndicated(did string) bool {
	if did == "" || atsync.syndicationDisabled() {
		return false
	}
	if atsync.Access != nil {
		return atsync.Access.Check(did, access.Syndicate).Allowed
	}
	return atsync.CLI != nil && atsync.CLI.ShouldSyndicate(did)
}

func (atsync *ATProtoSynchronizer) explicitSyndicatedRoots() []string {
	if atsync.syndicationDisabled() {
		return nil
	}
	if snap := atsync.accessSnapshot(); snap != nil {
		return snap.ExplicitAllows(access.Syndicate)
	}
	return nil
}

// inIndexDepth reports whether a JIT node backfills a tracked repo, given the
// set of root DIDs (logged-in sessions and explicit syndication allowances).
func (atsync *ATProtoSynchronizer) inIndexDepth(repo statedb.Repo, roots map[string]bool) bool {
	if roots[repo.DID] || atsync.isNamedRoot(repo.DID) {
		return true
	}
	return repo.Depth != nil && *repo.Depth <= atsync.CLI.IndexDepth
}

// knownDepth is did's distance from a root ignoring ctx, and the depth stored
// for it, which a root's status can undercut.
func (atsync *ATProtoSynchronizer) knownDepth(ctx context.Context, did string) (known, stored int, err error) {
	row, err := atsync.StatefulDB.GetRepo(did)
	if err != nil {
		return 0, 0, err
	}
	stored = unknownDepth
	if row != nil && row.Depth != nil {
		stored = *row.Depth
	}
	if stored == 0 || atsync.isNamedRoot(did) {
		return 0, stored, nil
	}
	session, err := atsync.StatefulDB.IndexingDID(ctx, did)
	if err != nil {
		return 0, 0, err
	}
	if session != "" {
		return 0, stored, nil
	}
	return stored, stored, nil
}

// indexDepth is how far did is from a root counting ctx's evidence, and the
// part of that worth recording: a request's evidence is served, not kept.
func (atsync *ATProtoSynchronizer) indexDepth(ctx context.Context, did string) (serve, record int, err error) {
	known, _, err := atsync.knownDepth(ctx, did)
	if err != nil {
		return 0, 0, err
	}
	if d, ok := depthEvidence(ctx); ok {
		return min(known, d), min(known, d), nil
	}
	return min(known, requestDepth), known, nil
}

// viaNeighbor is ctx for syncing a repo one hop from neighbor: a chatter and
// the streamer whose chat they write in, an origin and its streamer.
func (atsync *ATProtoSynchronizer) viaNeighbor(ctx context.Context, neighbor string) (context.Context, error) {
	if !atsync.jitIndexing() {
		return ctx, nil
	}
	depth, _, err := atsync.knownDepth(ctx, neighbor)
	if err != nil {
		return nil, err
	}
	next := nextDepth(depth)
	if d, ok := depthEvidence(ctx); ok {
		next = min(next, d)
	}
	return withIndexDepth(ctx, next), nil
}

// noteDepth records a closer path to a repo that is synced or being synced, so
// a repo first met past the cap (or before JIT mode) joins the sweep once it
// is in context. If its references were met out of range and now are not, it
// is walked again once any walk running on it has finished.
func (atsync *ATProtoSynchronizer) noteDepth(ctx context.Context, did string) error {
	if !atsync.jitIndexing() {
		return nil
	}
	depth, stored, err := atsync.knownDepth(ctx, did)
	if err != nil {
		return err
	}
	if d, ok := depthEvidence(ctx); ok {
		depth = min(depth, d)
	}
	if depth >= stored || !atsync.withinIndexDepth(depth) {
		return nil
	}
	if err := atsync.StatefulDB.AddRepo(did, &depth); err != nil {
		return err
	}
	if !atsync.withinIndexDepth(nextDepth(depth)) {
		return nil
	}
	go atsync.rewalk(markWalking(context.WithoutCancel(ctx), ""), did)
	return nil
}

// rewalk walks did's recent window again at its recorded depth. The per-DID
// lock makes it wait out a walk already running on did.
func (atsync *ATProtoSynchronizer) rewalk(ctx context.Context, did string) {
	lock := handleLocks.GetLock(did)
	lock.Lock()
	err := atsync.markForRewalk(ctx, did)
	lock.Unlock()
	if err == nil {
		_, err = atsync.SyncBlueskyRepoCached(withIndexDepth(ctx, unknownDepth), did)
	}
	if err != nil {
		log.Warn(ctx, "failed to re-walk repo at its new index depth", "did", did, "err", err)
	}
}

// markForRewalk wedges did for repair, retrying while firehose commits move its
// version, so the next cached sync walks it. A repo already wedged needs nothing.
func (atsync *ATProtoSynchronizer) markForRewalk(ctx context.Context, did string) error {
	const maxRetries = 10
	for i := range maxRetries {
		if err := ctx.Err(); err != nil {
			return err
		}
		repo, err := atsync.Model.GetRepo(did)
		if err != nil || repo == nil || repo.Version == "" {
			return err
		}
		marked, err := atsync.Model.MarkRepoForRepair(ctx, did, repo.Version)
		if err != nil || marked {
			return err
		}
		if i+1 < maxRetries {
			timer := time.NewTimer(10 * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return ctx.Err()
			case <-timer.C:
			}
		}
	}
	return fmt.Errorf("markForRewalk exceeded %d retries for %s", maxRetries, did)
}

// SyncState reports whether this node backfills did, and whether it is permitted
// to syndicate did.
func (atsync *ATProtoSynchronizer) SyncState(ctx context.Context, did string) (syncing, syndicated bool, err error) {
	row, err := atsync.StatefulDB.GetRepo(did)
	if err != nil {
		return false, false, err
	}
	syndicated = atsync.isSyndicated(did)
	if !atsync.jitIndexing() {
		return row != nil || atsync.isNamedRoot(did), syndicated, nil
	}
	depth, _, err := atsync.knownDepth(ctx, did)
	if err != nil {
		return false, false, err
	}
	return atsync.withinIndexDepth(depth), syndicated, nil
}
