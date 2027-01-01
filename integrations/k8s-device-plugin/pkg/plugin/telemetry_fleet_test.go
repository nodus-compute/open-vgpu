package plugin

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// shortSocketTempDir creates a short temporary directory under /tmp so AF_UNIX .sock paths
// stay well under macOS's 104-byte sun_path limit.
func shortSocketTempDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "ovgpu-")
	if err != nil {
		return t.TempDir()
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func TestTelemetryOptOutMatrix(t *testing.T) {
	optOutVars := []string{"OPEN_VGPU_NO_ANALYTICS", "OPEN_VGPU_NO_TELEMETRY", "DO_NOT_TRACK", "SCARF_NO_ANALYTICS"}
	cases := []struct {
		val  string
		want bool
	}{
		{"1", true},
		{"true", true},
		{"TRUE", true},
		{"yes", true},
		{"on", true},
		{"  ON  ", true},
		{"0", false},
		{"false", false},
		{"", false},
	}

	for _, envKey := range optOutVars {
		for _, tc := range cases {
			getenv := func(k string) string {
				if k == envKey {
					return tc.val
				}
				return ""
			}
			got := IsTelemetryOptedOut(getenv)
			if got != tc.want {
				t.Fatalf("IsTelemetryOptedOut(%s=%q) = %v, want %v", envKey, tc.val, got, tc.want)
			}
		}
	}

	// Default with all opt-out vars unset must be false (opt-out heartbeat active).
	if IsTelemetryOptedOut(func(string) string { return "" }) {
		t.Fatal("expected IsTelemetryOptedOut to be false when all opt-out vars are empty")
	}
}

func TestSendTelemetryPingOnceSchemaOptOutAndFaultTolerance(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-BBB", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
		{Index: 1, UUID: "GPU-AAA", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
		{Index: 2, UUID: "GPU-CCC", Name: "NVIDIA L40S", TotalMemoryMB: 49152},
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	srv := NewServer(alloc)

	// Schedule 2 fractional pods before sending heartbeat.
	if _, err := srv.Scheduler().SchedulePod(PodGPURequest{
		PodUID: "pod-t1", PodName: "vllm-qwen", Count: 1, MemoryMBPerGPU: 24576, ComputePctPerGPU: 50, Policy: PolicyBinpack,
	}); err != nil {
		t.Fatalf("SchedulePod 1: %v", err)
	}
	if _, err := srv.Scheduler().SchedulePod(PodGPURequest{
		PodUID: "pod-t2", PodName: "embed-bge", Count: 1, MemoryMBPerGPU: 8192, ComputePctPerGPU: 25, Policy: PolicyBinpack,
	}); err != nil {
		t.Fatalf("SchedulePod 2: %v", err)
	}

	var hits atomic.Int32
	var mu sync.Mutex
	var rawReceived map[string]any
	var received TelemetryPayload

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Method != http.MethodPost {
			t.Errorf("expected POST, got %s", r.Method)
		}
		if ct := r.Header.Get("Content-Type"); !strings.Contains(ct, "application/json") {
			t.Errorf("unexpected Content-Type: %s", ct)
		}
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		_ = json.Unmarshal(body, &rawReceived)
		_ = json.Unmarshal(body, &received)
		mu.Unlock()
		w.WriteHeader(http.StatusAccepted)
	}))
	defer ts.Close()

	env := map[string]string{
		"NODE_NAME":      "k8s-gpu-worker-07",
		"GITHUB_ACTIONS": "true",
	}
	getenv := func(k string) string { return env[k] }

	ok := srv.SendTelemetryPingOnce(context.Background(), ts.URL+"/api/v1/telemetry/ping", getenv, ts.Client())
	if !ok {
		t.Fatal("expected SendTelemetryPingOnce to return true against healthy 202 server")
	}
	if hits.Load() != 1 {
		t.Fatalf("expected 1 telemetry HTTP hit, got %d", hits.Load())
	}

	mu.Lock()
	got := received
	raw := rawReceived
	mu.Unlock()

	if got.Schema != "open_vgpu.telemetry.v1" {
		t.Fatalf("unexpected schema: %q", got.Schema)
	}
	if got.Surface != "k8s_plugin" || got.Command != "k8s.heartbeat" || got.Version != "0.5.0" || got.Tier != "oss" {
		t.Fatalf("unexpected telemetry metadata: %+v", got)
	}
	if got.OS != runtime.GOOS || got.Arch != runtime.GOARCH {
		t.Fatalf("unexpected os/arch: %s/%s", got.OS, got.Arch)
	}
	if len(got.InstallID) != 64 {
		t.Fatalf("expected 64-char hex install_id, got %q (len=%d)", got.InstallID, len(got.InstallID))
	}
	if _, err := hex.DecodeString(got.InstallID); err != nil {
		t.Fatalf("install_id is not valid hex: %v", err)
	}
	// Verify install_id is derived from a random seed rather than nodeName or GPU UUIDs,
	// preventing cross-endpoint correlation with fleet sync snapshots.
	legacyDeterministic := sha256.Sum256([]byte("open-vgpu-k8s:k8s-gpu-worker-07:GPU-AAA,GPU-BBB,GPU-CCC"))
	if got.InstallID == hex.EncodeToString(legacyDeterministic[:]) {
		t.Fatalf("install_id must not be derived from node name and GPU UUIDs: %s", got.InstallID)
	}
	if again := srv.BuildTelemetryPayload("k8s-gpu-worker-07", getenv); again.InstallID != got.InstallID {
		t.Fatalf("expected stable install_id across calls on same Server: %s vs %s", again.InstallID, got.InstallID)
	}
	srv2 := NewServer(alloc)
	if other := srv2.BuildTelemetryPayload("k8s-gpu-worker-07", getenv); other.InstallID == got.InstallID {
		t.Fatalf("expected fresh random install_id on independent unpersisted Server, got identical %s", other.InstallID)
	}
	persistDir := t.TempDir()
	persistEnv := func(k string) string {
		if k == "OPEN_VGPU_STATE_DIR" {
			return persistDir
		}
		return env[k]
	}
	srvPersist1 := NewServer(alloc)
	persistedID1 := srvPersist1.BuildTelemetryPayload("k8s-gpu-worker-07", persistEnv).InstallID
	idInfo, statErr := os.Lstat(filepath.Join(persistDir, "telemetry_id"))
	if statErr != nil {
		t.Fatalf("expected persisted telemetry_id file: %v", statErr)
	}
	if idInfo.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600 telemetry_id permissions, got %o", idInfo.Mode().Perm())
	}
	srvPersist2 := NewServer(alloc)
	persistedID2 := srvPersist2.BuildTelemetryPayload("different-node-name", persistEnv).InstallID
	if persistedID1 != persistedID2 {
		t.Fatalf("expected persisted install_id across Server restart: %s vs %s", persistedID1, persistedID2)
	}
	rawJSON, _ := json.Marshal(raw)
	if strings.Contains(string(rawJSON), "k8s-gpu-worker-07") || strings.Contains(string(rawJSON), "GPU-AAA") {
		t.Fatalf("PII leaked into anonymous telemetry payload: %s", string(rawJSON))
	}
	if got.GPUCount != 3 || got.TotalVRAMMiB != (81920+81920+49152) || got.ActiveSlices != 2 {
		t.Fatalf("unexpected GPU/slice counts: %+v", got)
	}
	if len(got.GPUModels) != 2 || got.GPUModels[0] != "NVIDIA H100 80GB HBM3" || got.GPUModels[1] != "NVIDIA L40S" {
		t.Fatalf("expected deduplicated GPU models, got %+v", got.GPUModels)
	}
	if !got.CI {
		t.Fatal("expected ci=true when GITHUB_ACTIONS=true")
	}

	// Verify JENKINS_URL (URL value) also triggers ci=true while empty CI env triggers ci=false.
	if pNoCI := srv.BuildTelemetryPayload("node-a", func(string) string { return "" }); pNoCI.CI {
		t.Fatal("expected ci=false when CI vars are empty")
	}
	if pJenkins := srv.BuildTelemetryPayload("node-a", func(k string) string {
		if k == "JENKINS_URL" {
			return "https://jenkins.internal/"
		}
		return ""
	}); !pJenkins.CI {
		t.Fatal("expected ci=true when JENKINS_URL is set")
	}

	// Opt-out MUST skip HTTP request completely (hits stays 1).
	env["DO_NOT_TRACK"] = "1"
	if srv.SendTelemetryPingOnce(context.Background(), ts.URL+"/api/v1/telemetry/ping", getenv, ts.Client()) {
		t.Fatal("expected opted-out SendTelemetryPingOnce to return false")
	}
	if hits.Load() != 1 {
		t.Fatalf("opt-out leaked an HTTP request: hits=%d", hits.Load())
	}
	delete(env, "DO_NOT_TRACK")

	// 500 server & closed server MUST never panic or block.
	errSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "upstream failure", http.StatusInternalServerError)
	}))
	if srv.SendTelemetryPingOnce(context.Background(), errSrv.URL, getenv, errSrv.Client()) {
		t.Fatal("expected HTTP 500 to return false cleanly")
	}
	closedURL := errSrv.URL
	errSrv.Close()
	if srv.SendTelemetryPingOnce(context.Background(), closedURL, getenv, nil) {
		t.Fatal("expected closed server to return false cleanly without panic")
	}

	// Background loop fires and shuts down cleanly on context cancellation.
	loopCtx, loopCancel := context.WithCancel(context.Background())
	done := srv.StartTelemetryLoop(loopCtx, 20*time.Millisecond, ts.URL+"/api/v1/telemetry/ping", getenv, ts.Client())
	deadline := time.Now().Add(2 * time.Second)
	for hits.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	loopCancel()
	<-done
	if hits.Load() < 2 {
		t.Fatalf("expected StartTelemetryLoop to fire at least once, hits=%d", hits.Load())
	}
}

func TestFleetNodeSnapshotEndpointUnixSocketAndPushFleetSync(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-0001", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920, NUMANode: 0, NVLinkPeers: []int{1}},
		{Index: 1, UUID: "GPU-0002", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920, NUMANode: 0, NVLinkPeers: []int{0}},
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 512})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	srv := NewServer(alloc)

	// Schedule 2 fractional pods onto GPU 0 and quarantine GPU 1.
	srv.SetGPUHealth(1, false)
	if _, err := srv.Scheduler().SchedulePod(PodGPURequest{
		PodUID: "pod-uid-1", PodName: "vllm-worker-0", Count: 1, MemoryMBPerGPU: 24576, ComputePctPerGPU: 50, Policy: PolicyBinpack,
	}); err != nil {
		t.Fatalf("SchedulePod 1: %v", err)
	}
	if _, err := srv.Scheduler().SchedulePod(PodGPURequest{
		PodUID: "pod-uid-2", PodName: "reranker-worker-1", Count: 1, MemoryMBPerGPU: 12288, ComputePctPerGPU: 30, Policy: PolicySpread,
	}); err != nil {
		t.Fatalf("SchedulePod 2: %v", err)
	}

	snap := srv.BuildFleetNodeSnapshot("k8s-gpu-node-01")
	if snap.Schema != "open_vgpu.fleet.node.v1" || snap.NodeID != "k8s-gpu-node-01" || snap.Hostname != "k8s-gpu-node-01" {
		t.Fatalf("unexpected FleetNodeSnapshot header: %+v", snap)
	}
	if snap.Surface != "k8s_plugin" || snap.Version != "0.5.0" || snap.Tier != "oss" || snap.ObservedAt <= 0 {
		t.Fatalf("unexpected FleetNodeSnapshot metadata: %+v", snap)
	}
	if len(snap.GPUs) != 2 {
		t.Fatalf("expected 2 GPUs in snapshot, got %d", len(snap.GPUs))
	}
	g0, g1 := snap.GPUs[0], snap.GPUs[1]
	if !g0.Healthy || g0.AllocatableMB != 81408 || g0.ReservedMB != (24576+12288) || g0.FreeMB != (81408-36864) || g0.ComputeReservedPct != 80 {
		t.Fatalf("unexpected GPU 0 metrics: %+v", g0)
	}
	if len(g0.Slices) != 2 {
		t.Fatalf("expected 2 slices on GPU 0, got %+v", g0.Slices)
	}
	if g0.Slices[0].ID != "pod-uid-1" || g0.Slices[0].Name != "vllm-worker-0" || g0.Slices[0].Owner != "pod/vllm-worker-0" ||
		g0.Slices[0].MemLimitMB != 24576 || g0.Slices[0].ComputePct != 50 || g0.Slices[0].Policy != "binpack" || g0.Slices[0].State != "running" {
		t.Fatalf("unexpected slice 0 on GPU 0: %+v", g0.Slices[0])
	}
	if g0.Slices[1].ID != "pod-uid-2" || g0.Slices[1].MemLimitMB != 12288 || g0.Slices[1].ComputePct != 30 || g0.Slices[1].Policy != "spread" {
		t.Fatalf("unexpected slice 1 on GPU 0: %+v", g0.Slices[1])
	}
	if g1.Healthy {
		t.Fatalf("expected quarantined GPU 1 to report healthy=false: %+v", g1)
	}
	if g1.Slices == nil || len(g1.Slices) != 0 {
		t.Fatalf("expected empty non-nil slices array on GPU 1, got %+v", g1.Slices)
	}

	// Verify GET /v1/fleet-node over a live Unix domain socket using short /tmp path.
	sockDir := shortSocketTempDir(t)
	sockPath := filepath.Join(sockDir, "fleet.sock")
	uCtx, uCancel := context.WithCancel(context.Background())
	defer uCancel()
	uErr := make(chan error, 1)
	go func() { uErr <- srv.ServeUnix(uCtx, sockPath) }()

	uClient := &http.Client{
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", sockPath)
			},
		},
		Timeout: 3 * time.Second,
	}
	var resp *http.Response
	for i := 0; i < 40; i++ {
		resp, err = uClient.Get("http://unix/v1/fleet-node?node=k8s-gpu-node-01")
		if err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("GET /v1/fleet-node over unix socket failed: %v", err)
	}
	if resp.StatusCode != http.StatusOK || !strings.Contains(resp.Header.Get("Content-Type"), "application/json") {
		t.Fatalf("unexpected /v1/fleet-node status/header: %d %v", resp.StatusCode, resp.Header)
	}
	var httpSnap FleetNodeSnapshot
	if err := json.NewDecoder(resp.Body).Decode(&httpSnap); err != nil {
		t.Fatalf("decode /v1/fleet-node: %v", err)
	}
	resp.Body.Close()
	if httpSnap.Schema != "open_vgpu.fleet.node.v1" || len(httpSnap.GPUs[0].Slices) != 2 || httpSnap.GPUs[1].Healthy {
		t.Fatalf("unexpected /v1/fleet-node payload: %+v", httpSnap)
	}
	uCancel()
	if err := <-uErr; err != nil {
		t.Fatalf("ServeUnix exit: %v", err)
	}

	// Verify PushFleetSyncOnce & StartFleetSyncLoop against httptest.NewServer.
	var syncHits atomic.Int32
	var authMu sync.Mutex
	var gotAuth, gotPath string
	var pushed FleetNodeSnapshot

	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		syncHits.Add(1)
		body, _ := io.ReadAll(r.Body)
		authMu.Lock()
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		_ = json.Unmarshal(body, &pushed)
		authMu.Unlock()
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer hub.Close()

	if err := srv.PushFleetSyncOnce(context.Background(), hub.URL, "ovgpu_wt_test", "k8s-gpu-node-01", hub.Client()); err != nil {
		t.Fatalf("PushFleetSyncOnce failed: %v", err)
	}
	authMu.Lock()
	if gotAuth != "Bearer ovgpu_wt_test" {
		t.Fatalf("expected Authorization 'Bearer ovgpu_wt_test', got %q", gotAuth)
	}
	if gotPath != "/api/v1/fleet/sync" {
		t.Fatalf("expected POST path '/api/v1/fleet/sync', got %q", gotPath)
	}
	if pushed.Schema != "open_vgpu.fleet.node.v1" || pushed.NodeID != "k8s-gpu-node-01" || len(pushed.GPUs[0].Slices) != 2 || pushed.GPUs[1].Healthy {
		t.Fatalf("unexpected pushed fleet snapshot: %+v", pushed)
	}
	authMu.Unlock()

	// StartFleetSyncLoop must keep running across periodic ticks and stop cleanly on cancel.
	syncCtx, syncCancel := context.WithCancel(context.Background())
	syncDone := srv.StartFleetSyncLoop(syncCtx, 25*time.Millisecond, hub.URL, "ovgpu_wt_test", "k8s-gpu-node-01", hub.Client())
	deadline := time.Now().Add(2 * time.Second)
	for syncHits.Load() < 3 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	syncCancel()
	<-syncDone
	if syncHits.Load() < 3 {
		t.Fatalf("expected StartFleetSyncLoop to push multiple snapshots, hits=%d", syncHits.Load())
	}
}

func TestModernSegmentedSiliconDashboardXSSAndContent(t *testing.T) {
	gpus := []PhysicalGPU{
		{
			Index:         0,
			UUID:          `GPU-000"><img src=x onerror=alert(1)>`,
			Name:          `NVIDIA H100 <script>evilGPU()</script>`,
			TotalMemoryMB: 81920,
			NUMANode:      0,
			NVLinkPeers:   []int{1},
		},
		{
			Index:         1,
			UUID:          "GPU-001",
			Name:          "NVIDIA H100 80GB HBM3",
			TotalMemoryMB: 81920,
			NUMANode:      1,
			NVLinkPeers:   []int{0},
		},
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	srv := NewServer(alloc)
	srv.SetGPUHealth(1, false)

	if _, err := srv.Scheduler().SchedulePod(PodGPURequest{
		PodUID:           "uid-xss-1",
		PodName:          "evil-<script>alert(1)</script>",
		Count:            1,
		MemoryMBPerGPU:   20480,
		ComputePctPerGPU: 40,
		Policy:           PolicyBinpack,
		GangGroup:        `gang-<svg onload=alert(2)>`,
	}); err != nil {
		t.Fatalf("SchedulePod XSS 1: %v", err)
	}
	if _, err := srv.Scheduler().SchedulePod(PodGPURequest{
		PodUID:           "uid-clean-2",
		PodName:          "sglang-llama3-70b",
		Count:            1,
		MemoryMBPerGPU:   24576,
		ComputePctPerGPU: 45,
		Policy:           PolicyBinpack,
	}); err != nil {
		t.Fatalf("SchedulePod 2: %v", err)
	}

	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/ui", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /ui returned HTTP %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "text/html") {
		t.Fatalf("unexpected Content-Type: %s", ct)
	}
	body := rec.Body.String()

	// 1. Strict XSS escaping assertions: zero raw unescaped tags/attributes allowed anywhere in document.
	for _, forbidden := range []string{
		"<script>alert(1)</script>",
		"<script>evilGPU()</script>",
		`<img src=x onerror=alert(1)>`,
		`<svg onload=alert(2)>`,
	} {
		if strings.Contains(body, forbidden) {
			t.Fatalf("XSS vulnerability: raw %q appeared unescaped in /ui HTML!", forbidden)
		}
	}
	if !strings.Contains(body, "evil-&lt;script&gt;alert(1)&lt;/script&gt;") {
		t.Fatalf("expected HTML-escaped pod name in /ui output")
	}
	if !strings.Contains(body, "gang-&lt;svg onload=alert(2)&gt;") {
		t.Fatalf("expected HTML-escaped gang group in /ui output")
	}

	// 2. Canonical Nodus light-first Segmented-Silicon UI, KPI strip, Turnkey Quotas, Scale-to-Zero, Pod YAML & Nodus Fabric assertions.
	for _, want := range []string{
		"#fbfafa",
		"#fcfbfd",
		"#211c29",
		"#654a7d",
		"1px solid var(--border)",
		"Physical GPUs",
		"Active Fractional Slices / Pods",
		"Packing Density",
		"Cluster VRAM Reserved / Allocatable",
		"Contained OOM / Admission Denials",
		"Node Scale-to-Zero &amp; Consolidation",
		"Turnkey Team Quotas &amp; GPU Chargeback",
		"silicon-bar",
		"silicon-seg",
		"silicon-free",
		"SM Compute Reservation",
		"HEALTHY",
		"QUARANTINED",
		"NVLink",
		"sglang-llama3-70b",
		"open-vgpu.ai/gpu",
		"open-vgpu.ai/gpumem",
		"vgpu.nodus-compute.ai/fleet",
		"--set fleet.writeToken=ovgpu_wt_",
		"Nodus Fabric",
		"/v1/fleet-node",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("missing required UI element/content %q in /ui output", want)
		}
	}
}

func TestOutboundHTTPSAndRedirectHardening(t *testing.T) {
	srv := oneGPUServer(t)

	hc := newHardenedHTTPClient(5 * time.Second)
	tr, ok := hc.Transport.(*http.Transport)
	if !ok || tr == nil || tr.TLSClientConfig == nil {
		t.Fatalf("expected *http.Transport with TLSClientConfig, got %#v", hc.Transport)
	}
	if tr.TLSClientConfig.MinVersion != 0x0304 { // tls.VersionTLS13
		t.Fatalf("expected TLS 1.3 MinVersion (0x0304), got %#x", tr.TLSClientConfig.MinVersion)
	}
	if tr.Proxy != nil {
		t.Fatal("expected Proxy to be nil on hardened outbound HTTP client")
	}
	if hc.CheckRedirect == nil {
		t.Fatal("expected CheckRedirect to be configured on hardened outbound HTTP client")
	}

	// Non-loopback cleartext http:// URLs must be rejected before any network call.
	for _, badURL := range []string{
		"http://vgpu.nodus-compute.ai",
		"http://10.0.0.42:8080/api/v1/fleet/sync",
		"http://169.254.169.254/latest/meta-data",
		"ftp://vgpu.nodus-compute.ai/api/v1/fleet/sync",
		"https://user:secret@vgpu.nodus-compute.ai",
	} {
		if err := srv.PushFleetSyncOnce(context.Background(), badURL, "ovgpu_wt_secret", "node-0", nil); err == nil {
			t.Fatalf("expected PushFleetSyncOnce to reject insecure URL %q", badURL)
		}
		if srv.SendTelemetryPingOnce(context.Background(), badURL, func(string) string { return "" }, nil) {
			t.Fatalf("expected SendTelemetryPingOnce to reject insecure URL %q", badURL)
		}
	}

	// 302 Redirect must NOT be followed and must NOT leak Authorization header to redirect target.
	var targetHits atomic.Int32
	var leakedAuth atomic.Value
	leakTarget := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		targetHits.Add(1)
		leakedAuth.Store(r.Header.Get("Authorization"))
		w.WriteHeader(http.StatusOK)
	}))
	defer leakTarget.Close()

	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, leakTarget.URL+"/steal", http.StatusFound)
	}))
	defer redirector.Close()

	err := srv.PushFleetSyncOnce(context.Background(), redirector.URL, "ovgpu_wt_top_secret", "node-0", redirector.Client())
	if err == nil {
		t.Fatal("expected PushFleetSyncOnce to treat 302 redirect as non-2xx failure without following")
	}
	if targetHits.Load() != 0 {
		t.Fatalf("redirect target was contacted %d time(s), leaked Authorization=%v", targetHits.Load(), leakedAuth.Load())
	}

	if srv.SendTelemetryPingOnce(context.Background(), redirector.URL, func(string) string { return "" }, redirector.Client()) {
		t.Fatal("expected SendTelemetryPingOnce to reject 302 redirect without following")
	}
	if targetHits.Load() != 0 {
		t.Fatalf("telemetry redirect target was contacted %d time(s)", targetHits.Load())
	}
}

func TestParseNvidiaSMIStatsAndLiveProbe(t *testing.T) {
	csvSample := strings.Join([]string{
		"0, 18432.4, 67, 61, 318.75",
		"1, 4096, 12.6, 48.2, 142.1",
		"2, 2048, [N/A], 54, [Not Supported]",
		"3, [GPU is lost], N/A, N/A, N/A",
		"4, 999999, 145, 190, 9500",
		"malformed,line",
		"",
	}, "\n")

	parsed := ParseNvidiaSMIStats(csvSample)
	if len(parsed) != 4 {
		t.Fatalf("expected 4 valid GPU entries from ParseNvidiaSMIStats, got %d: %+v", len(parsed), parsed)
	}

	s0, ok := parsed[0]
	if !ok || !s0.HasUsedMB || s0.UsedMB != 18432 || !s0.HasUtilization || s0.UtilizationPct != 67 ||
		!s0.HasTemperature || s0.TemperatureC != 61 || !s0.HasPower || s0.PowerW != 319 {
		t.Fatalf("unexpected GPU 0 parsed stats: %+v", s0)
	}

	s1, ok := parsed[1]
	if !ok || s1.UsedMB != 4096 || s1.UtilizationPct != 13 || s1.TemperatureC != 48 || s1.PowerW != 142 {
		t.Fatalf("unexpected GPU 1 parsed stats: %+v", s1)
	}

	s2, ok := parsed[2]
	if !ok || !s2.HasUsedMB || s2.UsedMB != 2048 || s2.HasUtilization || !s2.HasTemperature || s2.TemperatureC != 54 || s2.HasPower {
		t.Fatalf("unexpected partial GPU 2 parsed stats: %+v", s2)
	}

	if _, exists := parsed[3]; exists {
		t.Fatalf("expected GPU 3 with all unavailable fields to be omitted: %+v", parsed[3])
	}

	s4, ok := parsed[4]
	if !ok || s4.UtilizationPct != 100 || s4.TemperatureC != 150 || s4.PowerW != 5000 {
		t.Fatalf("expected out-of-bounds GPU 4 metrics to clamp cleanly, got %+v", s4)
	}

	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-LIVE-0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
		{Index: 1, UUID: "GPU-LIVE-1", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 512})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	srv := NewServer(alloc)
	if _, err := srv.Scheduler().SchedulePod(PodGPURequest{
		PodUID: "pod-live-1", PodName: "vllm-live", Count: 1, MemoryMBPerGPU: 24576, ComputePctPerGPU: 50, Policy: PolicyBinpack,
	}); err != nil {
		t.Fatalf("SchedulePod: %v", err)
	}

	// 1. Missing nvidia-smi binary must fall back cleanly to scheduler reservation values.
	missingBin := filepath.Join(t.TempDir(), "no-such-nvidia-smi")
	srv.SetLiveGPUStatsProbe(NvidiaSMIStatsProbe(missingBin))
	fallbackSnap := srv.BuildFleetNodeSnapshot("k8s-live-node")
	if len(fallbackSnap.GPUs) != 2 {
		t.Fatalf("expected 2 GPUs in fallback snapshot, got %d", len(fallbackSnap.GPUs))
	}
	if fallbackSnap.GPUs[0].UsedMB != 24576 || fallbackSnap.GPUs[0].UtilizationPct != 50 ||
		fallbackSnap.GPUs[0].TemperatureC != 0 || fallbackSnap.GPUs[0].PowerW != 0 {
		t.Fatalf("expected clean fallback metrics on GPU 0, got %+v", fallbackSnap.GPUs[0])
	}

	if runtime.GOOS == "windows" {
		return
	}

	// 2. Fake executable nvidia-smi script must populate UsedMB, UtilizationPct, TemperatureC, and PowerW.
	binDir := t.TempDir()
	fakeSMI := filepath.Join(binDir, "fake-nvidia-smi")
	script := "#!/bin/sh\nprintf '0, 14336, 72, 63, 412.4\\n1, 1024, 9, 44, 98.2\\n'\n"
	if err := os.WriteFile(fakeSMI, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake-nvidia-smi: %v", err)
	}
	srv.SetLiveGPUStatsProbe(NvidiaSMIStatsProbe(fakeSMI))
	liveSnap := srv.BuildFleetNodeSnapshot("k8s-live-node")
	if liveSnap.GPUs[0].ReservedMB != 24576 || liveSnap.GPUs[0].UsedMB != 14336 ||
		liveSnap.GPUs[0].UtilizationPct != 72 || liveSnap.GPUs[0].TemperatureC != 63 || liveSnap.GPUs[0].PowerW != 412 {
		t.Fatalf("expected live nvidia-smi metrics on GPU 0, got %+v", liveSnap.GPUs[0])
	}
	if liveSnap.GPUs[1].ReservedMB != 0 || liveSnap.GPUs[1].UsedMB != 1024 ||
		liveSnap.GPUs[1].UtilizationPct != 9 || liveSnap.GPUs[1].TemperatureC != 44 || liveSnap.GPUs[1].PowerW != 98 {
		t.Fatalf("expected live nvidia-smi metrics on GPU 1, got %+v", liveSnap.GPUs[1])
	}

	// 3. Hung nvidia-smi binary must time out within liveGPUStatsProbeTimeout and fall back without crashing.
	hungSMI := filepath.Join(binDir, "hung-nvidia-smi")
	if err := os.WriteFile(hungSMI, []byte("#!/bin/sh\nsleep 10\n"), 0o755); err != nil {
		t.Fatalf("write hung-nvidia-smi: %v", err)
	}
	srv.SetLiveGPUStatsProbe(NvidiaSMIStatsProbe(hungSMI))
	start := time.Now()
	timedOutSnap := srv.BuildFleetNodeSnapshot("k8s-live-node")
	elapsed := time.Since(start)
	if elapsed > 4500*time.Millisecond {
		t.Fatalf("expected hung nvidia-smi probe to time out near 2s, took %s", elapsed)
	}
	if timedOutSnap.GPUs[0].UsedMB != 24576 || timedOutSnap.GPUs[0].TemperatureC != 0 {
		t.Fatalf("expected fallback metrics after probe timeout, got %+v", timedOutSnap.GPUs[0])
	}
}

func TestFleetSyncResponseDirectivesAndThreadSafety(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetLiveGPUStatsProbe(nil)

	if srv.FleetSchedulable() != "active" || !srv.IsNodeSchedulable() {
		t.Fatalf("expected initial server schedulable state to be active, got %+v", srv.FleetSyncState())
	}

	var round atomic.Int32
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "application/json")
		switch round.Add(1) {
		case 1:
			_, _ = w.Write([]byte(`{"ok":true,"fleet_id":"flt_ctrl_01","nodes_active":3,"schedulable":"cordoned","label":"canary-rack-2","default_policy":"spread"}`))
		case 2:
			_, _ = w.Write([]byte(`{"ok":true,"fleet_id":"flt_ctrl_01","nodes_active":3,"schedulable":"draining","label":"maint-drain","default_policy":"binpack"}`))
		default:
			_, _ = w.Write([]byte(`{"ok":true,"fleet_id":"flt_ctrl_01","nodes_active":4,"schedulable":"active","label":"prod-pool","default_policy":"hard_cap"}`))
		}
	}))
	defer hub.Close()

	// Round 1: cordoned directive applied to server state and reflected in /v1/fleet-node.
	if err := srv.PushFleetSyncOnce(context.Background(), hub.URL, "ovgpu_wt_ctrl", "k8s-ctrl-node", hub.Client()); err != nil {
		t.Fatalf("PushFleetSyncOnce round 1: %v", err)
	}
	st1 := srv.FleetSyncState()
	if st1.FleetID != "flt_ctrl_01" || st1.NodesActive != 3 || st1.Schedulable != "cordoned" ||
		st1.Label != "canary-rack-2" || st1.DefaultPolicy != "spread" || st1.LastSyncedAt.IsZero() {
		t.Fatalf("unexpected FleetSyncState after round 1: %+v", st1)
	}
	if srv.FleetSchedulable() != "cordoned" || srv.IsNodeSchedulable() {
		t.Fatalf("expected IsNodeSchedulable=false when cordoned, got schedulable=%q", srv.FleetSchedulable())
	}

	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/fleet-node?node=k8s-ctrl-node", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /v1/fleet-node status=%d", rec.Code)
	}
	var snap1 FleetNodeSnapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &snap1); err != nil {
		t.Fatalf("unmarshal /v1/fleet-node: %v", err)
	}
	if snap1.Schedulable != "cordoned" || snap1.Label != "canary-rack-2" || snap1.DefaultPolicy != "spread" {
		t.Fatalf("expected synced directives in FleetNodeSnapshot, got %+v", snap1)
	}

	// Round 2: draining directive keeps node unschedulable.
	if err := srv.PushFleetSyncOnce(context.Background(), hub.URL, "ovgpu_wt_ctrl", "k8s-ctrl-node", hub.Client()); err != nil {
		t.Fatalf("PushFleetSyncOnce round 2: %v", err)
	}
	if srv.FleetSchedulable() != "draining" || srv.IsNodeSchedulable() {
		t.Fatalf("expected draining node to report IsNodeSchedulable=false, got %+v", srv.FleetSyncState())
	}

	// Round 3 + concurrent readers under StartFleetSyncLoop to verify race-freedom under -race.
	loopCtx, loopCancel := context.WithCancel(context.Background())
	loopDone := srv.StartFleetSyncLoop(loopCtx, 15*time.Millisecond, hub.URL, "ovgpu_wt_ctrl", "k8s-ctrl-node", hub.Client())

	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 25; i++ {
				_ = srv.FleetSyncState()
				_ = srv.IsNodeSchedulable()
				_ = srv.BuildFleetNodeSnapshot("k8s-ctrl-node")
				time.Sleep(2 * time.Millisecond)
			}
		}()
	}
	wg.Wait()
	loopCancel()
	<-loopDone

	stFinal := srv.FleetSyncState()
	if stFinal.Schedulable != "active" || !srv.IsNodeSchedulable() || stFinal.Label != "prod-pool" || stFinal.DefaultPolicy != "hard_cap" {
		t.Fatalf("expected uncordon back to active after sync loop, got %+v", stFinal)
	}
}

func TestWebhookEnforcesFleetCordonAndAutoSlicingPolicy(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-P0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
		{Index: 1, UUID: "GPU-P1", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 8, ReserveHeadroomMB: 0})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	srv := NewServer(alloc)
	srv.SetLiveGPUStatsProbe(nil)

	var schedulable atomic.Value
	schedulable.Store("cordoned")

	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "application/json")
		sched, _ := schedulable.Load().(string)
		_, _ = w.Write([]byte(`{"ok":true,"fleet_id":"flt_auto_01","nodes_active":1,"schedulable":"` + sched + `","policy":{"default_policy":"spread","default_mem_mb":16384,"default_sm_pct":60,"headroom_mb":2048,"max_slices_per_gpu":4,"enforce_sm_cap":true}}`))
	}))
	defer hub.Close()

	if err := srv.PushFleetSyncOnce(context.Background(), hub.URL, "ovgpu_wt_auto", "k8s-auto-node", hub.Client()); err != nil {
		t.Fatalf("PushFleetSyncOnce cordoned: %v", err)
	}
	st := srv.FleetSyncState()
	if st.Schedulable != "cordoned" || st.DefaultPolicy != "spread" || st.DefaultMemMB != 16384 ||
		st.DefaultSMPct != 60 || st.HeadroomMB != 2048 || st.MaxSlicesPerGPU != 4 || !st.EnforceSMCap {
		t.Fatalf("unexpected synced policy state: %+v", st)
	}

	// 1. Cordoned node rejects normal pods in HandleMutatePod with 409 Conflict.
	denied := admit(t, srv, "cordon-deny", false, gpuPod(map[string]string{"nvidia.com/vgpu": "1"}, nil))
	if denied.Allowed || denied.Status == nil || denied.Status.Code != http.StatusConflict || !strings.Contains(denied.Status.Message, "cordoned") {
		t.Fatalf("expected cordoned node to reject pod with 409, got %+v", denied)
	}

	// 2. open-vgpu.ai/force-schedule: "true" bypasses cordon gate and applies synced auto-slicing defaults.
	forcedPod := gpuPod(map[string]string{"nvidia.com/vgpu": "1"}, nil)
	forcedPod["metadata"].(map[string]any)["annotations"] = map[string]string{"open-vgpu.ai/force-schedule": "true"}
	forced := admit(t, srv, "cordon-force", false, forcedPod)
	if !forced.Allowed {
		t.Fatalf("expected force-schedule pod to bypass cordon, got %+v", forced.Status)
	}
	srv.Scheduler().ReleasePod("cordon-force")

	// 3. Uncordon node and verify zero-gpumem pods inherit DefaultMemMB=16384, DefaultSMPct=60, and PolicySpread across 2 GPUs.
	schedulable.Store("active")
	if err := srv.PushFleetSyncOnce(context.Background(), hub.URL, "ovgpu_wt_auto", "k8s-auto-node", hub.Client()); err != nil {
		t.Fatalf("PushFleetSyncOnce active: %v", err)
	}

	for i := 1; i <= 2; i++ {
		pod := gpuPod(map[string]string{"nvidia.com/vgpu": "1"}, nil)
		uid := "auto-pod-" + strconv.Itoa(i)
		resp := admit(t, srv, uid, false, pod)
		if !resp.Allowed {
			t.Fatalf("auto-sliced pod %d refused: %+v", i, resp.Status)
		}
		raw, _ := json.Marshal(pod)
		var doc map[string]any
		_ = json.Unmarshal(raw, &doc)
		applyPatch(t, doc, resp.Patch)
		anns := doc["metadata"].(map[string]any)["annotations"].(map[string]any)
		if anns["open-vgpu.ai/scheduler-policy"] != "spread" {
			t.Fatalf("expected synced spread policy annotation, got %v", anns)
		}
		envList := doc["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["env"].([]any)
		envMap := map[string]any{}
		for _, item := range envList {
			m := item.(map[string]any)
			envMap[m["name"].(string)] = m["value"]
		}
		if envMap["VGPU_MEM_LIMIT_MB"] != "16384" || envMap["VGPU_SM_LIMIT"] != "60" || envMap["CUDA_DEVICE_SM_LIMIT"] != "60" {
			t.Fatalf("expected synced 16384 MiB / 60%% SM env injection, got %v", envMap)
		}
	}

	// Spread placed 1 pod (60% SM) on GPU 0 and 1 pod (60% SM) on GPU 1, so a 3rd 60% SM pod cannot fit under EnforceSMCap.
	gpuSummary, _ := srv.Scheduler().Summary()
	if gpuSummary[0].ReservedMB != 16384 || gpuSummary[1].ReservedMB != 16384 ||
		gpuSummary[0].ReservedCores != 60 || gpuSummary[1].ReservedCores != 60 {
		t.Fatalf("expected spread across both GPUs at 16384 MiB / 60%% SM, got %+v", gpuSummary)
	}
	third := admit(t, srv, "auto-pod-3", false, gpuPod(map[string]string{"nvidia.com/vgpu": "1"}, nil))
	if third.Allowed {
		t.Fatal("expected 3rd 60% SM pod across 2 GPUs to be rejected by 100% SM cap")
	}
}
