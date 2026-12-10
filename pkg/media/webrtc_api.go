package media

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"fmt"
	"time"

	dtlsElliptic "github.com/pion/dtls/v4/pkg/crypto/elliptic"
	"github.com/pion/interceptor"
	"github.com/pion/interceptor/pkg/intervalpli"
	"github.com/pion/webrtc/v5"
	"stream.place/streamplace/pkg/sptls"
)

// NewWebRTCSettingEngine returns a SettingEngine configured to negotiate
// post-quantum DTLS 1.3 (X25519MLKEM768) first, followed by P-384 and (unless
// --strict-pq-tls is enabled) X25519/P-256 fallback. Answering as DTLS server
// lets DTLS 1.2 peers with P-256 certificates complete ECDHE over P-384
// without RFC 4492/8422 rejection.
func NewWebRTCSettingEngine() webrtc.SettingEngine {
	s := webrtc.SettingEngine{}
	if sptls.Strict() {
		s.SetDTLSEllipticCurves(dtlsElliptic.X25519MLKEM768, dtlsElliptic.P384)
	} else {
		s.SetDTLSEllipticCurves(dtlsElliptic.X25519MLKEM768, dtlsElliptic.P384, dtlsElliptic.X25519, dtlsElliptic.P256)
	}
	_ = s.SetAnsweringDTLSRole(webrtc.DTLSRoleServer)
	return s
}

// NewWebRTCConfig returns a copy of base with a fresh ECDSA P-384 DTLS
// certificate attached when none is set, avoiding Pion's default P-256 cert.
func NewWebRTCConfig(base webrtc.Configuration) (webrtc.Configuration, error) {
	if len(base.Certificates) > 0 {
		return base, nil
	}
	key, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	if err != nil {
		return webrtc.Configuration{}, fmt.Errorf("generating P-384 WebRTC DTLS key: %w", err)
	}
	cert, err := webrtc.GenerateCertificate(key)
	if err != nil {
		return webrtc.Configuration{}, fmt.Errorf("generating P-384 WebRTC DTLS certificate: %w", err)
	}
	base.Certificates = []webrtc.Certificate{*cert}
	return base, nil
}

// newWebRTCAPI builds the pion API + configuration Streamplace uses for WebRTC
// ingest (H264 video + Opus audio, default interceptors plus an interval PLI so
// the publisher keeps sending keyframes). Shared by MakeMediaManager and the
// isolated WHIP worker — the worker builds its own API since it owns the
// PeerConnection in its own process.
func newWebRTCAPI() (*webrtc.API, webrtc.Configuration, error) {
	m := &webrtc.MediaEngine{}
	i := &interceptor.Registry{}

	intervalPliFactory, err := intervalpli.NewReceiverInterceptor(intervalpli.GeneratorInterval(400 * time.Millisecond))
	if err != nil {
		return nil, webrtc.Configuration{}, fmt.Errorf("failed to create intervalpli factory: %w", err)
	}
	i.Add(intervalPliFactory)

	if err := m.RegisterCodec(webrtc.RTPCodecParameters{
		RTPCodecCapability: webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264, ClockRate: 90000},
		PayloadType:        102,
	}, webrtc.RTPCodecTypeVideo); err != nil {
		return nil, webrtc.Configuration{}, err
	}
	if err := m.RegisterCodec(webrtc.RTPCodecParameters{
		RTPCodecCapability: webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000},
		PayloadType:        111,
	}, webrtc.RTPCodecTypeAudio); err != nil {
		return nil, webrtc.Configuration{}, err
	}
	if err := webrtc.RegisterDefaultInterceptors(m, i); err != nil {
		return nil, webrtc.Configuration{}, fmt.Errorf("failed to register default interceptors: %w", err)
	}

	api := webrtc.NewAPI(
		webrtc.WithSettingEngine(NewWebRTCSettingEngine()),
		webrtc.WithMediaEngine(m),
		webrtc.WithInterceptorRegistry(i),
	)
	config := webrtc.Configuration{
		ICEServers: []webrtc.ICEServer{
			{URLs: []string{"stun:stun.l.google.com:19302"}},
		},
	}
	return api, config, nil
}
