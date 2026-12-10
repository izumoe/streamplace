package config

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
	urfavecli "github.com/urfave/cli/v3"
)

// flagRun builds a command the way `streamplace sync` is built -- the command
// an operator uses to warm an index -- and runs it with the given arguments,
// handing back the CLI the flags landed in.
func flagRun(t *testing.T, args ...string) *CLI {
	t.Helper()
	cli := &CLI{}
	cmd := cli.NewCommand("sync")
	cmd.Action = func(context.Context, *urfavecli.Command) error { return nil }
	require.NoError(t, cmd.Run(context.Background(), append([]string{"sync"}, args...)))
	return cli
}

func TestTrustedTranscodersFlag(t *testing.T) {
	prepared := func(cli *CLI) []string {
		t.Helper()
		require.NoError(t, cli.PrepareConfig())
		return cli.TrustedTranscoders
	}
	require.Equal(t, []string{DefaultTrustedTranscoder}, prepared(flagRun(t)))
	require.Equal(t, []string{"did:web:station.example", "did:key:zQ3sh"}, prepared(flagRun(t, "--trusted-transcoders=did:web:station.example,did:key:zQ3sh")))
	require.Empty(t, prepared(flagRun(t, "--trusted-transcoders=")), "explicitly empty disables external trust")
	t.Setenv("SP_TRUSTED_TRANSCODERS", "")
	require.Empty(t, prepared(flagRun(t)), "an empty environment setting must not restore the default")
}
