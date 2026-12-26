package api

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"

	"github.com/NYTimes/gziphandler"
	"github.com/labstack/echo/v4"
	"github.com/streamplace/oatproxy/pkg/oatproxy"
	"github.com/stretchr/testify/require"
	"stream.place/streamplace/js/app"
	"stream.place/streamplace/js/web"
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
	updater, err := PrepareUpdater(cli)
	require.NoError(t, err)
	mimes, err := updater.GetMimes()
	require.NoError(t, err)
	a := &StreamplaceAPI{
		CLI:     cli,
		Updater: updater,
		Mimes:   mimes,
		op:      &oatproxy.OATProxy{Echo: echo.New()},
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
				require.NotContains(t, rec.Header().Get("Cache-Control"), "immutable", path)
				require.NotContains(t, rec.Body.String(), "_expo/static/js/web", path)
			}
		})
	}

	t.Run("browser asset", func(t *testing.T) {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, script, nil))
		require.Equal(t, http.StatusOK, rec.Code)
		require.Equal(t, "public, max-age=31536000, immutable", rec.Header().Get("Cache-Control"))
		require.Empty(t, rec.Header().Get("Content-Encoding"))
		require.Equal(t, asset, rec.Body.Bytes())
	})

	t.Run("precompressed browser asset", func(t *testing.T) {
		wrapped := gziphandler.GzipHandler(handler)
		scriptPath := strings.TrimPrefix(script, "/")
		wantBr, err := fs.ReadFile(files, scriptPath+".br")
		require.NoError(t, err)

		brReq := httptest.NewRequest(http.MethodGet, script, nil)
		brReq.Header.Set("Accept-Encoding", "br, gzip")
		brRec := httptest.NewRecorder()
		wrapped.ServeHTTP(brRec, brReq)
		require.Equal(t, http.StatusOK, brRec.Code)
		require.Equal(t, "br", brRec.Header().Get("Content-Encoding"))
		require.Contains(t, brRec.Header().Get("Vary"), "Accept-Encoding")
		require.Equal(t, "public, max-age=31536000, immutable", brRec.Header().Get("Cache-Control"))
		require.Contains(t, brRec.Header().Get("Content-Type"), "javascript")
		require.Less(t, brRec.Body.Len(), len(asset))
		require.Equal(t, wantBr, brRec.Body.Bytes())

		gzReq := httptest.NewRequest(http.MethodGet, script, nil)
		gzReq.Header.Set("Accept-Encoding", "gzip")
		gzRec := httptest.NewRecorder()
		wrapped.ServeHTTP(gzRec, gzReq)
		require.Equal(t, http.StatusOK, gzRec.Code)
		require.Equal(t, "gzip", gzRec.Header().Get("Content-Encoding"))
		require.Contains(t, gzRec.Header().Get("Vary"), "Accept-Encoding")
		require.Equal(t, "public, max-age=31536000, immutable", gzRec.Header().Get("Cache-Control"))
		gr, err := gzip.NewReader(gzRec.Body)
		require.NoError(t, err)
		defer gr.Close()
		decoded, err := io.ReadAll(gr)
		require.NoError(t, err)
		require.Equal(t, asset, decoded)

		qZeroReq := httptest.NewRequest(http.MethodGet, script, nil)
		qZeroReq.Header.Set("Accept-Encoding", "br;q=0, gzip;q=0")
		qZeroRec := httptest.NewRecorder()
		wrapped.ServeHTTP(qZeroRec, qZeroReq)
		require.Equal(t, http.StatusOK, qZeroRec.Code)
		require.Empty(t, qZeroRec.Header().Get("Content-Encoding"))
		require.Equal(t, asset, qZeroRec.Body.Bytes())
	})

	t.Run("static icon and service worker caching", func(t *testing.T) {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/favicon.svg", nil))
		require.Equal(t, http.StatusOK, rec.Code)
		require.Equal(t, "public, max-age=2592000", rec.Header().Get("Cache-Control"))

		swRec := httptest.NewRecorder()
		handler.ServeHTTP(swRec, httptest.NewRequest(http.MethodGet, "/sw.js", nil))
		require.Equal(t, http.StatusOK, swRec.Code)
		require.Empty(t, swRec.Header().Get("Cache-Control"))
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

	nativeFiles, err := app.Files()
	require.NoError(t, err)
	for _, platform := range []string{IOS, ANDROID} {
		t.Run(platform+" update", func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/manifest", nil)
			req.Header.Set("Expo-Platform", platform)
			req.Header.Set("Expo-Runtime-Version", updater.RuntimeVersion)
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			require.Equal(t, http.StatusOK, rec.Code)
			var manifest UpdateManifest
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &manifest))
			require.NotEmpty(t, manifest.Assets)
			for _, asset := range []UpdateAsset{manifest.LaunchAsset, manifest.Assets[0]} {
				u, err := url.Parse(asset.URL)
				require.NoError(t, err)
				want, err := fs.ReadFile(nativeFiles, strings.TrimPrefix(u.Path, "/"))
				require.NoError(t, err)
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, u.Path, nil))
				require.Equal(t, http.StatusOK, rec.Code, u.Path)
				require.Equal(t, asset.ContentType, rec.Header().Get("Content-Type"), u.Path)
				require.Equal(t, want, rec.Body.Bytes(), u.Path)
			}
		})
	}
}

func TestNativeAssetsSurviveWebCutover(t *testing.T) {
	cli := &config.CLI{Build: &config.BuildFlags{}}
	updater, err := PrepareUpdater(cli)
	require.NoError(t, err)
	files, err := app.Files()
	require.NoError(t, err)
	for _, platform := range []string{IOS, ANDROID} {
		t.Run(platform, func(t *testing.T) {
			manifest, err := updater.GetManifest(platform, updater.RuntimeVersion, "https://example.com")
			require.NoError(t, err)
			require.NotEmpty(t, manifest.LaunchAsset.Path)
			for _, asset := range append(manifest.Assets, manifest.LaunchAsset) {
				data, err := fs.ReadFile(files, asset.Path)
				require.NoError(t, err, asset.Path)
				require.NotEmpty(t, data, asset.Path)
			}
		})
	}
	for _, name := range []string{"favicon.png", "favicon.ico", "brand/notification-icon.png", "linkbanner.png"} {
		data, err := fs.ReadFile(files, name)
		require.NoError(t, err, name)
		require.NotEmpty(t, data, name)
	}
	assets, err := app.Assets()
	require.NoError(t, err)
	for _, name := range []string{"fonts/Geist-Regular.ttf", "fonts/GeistMono-Regular.ttf", "fonts/Geist-SemiBold.ttf"} {
		data, err := fs.ReadFile(assets, name)
		require.NoError(t, err, name)
		require.NotEmpty(t, data, name)
	}
}
