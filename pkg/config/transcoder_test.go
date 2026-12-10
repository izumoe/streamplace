package config

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestTranscoderURL(t *testing.T) {
	t.Setenv("SP_TRANSCODER_URL", "http://127.0.0.1:8935/transcode")
	cli := flagRun(t)
	require.Equal(t, "http://127.0.0.1:8935/transcode", cli.TranscoderURL)
	require.NoError(t, cli.CheckConfig())
	cli.TranscoderURL = "file:///tmp/transcoder"
	require.ErrorContains(t, cli.CheckConfig(), "transcoder-url")
	cli.TranscoderURL = "https://"
	require.ErrorContains(t, cli.CheckConfig(), "transcoder-url")
}
