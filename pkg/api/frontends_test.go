package api

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/streamplace/oatproxy/pkg/oatproxy"
	"github.com/stretchr/testify/require"
	"stream.place/streamplace/js/web"
	"stream.place/streamplace/pkg/assets"
	"stream.place/streamplace/pkg/config"
)

func TestBundledWebFrontend(t *testing.T) {
	files, err := web.Files()
	require.NoError(t, err)
	index, err := fs.ReadFile(files, "index.html")
	require.NoError(t, err)
	module := regexp.MustCompile(`<script[^>]+type="module"[^>]+src="([^"]+)"`).FindSubmatch(index)
	require.Len(t, module, 2, "the web build must contain its browser entrypoint")
	script := string(module[1])
	asset, err := fs.ReadFile(files, strings.TrimPrefix(script, "/"))
	require.NoError(t, err)
	cli := &config.CLI{Build: &config.BuildFlags{}}
	a := &StreamplaceAPI{
		CLI: cli,
		op:  &oatproxy.OATProxy{Echo: echo.New()},
	}
	handler, err := a.Handler(t.Context())
	require.NoError(t, err)

	for _, cookie := range []string{"", "sp_web_beta=0", "sp_web_beta=1", "sp_web_beta=garbage"} {
		t.Run(cookie, func(t *testing.T) {
			for _, path := range []string{"/", "/settings/account", "/embed/did:plc:test", "/chat-popout/did:plc:test"} {
				req := httptest.NewRequest(http.MethodGet, path, nil)
				req.Header.Set("Cookie", cookie)
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, req)
				require.Equal(t, http.StatusOK, rec.Code, path)
				require.Contains(t, rec.Body.String(), script, path)
				require.Equal(t, "isolate-and-credentialless", rec.Header().Get("Document-Isolation-Policy"))
				require.Empty(t, rec.Header().Get("Cross-Origin-Opener-Policy"))
				require.Empty(t, rec.Header().Get("Cross-Origin-Embedder-Policy"))
				require.NotContains(t, rec.Body.String(), "_expo/static/js/web", path)
			}
		})
	}

	t.Run("browser asset", func(t *testing.T) {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, script, nil))
		require.Equal(t, http.StatusOK, rec.Code)
		require.Equal(t, asset, rec.Body.Bytes())
	})

	for _, path := range []string{
		"/assets/missing.js",
		"/_expo/static/js/web/old-hash.js",
		"/api/desktop-updates/darwin/amd64/v1.0.0/0/RELEASES.json",
		"/api/desktop-updates/windows/amd64/v1.0.0/invalid/RELEASES",
		"/api/unknown",
	} {
		t.Run(path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
			require.Equal(t, http.StatusNotFound, rec.Code)
			require.NotContains(t, rec.Body.String(), script)
		})
	}
}

func TestBundledAssetsAndFonts(t *testing.T) {
	files, err := web.Files()
	require.NoError(t, err)
	for _, name := range []string{"favicon.png", "favicon.ico", "brand/notification-icon.png", "linkbanner.png"} {
		data, err := fs.ReadFile(files, name)
		require.NoError(t, err, name)
		require.NotEmpty(t, data, name)
	}
	for _, name := range []string{"fonts/AtkinsonHyperlegibleNext-Regular.ttf", "fonts/AtkinsonHyperlegibleNext-SemiBold.ttf"} {
		data, err := fs.ReadFile(assets.Fonts, name)
		require.NoError(t, err, name)
		require.NotEmpty(t, data, name)
	}
}
