package cmd

import (
	"testing"

	"github.com/stretchr/testify/require"
	"stream.place/streamplace/pkg/config"
)

// TestValidateConfigCommandRuns runs the command for real: a clean
// configuration passes without opening anything, and a bad flag combination
// fails with the same error a starting node would die on — including a bad
// run AFTER a good one, which pins that every run validates its own flags
// rather than skipping after a previous success.
func TestValidateConfigCommandRuns(t *testing.T) {
	cmd := makeValidateConfigCommand(&config.BuildFlags{Version: "test"})
	err := cmd.Run(t.Context(), []string{"validate-config", "--data-dir", t.TempDir()})
	require.NoError(t, err)

	err = cmd.Run(t.Context(), []string{"validate-config", "--data-dir", t.TempDir(),
		"--transcoder-url", "http://127.0.0.1:8935/transcode"})
	require.NoError(t, err)

	err = cmd.Run(t.Context(), []string{"validate-config", "--data-dir", t.TempDir(),
		"--bunny-token-auth-key", "k"})
	require.Error(t, err)
	require.Contains(t, err.Error(), "--vod-cdn-provider=bunny")
}
