package spxrpc

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/bluesky-social/indigo/atproto/identity"
	"github.com/bluesky-social/indigo/atproto/syntax"
	"github.com/labstack/echo/v4"
	"stream.place/streamplace/pkg/access"
	"stream.place/streamplace/pkg/log"
	"stream.place/streamplace/pkg/model"
	placestreamtypes "stream.place/streamplace/pkg/placestream"
)

func (s *Server) handlePlaceStreamBroadcastGetBroadcaster(ctx context.Context) (*placestreamtypes.BroadcastGetBroadcaster_Output, error) {
	broadcaster := fmt.Sprintf("did:web:%s", s.cli.BroadcasterHost)
	server := fmt.Sprintf("did:web:%s", s.cli.ServerHost)
	return &placestreamtypes.BroadcastGetBroadcaster_Output{
		Broadcaster: broadcaster,
		Server:      &server,
		Admins:      s.cli.AdminDIDs,
	}, nil
}

func (s *Server) handlePlaceStreamBroadcastGetSyndication(ctx context.Context, repo string) (*placestreamtypes.BroadcastDefs_SyndicationState, error) {
	ident, err := s.syndicationTarget(ctx, repo)
	if err != nil {
		return nil, err
	}
	return s.syndicationState(ctx, ident)
}

func (s *Server) handlePlaceStreamBroadcastSyndicate(ctx context.Context, body *placestreamtypes.BroadcastSyndicate_Input) (*placestreamtypes.BroadcastDefs_SyndicationState, error) {
	ident, err := s.syndicationTarget(ctx, body.Repo)
	if err != nil {
		return nil, err
	}
	did := ident.DID.String()
	if err := s.ensureSyndicationGrant(ctx, did); err != nil {
		return nil, err
	}
	if caller := GetCaller(ctx); caller != nil {
		log.Log(ctx, "admin syndicated repo", "did", did, "admin", caller.DID)
	}
	// Syndication makes the repo a root: this sync backfills it, and the sweep
	// and deepener carry it from here.
	if s.ATSync != nil {
		go func() {
			ctx := context.WithoutCancel(ctx)
			if _, err := s.ATSync.SyncBlueskyRepoCached(ctx, did); err != nil {
				log.Warn(ctx, "failed to sync syndicated repo", "did", did, "err", err)
			}
		}()
	}
	return s.syndicationState(ctx, ident)
}

func (s *Server) ensureSyndicationGrant(ctx context.Context, did string) error {
	if s.cli != nil && s.cli.DisableSyndication {
		return accessRPCError(http.StatusConflict, "SyndicationDisabled", "Remote carriage is disabled by node startup configuration.")
	}
	if s.Access == nil {
		return accessRPCError(http.StatusServiceUnavailable, "Unavailable", "Node access is unavailable.")
	}
	snapshot := s.Access.Snapshot()
	if snapshot.Mode(access.Syndicate).Mode == access.Off {
		return accessRPCError(http.StatusConflict, "SyndicationDisabled", "Remote carriage is off on this node. Enable it in Node access settings before syndicating accounts.")
	}
	now := time.Now()
	var expiredID string
	for _, entry := range snapshot.Entries() {
		if entry.Subject != did || entry.Capability != access.Syndicate {
			continue
		}
		active := entry.ExpiresAt == nil || now.Before(*entry.ExpiresAt)
		if entry.Effect == access.Deny && active {
			return accessRPCError(http.StatusConflict, "SyndicationDenied", "Remote carriage is denied for this account in Node access settings. Remove the denial before syndicating.")
		}
		if entry.Effect == access.Allow && !active && entry.Source == access.Stored {
			expiredID = entry.ID
		}
	}
	if snapshot.HasExplicitAllow(did, access.Syndicate) {
		return nil
	}
	// Replace an expired stored allowance cleanly rather than failing with ErrConflict.
	if expiredID != "" {
		if err := s.Access.Delete(ctx, expiredID); err != nil && !errors.Is(err, access.ErrNotFound) {
			return accessMutationError(err)
		}
	}
	_, err := s.Access.Create(ctx, did, access.Syndicate, access.Allow, "", nil)
	if errors.Is(err, access.ErrConflict) {
		if refreshErr := s.Access.Refresh(ctx); refreshErr != nil {
			return accessMutationError(refreshErr)
		}
		if s.Access.Snapshot().HasExplicitAllow(did, access.Syndicate) {
			return nil
		}
	}
	if err != nil {
		return accessMutationError(err)
	}
	return nil
}

// syndicationTarget authorizes an admin and resolves repo, which is how the
// syndication endpoints verify the account exists.
func (s *Server) syndicationTarget(ctx context.Context, repo string) (*identity.Identity, error) {
	if s.Access != nil {
		if err := s.requireAccessAdministrator(ctx); err != nil {
			return nil, err
		}
	} else {
		caller := GetCaller(ctx)
		if caller == nil || caller.DID == "" {
			return nil, echo.NewHTTPError(http.StatusUnauthorized, "oauth session not found")
		}
		if !s.isAdminDID(caller.DID) {
			return nil, echo.NewHTTPError(http.StatusUnauthorized, "Unauthorized")
		}
	}
	id, err := syntax.ParseAtIdentifier(repo)
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "InvalidRequest").WithInternal(err)
	}
	if s.identityDirectory == nil {
		return nil, accessRPCError(http.StatusServiceUnavailable, "Unavailable", "Identity directory is unavailable.")
	}
	ident, err := s.identityDirectory().Lookup(ctx, *id)
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusNotFound, "RepoNotFound").WithInternal(err)
	}
	return ident, nil
}

func (s *Server) syndicationState(ctx context.Context, ident *identity.Identity) (*placestreamtypes.BroadcastDefs_SyndicationState, error) {
	did := ident.DID.String()
	var syncing, syndicated bool
	if s.ATSync != nil {
		var err error
		syncing, syndicated, err = s.ATSync.SyncState(ctx, did)
		if err != nil {
			return nil, fmt.Errorf("failed to get sync state for %s: %w", did, err)
		}
	}
	if s.cli != nil && s.cli.DisableSyndication {
		syndicated = false
	} else if s.Access != nil {
		syndicated = s.Access.Check(did, access.Syndicate).Allowed
	} else if s.ATSync == nil && s.cli != nil {
		syndicated = s.cli.ShouldSyndicate(did)
	}
	out := &placestreamtypes.BroadcastDefs_SyndicationState{Did: did, Syncing: syncing, Syndicated: syndicated}
	if handle := ident.Handle.String(); model.IsUsableHandle(handle) {
		out.Handle = &handle
	}
	return out, nil
}
