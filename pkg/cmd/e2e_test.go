package cmd

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/bluesky-social/indigo/atproto/atcrypto"
	"github.com/stretchr/testify/require"
	"stream.place/streamplace/pkg/atproto"
)

func TestE2ENodeProfilerEnvironment(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("native heap profiling uses Linux LD_PRELOAD")
	}
	for _, enabled := range []bool{false, true} {
		t.Run(fmt.Sprintf("enabled=%t", enabled), func(t *testing.T) {
			dir := t.TempDir()
			output := filepath.Join(dir, "environment")
			self := filepath.Join(dir, "node")
			require.NoError(t, os.WriteFile(self, []byte("#!/bin/sh\nprintf '%s\\n%s\\n' \"$LD_PRELOAD\" \"$DUMP_HEAPTRACK_OUTPUT\" > \"$E2E_TEST_ENV_PATH\"\n"), 0o700))
			t.Setenv("E2E_TEST_ENV_PATH", output)
			t.Setenv("LD_PRELOAD", "")
			t.Setenv("DUMP_HEAPTRACK_OUTPUT", "inherited-profile")
			t.Setenv("E2E_NODE_LD_PRELOAD", "")
			t.Setenv("E2E_NODE_DUMP_HEAPTRACK_OUTPUT", "")
			require.NoError(t, os.Unsetenv("E2E_NODE_LD_PRELOAD"))
			require.NoError(t, os.Unsetenv("E2E_NODE_DUMP_HEAPTRACK_OUTPUT"))
			if enabled {
				t.Setenv("E2E_NODE_LD_PRELOAD", "libm.so.6")
				t.Setenv("E2E_NODE_DUMP_HEAPTRACK_OUTPUT", filepath.Join(dir, "heaptrack.$$"))
			}
			cmd, err := startNode(t.Context(), self, e2eDevEnv{}, dir, nil)
			require.NoError(t, err)
			require.NoError(t, cmd.Wait())
			data, err := os.ReadFile(output)
			require.NoError(t, err)
			want := "\ninherited-profile\n"
			if enabled {
				want = "libm.so.6\n" + filepath.Join(dir, "heaptrack.$$") + "\n"
			}
			require.Equal(t, want, string(data))
		})
	}
}

func TestE2EStationKey(t *testing.T) {
	key, err := atcrypto.GeneratePrivateKeyK256()
	require.NoError(t, err)
	pub, err := key.PublicKey()
	require.NoError(t, err)
	doc, err := json.Marshal(atproto.DIDDoc("node.test", pub.Multibase()))
	require.NoError(t, err)
	for _, tc := range []struct {
		name, body string
		status     int
		ok         bool
	}{
		{"station key", string(doc), http.StatusOK, true},
		{"missing key", `{}`, http.StatusOK, false},
		{"invalid document", `{`, http.StatusOK, false},
		{"server error", string(doc), http.StatusInternalServerError, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				require.Equal(t, "/.well-known/did.json", r.URL.Path)
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()
			got, err := e2eStationKey(t.Context(), strings.TrimPrefix(srv.URL, "http://"))
			if tc.ok {
				require.NoError(t, err)
				require.Equal(t, pub.DIDKey(), got)
			} else {
				require.Error(t, err)
				require.Empty(t, got)
			}
		})
	}
}
