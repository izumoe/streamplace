package sptls

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"io"
	"math/big"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func selfSignedP384Cert(t *testing.T) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	require.NoError(t, err)
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "localhost"},
		DNSNames:     []string{"localhost"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	require.NoError(t, err)
	leaf, err := x509.ParseCertificate(der)
	require.NoError(t, err)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key, Leaf: leaf}
}

type memHalf struct {
	mu     sync.Mutex
	cond   *sync.Cond
	buf    []byte
	closed bool
}

func newMemHalf() *memHalf {
	h := &memHalf{}
	h.cond = sync.NewCond(&h.mu)
	return h
}

type memConn struct {
	rx *memHalf
	tx *memHalf
}

func memPipe() (net.Conn, net.Conn) {
	a, b := newMemHalf(), newMemHalf()
	return &memConn{rx: a, tx: b}, &memConn{rx: b, tx: a}
}

func (c *memConn) Read(p []byte) (int, error) {
	c.rx.mu.Lock()
	defer c.rx.mu.Unlock()
	for len(c.rx.buf) == 0 && !c.rx.closed {
		c.rx.cond.Wait()
	}
	if len(c.rx.buf) == 0 {
		return 0, io.EOF
	}
	n := copy(p, c.rx.buf)
	c.rx.buf = c.rx.buf[n:]
	return n, nil
}

func (c *memConn) Write(p []byte) (int, error) {
	c.tx.mu.Lock()
	defer c.tx.mu.Unlock()
	if c.tx.closed {
		return 0, net.ErrClosed
	}
	c.tx.buf = append(c.tx.buf, p...)
	c.tx.cond.Broadcast()
	return len(p), nil
}

func (c *memConn) Close() error {
	for _, h := range []*memHalf{c.rx, c.tx} {
		h.mu.Lock()
		h.closed = true
		h.cond.Broadcast()
		h.mu.Unlock()
	}
	return nil
}

func (c *memConn) LocalAddr() net.Addr              { return &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)} }
func (c *memConn) RemoteAddr() net.Addr             { return &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)} }
func (c *memConn) SetDeadline(time.Time) error      { return nil }
func (c *memConn) SetReadDeadline(time.Time) error  { return nil }
func (c *memConn) SetWriteDeadline(time.Time) error { return nil }

func handshake(t *testing.T, serverCfg, clientCfg *tls.Config) (tls.ConnectionState, error) {
	t.Helper()
	srvRaw, cliRaw := memPipe()
	srvErr := make(chan error, 1)
	go func() {
		defer srvRaw.Close()
		srv := tls.Server(srvRaw, serverCfg)
		srvErr <- srv.Handshake()
	}()

	cli := tls.Client(cliRaw, clientCfg)
	defer cli.Close()
	if err := cli.Handshake(); err != nil {
		_ = cliRaw.Close()
		return tls.ConnectionState{}, errors.Join(err, <-srvErr)
	}
	if err := <-srvErr; err != nil {
		return tls.ConnectionState{}, err
	}
	return cli.ConnectionState(), nil
}

func TestServerNegotiatesPostQuantumAndRejectsBare256BitECC(t *testing.T) {
	cert := selfSignedP384Cert(t)
	roots := x509.NewCertPool()
	roots.AddCert(cert.Leaf)

	serverCfg := ServerConfig(&tls.Config{Certificates: []tls.Certificate{cert}})

	t.Run("default client negotiates PQ hybrid", func(t *testing.T) {
		state, err := handshake(t, serverCfg, ClientConfig(&tls.Config{
			ServerName: "localhost",
			RootCAs:    roots,
		}))
		require.NoError(t, err)
		require.Equal(t, uint16(tls.VersionTLS13), state.Version)
		require.Equal(t, tls.X25519MLKEM768, state.CurveID)
	})

	t.Run("SecP384r1MLKEM1024 client negotiates SecP384r1MLKEM1024", func(t *testing.T) {
		state, err := handshake(t, serverCfg, &tls.Config{
			ServerName:       "localhost",
			RootCAs:          roots,
			MinVersion:       tls.VersionTLS13,
			CurvePreferences: []tls.CurveID{tls.SecP384r1MLKEM1024},
		})
		require.NoError(t, err)
		require.Equal(t, tls.SecP384r1MLKEM1024, state.CurveID)
	})

	t.Run("default client with bare 256-bit curves falls back cleanly", func(t *testing.T) {
		state, err := handshake(t, serverCfg, &tls.Config{
			ServerName:       "localhost",
			RootCAs:          roots,
			MinVersion:       tls.VersionTLS13,
			CurvePreferences: []tls.CurveID{tls.X25519, tls.CurveP256},
		})
		require.NoError(t, err)
		require.Equal(t, tls.X25519, state.CurveID)
	})

	prev := Strict()
	SetStrict(true)
	t.Cleanup(func() { SetStrict(prev) })
	strictServerCfg := ServerConfig(&tls.Config{Certificates: []tls.Certificate{cert}})

	t.Run("strict mode TLS 1.3 client with P-256 and P-384 negotiates P-384", func(t *testing.T) {
		state, err := handshake(t, strictServerCfg, &tls.Config{
			ServerName:       "localhost",
			RootCAs:          roots,
			MinVersion:       tls.VersionTLS13,
			CurvePreferences: []tls.CurveID{tls.X25519, tls.CurveP256, tls.CurveP384},
		})
		require.NoError(t, err)
		require.Equal(t, tls.CurveP384, state.CurveID)
	})

	t.Run("strict mode TLS 1.2 client with P-256 and P-384 negotiates P-384", func(t *testing.T) {
		state, err := handshake(t, strictServerCfg, &tls.Config{
			ServerName:       "localhost",
			RootCAs:          roots,
			MinVersion:       tls.VersionTLS12,
			MaxVersion:       tls.VersionTLS12,
			CurvePreferences: []tls.CurveID{tls.X25519, tls.CurveP256, tls.CurveP384},
		})
		require.NoError(t, err)
		require.Equal(t, uint16(tls.VersionTLS12), state.Version)
		require.Equal(t, tls.CurveP384, state.CurveID)
	})

	t.Run("strict mode rejects client offering only bare 256-bit curves", func(t *testing.T) {
		_, err := handshake(t, strictServerCfg, &tls.Config{
			ServerName:       "localhost",
			RootCAs:          roots,
			MinVersion:       tls.VersionTLS13,
			CurvePreferences: []tls.CurveID{tls.X25519, tls.CurveP256},
		})
		require.Error(t, err)
	})
}

func TestConfigPreservesHigherMinVersion(t *testing.T) {
	cfg := ClientConfig(&tls.Config{MinVersion: tls.VersionTLS13})
	require.Equal(t, uint16(tls.VersionTLS13), cfg.MinVersion)
	require.Equal(t, CurvePreferences, cfg.CurvePreferences)
}
