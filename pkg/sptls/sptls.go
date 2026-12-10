// Package sptls defines Streamplace's shared TLS configuration policy:
// post-quantum hybrid key exchanges first, with P-384/P-521 preferred and
// X25519/P-256 fallback by default, or strict non-256-bit curves when SetStrict(true)
// is enabled.
package sptls

import (
	"crypto/tls"
	"sync/atomic"
)

// CurvePreferences lists the TLS key exchange groups Streamplace advertises by
// default: post-quantum hybrids first, then P-384/P-521, then X25519/P-256 for
// compatibility with external infrastructure and older peers.
var CurvePreferences = []tls.CurveID{
	tls.X25519MLKEM768,
	tls.SecP384r1MLKEM1024,
	tls.SecP256r1MLKEM768,
	tls.CurveP384,
	tls.CurveP521,
	tls.X25519,
	tls.CurveP256,
}

// StrictCurvePreferences omits bare 256-bit classical curves (X25519 and P-256)
// when operators enable --strict-pq-tls.
var StrictCurvePreferences = []tls.CurveID{
	tls.X25519MLKEM768,
	tls.SecP384r1MLKEM1024,
	tls.SecP256r1MLKEM768,
	tls.CurveP384,
	tls.CurveP521,
}

var strict atomic.Bool

// SetStrict toggles strict non-256-bit curve enforcement for inbound listeners
// and WebRTC DTLS.
func SetStrict(enabled bool) {
	strict.Store(enabled)
}

// Strict reports whether strict non-256-bit curve enforcement is enabled.
func Strict() bool {
	return strict.Load()
}

// ServerCurves returns the active CurvePreferences slice for inbound TLS servers.
func ServerCurves() []tls.CurveID {
	if strict.Load() {
		return StrictCurvePreferences
	}
	return CurvePreferences
}

// ServerConfig clones base (or creates a new tls.Config) with Streamplace's
// server TLS defaults applied.
func ServerConfig(base *tls.Config) *tls.Config {
	return applyDefaults(base, ServerCurves())
}

// ClientConfig clones base (or creates a new tls.Config) with Streamplace's
// outbound client TLS defaults applied, always keeping X25519/P-256 fallback
// after PQ hybrids and P-384/P-521 so external peers remain reachable.
func ClientConfig(base *tls.Config) *tls.Config {
	return applyDefaults(base, CurvePreferences)
}

func applyDefaults(base *tls.Config, curves []tls.CurveID) *tls.Config {
	var cfg *tls.Config
	if base != nil {
		cfg = base.Clone()
	} else {
		cfg = &tls.Config{}
	}
	if cfg.MinVersion < tls.VersionTLS12 {
		cfg.MinVersion = tls.VersionTLS12
	}
	if len(cfg.CurvePreferences) == 0 {
		cfg.CurvePreferences = append([]tls.CurveID(nil), curves...)
	}
	return cfg
}
