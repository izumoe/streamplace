package access

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestCapabilityDecisions(t *testing.T) {
	now := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	const alice = "did:plc:alice"
	config := Bootstrap{
		Authority: "did:web:node.example",
		Modes:     map[Capability]Mode{Admin: Allowlist, Viewer: Open, Chat: Open, Streamer: Allowlist, Syndicate: Off, VOD: Allowlist},
		Entries:   []Entry{{Subject: alice, Capability: Admin, Effect: Allow, Source: Configuration}},
	}
	policy, err := NewSnapshot(config, 1, nil, nil)
	require.NoError(t, err)
	require.True(t, policy.CheckAt(alice, Admin, now).Allowed)
	require.False(t, policy.CheckAt(alice, Streamer, now).Allowed, "administration does not grant publishing")
	require.True(t, policy.CheckAt("", Viewer, now).Allowed)
	require.True(t, policy.CheckAt("did:key:zTest", Viewer, now).Allowed, "public viewing cannot depend on an identity grant")
	require.False(t, policy.CheckAt("", Chat, now).Allowed, "chat still needs an identified author")
	require.False(t, policy.CheckAt(alice, Capability("unknown"), now).Allowed)
	require.False(t, policy.CheckAt(alice, Syndicate, now).Allowed)

	grant := Entry{ID: "grant", Subject: alice, Capability: Chat, Effect: Allow, Source: Stored}
	ban := Entry{ID: "ban", Subject: alice, Capability: Chat, Effect: Deny, Source: Stored}
	config.Modes[Chat] = Allowlist
	policy, err = NewSnapshot(config, 2, []Entry{grant, ban}, nil)
	require.NoError(t, err)
	require.False(t, policy.CheckAt(alice, Chat, now).Allowed)
	policy, err = NewSnapshot(config, 3, []Entry{grant}, nil)
	require.NoError(t, err)
	require.True(t, policy.CheckAt(alice, Chat, now).Allowed, "unban retains the independent allowance")
	policy, err = NewSnapshot(config, 4, nil, nil)
	require.NoError(t, err)
	require.False(t, policy.CheckAt(alice, Chat, now).Allowed, "unban does not invent an allowance")
}

func TestRestrictionExpiryAndConfiguration(t *testing.T) {
	now := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	expires := now.Add(time.Minute)
	const alice = "did:plc:alice"
	config := Bootstrap{Authority: "did:web:node.example", Modes: map[Capability]Mode{Streamer: Open}, Entries: []Entry{{Subject: alice, Capability: Streamer, Effect: Allow, Source: Configuration}}}
	policy, err := NewSnapshot(config, 1, []Entry{{Subject: alice, Capability: Streamer, Effect: Deny, ExpiresAt: &expires, Source: Stored}}, nil)
	require.NoError(t, err)
	require.False(t, policy.CheckAt(alice, Streamer, now).Allowed, "deny wins over open mode and a configured grant")
	require.True(t, policy.CheckAt(alice, Streamer, expires).Allowed, "expiry is exclusive")
	require.False(t, policy.CheckAt("did:key:zSynthetic", Streamer, expires).Allowed, "open mode does not admit test identities")
	config.Modes[Streamer] = Off
	policy, err = NewSnapshot(config, 2, nil, nil)
	require.NoError(t, err)
	require.False(t, policy.CheckAt(alice, Streamer, now).Allowed, "off wins over an explicit grant")
}

func TestSnapshotOwnsItsInputs(t *testing.T) {
	config := Bootstrap{Authority: "did:web:node.example", Modes: map[Capability]Mode{Streamer: Allowlist}}
	entries := []Entry{{Subject: "did:plc:alice", Capability: Streamer, Effect: Allow, Source: Stored}}
	policy, err := NewSnapshot(config, 3, entries, nil)
	require.NoError(t, err)
	config.Modes[Streamer] = Open
	entries[0].Effect = Deny
	require.True(t, policy.Check("did:plc:alice", Streamer).Allowed)
	require.False(t, policy.Check("did:plc:bob", Streamer).Allowed)
	listed := policy.Entries()
	listed[0].Effect = Deny
	require.True(t, policy.Check("did:plc:alice", Streamer).Allowed)
}

func TestRejectUnsupportedAndMalformedPolicy(t *testing.T) {
	for _, config := range []Bootstrap{
		{Authority: "did:web:node.example", Modes: map[Capability]Mode{Viewer: Allowlist}},
		{Authority: "did:web:node.example", Modes: map[Capability]Mode{Admin: Open}},
		{Authority: "did:web:node.example", Modes: map[Capability]Mode{Capability("unknown"): Open}},
		{Authority: "did:web:node.example", Entries: []Entry{{Subject: "alice.example", Capability: Chat, Effect: Deny}}},
	} {
		_, err := NewSnapshot(config, 0, nil, nil)
		require.Error(t, err)
	}
	for _, entry := range []Entry{
		{Subject: "did:plc:alice", Capability: Viewer, Effect: Deny},
		{Subject: "did:plc:alice", Capability: Admin, Effect: Allow},
		{Subject: "did:plc:alice", Capability: Capability("unknown"), Effect: Allow},
	} {
		require.Error(t, ValidateMutation(entry))
	}
	require.NoError(t, ValidateMutation(Entry{Subject: "did:plc:alice", Capability: Chat, Effect: Deny}))
}

func TestStoredModesOverrideDefaultsWithoutSharingInputs(t *testing.T) {
	defaults := Bootstrap{Authority: "did:web:node.example", Modes: map[Capability]Mode{Streamer: Allowlist}}
	stored := map[Capability]Mode{Streamer: Open}
	policy, err := NewSnapshot(defaults, 7, nil, stored)
	require.NoError(t, err)
	require.True(t, policy.Check("did:plc:alice", Streamer).Allowed)
	require.False(t, policy.Check("did:plc:alice", VOD).Allowed, "publishing does not grant recording or uploads")
	require.Equal(t, ModeSetting{Mode: Open, DefaultMode: Allowlist, Source: Stored}, policy.Mode(Streamer))
	require.Equal(t, ModeSetting{Mode: Open, DefaultMode: Open, Source: Configuration}, policy.Mode(Viewer))
	stored[Streamer] = Off
	require.True(t, policy.Check("did:plc:alice", Streamer).Allowed, "snapshots own stored mode data")
	for _, overrides := range []map[Capability]Mode{
		{Admin: Allowlist}, {Viewer: Open}, {Capability("unknown"): Open}, {Streamer: Mode("invalid")},
	} {
		_, err := NewSnapshot(defaults, 8, nil, overrides)
		require.ErrorIs(t, err, ErrInvalid)
	}
}

func TestStoredEntriesSupportEditableCapabilities(t *testing.T) {
	for _, capability := range []Capability{Streamer, Chat, Syndicate, VOD} {
		for _, effect := range []Effect{Allow, Deny} {
			entry := Entry{Subject: "did:plc:alice", Capability: capability, Effect: effect}
			require.NoError(t, ValidateMutation(entry))
			policy, err := NewSnapshot(Bootstrap{Modes: map[Capability]Mode{capability: Allowlist}}, 1, []Entry{entry}, nil)
			require.NoError(t, err)
			require.Equal(t, effect == Allow, policy.Check(entry.Subject, capability).Allowed)
		}
	}
}

func TestExplicitAllowsDistinguishesGrantsFromOpenModeAndRestrictions(t *testing.T) {
	now := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	expires := now.Add(time.Minute)
	const (
		alice   = "did:plc:alice"
		bob     = "did:plc:bob"
		charlie = "did:plc:charlie"
	)
	entries := []Entry{
		{Subject: alice, Capability: Syndicate, Effect: Allow, Source: Stored},
		{Subject: bob, Capability: Syndicate, Effect: Allow, Source: Stored, ExpiresAt: &expires},
	}

	openPolicy, err := NewSnapshot(Bootstrap{Authority: "did:web:node.example", Modes: map[Capability]Mode{Syndicate: Open}}, 1, entries, nil)
	require.NoError(t, err)
	require.True(t, openPolicy.CheckAt(charlie, Syndicate, now).Allowed)
	require.False(t, openPolicy.HasExplicitAllowAt(charlie, Syndicate, now))
	require.True(t, openPolicy.HasExplicitAllowAt(alice, Syndicate, now))
	require.Equal(t, []string{alice, bob}, openPolicy.ExplicitAllowsAt(Syndicate, now))
	require.Equal(t, []string{alice}, openPolicy.ExplicitAllowsAt(Syndicate, expires))
	require.False(t, openPolicy.HasExplicitAllowAt(bob, Syndicate, expires))

	deniedPolicy, err := NewSnapshot(Bootstrap{Authority: "did:web:node.example", Modes: map[Capability]Mode{Syndicate: Allowlist}}, 2,
		append(entries, Entry{Subject: alice, Capability: Syndicate, Effect: Deny, Source: Stored}), nil)
	require.NoError(t, err)
	require.False(t, deniedPolicy.HasExplicitAllowAt(alice, Syndicate, now))
	require.Equal(t, []string{bob}, deniedPolicy.ExplicitAllowsAt(Syndicate, now))

	offPolicy, err := NewSnapshot(Bootstrap{Authority: "did:web:node.example", Modes: map[Capability]Mode{Syndicate: Off}}, 3, entries, nil)
	require.NoError(t, err)
	require.False(t, offPolicy.HasExplicitAllowAt(alice, Syndicate, now))
	require.Empty(t, offPolicy.ExplicitAllowsAt(Syndicate, now))
}
