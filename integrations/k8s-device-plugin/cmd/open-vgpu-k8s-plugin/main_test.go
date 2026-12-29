package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nodus-compute/open-vgpu/integrations/k8s-device-plugin/pkg/plugin"
)

func generateSelfSignedCertFiles(t *testing.T, dir, prefix, commonName string) (certFile, keyFile string, pool *x509.CertPool) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: commonName},
		NotBefore:    time.Now().Add(-1 * time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     []string{"localhost", "open-vgpu-webhook.kube-system.svc"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("CreateCertificate: %v", err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, err := x509.MarshalECPrivateKey(priv)
	if err != nil {
		t.Fatalf("MarshalECPrivateKey: %v", err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})

	certFile = filepath.Join(dir, prefix+".crt")
	keyFile = filepath.Join(dir, prefix+".key")
	if err := os.WriteFile(certFile, certPEM, 0o600); err != nil {
		t.Fatalf("WriteFile cert: %v", err)
	}
	if err := os.WriteFile(keyFile, keyPEM, 0o600); err != nil {
		t.Fatalf("WriteFile key: %v", err)
	}
	parsedCert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("ParseCertificate: %v", err)
	}
	pool = x509.NewCertPool()
	pool.AddCert(parsedCert)
	return certFile, keyFile, pool
}

func TestWebhookFailClosedOnMissingOrInvalidTLS(t *testing.T) {
	dir := t.TempDir()
	validCert, validKey, _ := generateSelfSignedCertFiles(t, dir, "valid", "webhook-init")
	badFile := filepath.Join(dir, "corrupt.pem")
	if err := os.WriteFile(badFile, []byte("not-a-valid-pem"), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}

	cases := []struct {
		name string
		cert string
		key  string
	}{
		{"both-empty", "", ""},
		{"missing-key", validCert, ""},
		{"missing-cert", "", validKey},
		{"nonexistent-files", filepath.Join(dir, "missing.crt"), filepath.Join(dir, "missing.key")},
		{"corrupt-cert", badFile, validKey},
		{"corrupt-key", validCert, badFile},
	}

	for _, tc := range cases {
		if _, err := newWebhookHTTPServer("127.0.0.1:0", http.NewServeMux(), tc.cert, tc.key); err == nil {
			t.Fatalf("case %q: expected newWebhookHTTPServer to fail closed, but it succeeded", tc.name)
		}
	}
}

func TestWebhookTLS13AndLiveCertHotReload(t *testing.T) {
	dir := t.TempDir()
	liveCert := filepath.Join(dir, "tls.crt")
	liveKey := filepath.Join(dir, "tls.key")

	c1, k1, pool1 := generateSelfSignedCertFiles(t, dir, "v1", "webhook-cert-v1")
	if err := os.Rename(c1, liveCert); err != nil {
		t.Fatalf("Rename c1: %v", err)
	}
	if err := os.Rename(k1, liveKey); err != nil {
		t.Fatalf("Rename k1: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
	})

	ws, err := newWebhookHTTPServer("127.0.0.1:0", mux, liveCert, liveKey)
	if err != nil {
		t.Fatalf("newWebhookHTTPServer: %v", err)
	}

	// Verify hardened server timeout & header limits.
	if ws.ReadHeaderTimeout != plugin.DefaultHTTPReadHeaderTimeout ||
		ws.ReadTimeout != plugin.DefaultHTTPReadTimeout ||
		ws.WriteTimeout != plugin.DefaultHTTPWriteTimeout ||
		ws.IdleTimeout != plugin.DefaultHTTPIdleTimeout ||
		ws.MaxHeaderBytes != plugin.DefaultHTTPMaxHeaderBytes {
		t.Fatalf("unexpected webhook server timeouts/limits: %+v", ws)
	}
	if ws.TLSConfig == nil || ws.TLSConfig.MinVersion != tls.VersionTLS13 {
		t.Fatalf("expected TLS 1.3 MinVersion on webhook server, got %+v", ws.TLSConfig)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	defer ws.Close()
	go func() { _ = ws.ServeTLS(ln, "", "") }()

	addr := ln.Addr().String()

	// 1. TLS 1.2 client handshake MUST be rejected.
	tls12Conn, err := tls.Dial("tcp", addr, &tls.Config{
		RootCAs:    pool1,
		MinVersion: tls.VersionTLS12,
		MaxVersion: tls.VersionTLS12,
	})
	if err == nil {
		_ = tls12Conn.Close()
		t.Fatal("expected TLS 1.2 connection to be rejected when MinVersion is TLS 1.3")
	}

	// 2. TLS 1.3 client handshake (including empty ServerName like kubelet IP readinessProbe) MUST succeed with cert v1.
	probeCertCN := func(pool *x509.CertPool) string {
		t.Helper()
		tr := &http.Transport{
			DisableKeepAlives: true,
			TLSClientConfig: &tls.Config{
				RootCAs:    pool,
				MinVersion: tls.VersionTLS13,
			},
		}
		client := &http.Client{Transport: tr, Timeout: 3 * time.Second}
		resp, reqErr := client.Get("https://" + addr + "/healthz")
		if reqErr != nil {
			t.Fatalf("HTTPS GET /healthz failed: %v", reqErr)
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != http.StatusOK || strings.TrimSpace(string(body)) != "ok" {
			t.Fatalf("unexpected /healthz response: %d %q", resp.StatusCode, string(body))
		}
		if resp.TLS == nil || resp.TLS.Version != tls.VersionTLS13 || len(resp.TLS.PeerCertificates) == 0 {
			t.Fatalf("expected TLS 1.3 peer certificate, got %+v", resp.TLS)
		}
		return resp.TLS.PeerCertificates[0].Subject.CommonName
	}

	if cn := probeCertCN(pool1); cn != "webhook-cert-v1" {
		t.Fatalf("expected initial CommonName webhook-cert-v1, got %q", cn)
	}

	// 3. Atomically rotate tls.crt & tls.key on disk (simulating Kubernetes Secret symlink swap within same second).
	c2, k2, pool2 := generateSelfSignedCertFiles(t, dir, "v2", "webhook-cert-v2")
	if err := os.Rename(c2, liveCert); err != nil {
		t.Fatalf("Rename c2: %v", err)
	}
	if err := os.Rename(k2, liveKey); err != nil {
		t.Fatalf("Rename k2: %v", err)
	}

	if cn := probeCertCN(pool2); cn != "webhook-cert-v2" {
		t.Fatalf("expected hot-reloaded CommonName webhook-cert-v2 without server restart, got %q", cn)
	}
}
