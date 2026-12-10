package cmd

import (
	"testing"

	"github.com/stretchr/testify/require"
	"stream.place/streamplace/pkg/config"
)

// TestSyncCommandRuns runs the command for real against empty databases: it
// opens the index and the state database, sweeps the zero repos in them, and
// exits successfully. No HTTP server is started and no network is touched,
// which is the point of the command.
func TestSyncCommandRuns(t *testing.T) {
	cmd := makeSyncCommand(&config.BuildFlags{Version: "test"})
	err := cmd.Run(t.Context(), []string{"sync", "--data-dir", t.TempDir(), "--db-url", ":memory:"})
	require.NoError(t, err)
}
