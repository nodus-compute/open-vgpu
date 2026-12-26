package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestServerUnixSocketHealthIsolationCDIAndMetrics(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
		{Index: 1, UUID: "GPU-1", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 2, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	srv := NewServer(alloc)

	dir := t.TempDir()
	sock := filepath.Join(dir, "open-vgpu.sock")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errCh := make(chan error, 1)
	go func() { errCh <- srv.ServeUnix(ctx, sock) }()

	client := &http.Client{
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", sock)
			},
		},
		Timeout: 5 * time.Second,
	}

	// Wait for socket ready
	var resp *http.Response
	for i := 0; i < 40; i++ {
		resp, err = client.Get("http://unix/healthz")
		if err == nil {
			resp.Body.Close()
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("server failed to start on unix socket: %v", err)
	}

	// 1. Mark GPU 1 unhealthy -> GPU 0 slices MUST stay healthy & allocatable (unlike HAMi node crash!)
	srv.SetGPUHealth(1, false)
	cdiPath := filepath.Join(dir, "open-vgpu.json")
	if err := srv.WriteCDISpec(cdiPath); err != nil {
		t.Fatalf("WriteCDISpec: %v", err)
	}
	cdiRaw, err := os.ReadFile(cdiPath)
	if err != nil {
		t.Fatalf("read CDI: %v", err)
	}
	var cdiDoc struct {
		CDIVersion string `json:"cdiVersion"`
		Devices    []struct {
			Name           string `json:"name"`
			ContainerEdits struct {
				Env []string `json:"env"`
			} `json:"containerEdits"`
		} `json:"devices"`
	}
	if err := json.Unmarshal(cdiRaw, &cdiDoc); err != nil {
		t.Fatalf("parse CDI: %v", err)
	}
	if cdiDoc.CDIVersion != "0.6.0" || len(cdiDoc.Devices) != 2 {
		t.Fatalf("expected only 2 healthy GPU0 slices in CDI, got %+v", cdiDoc)
	}
	for _, d := range cdiDoc.Devices {
		if strings.Contains(d.Name, "gpu1") {
			t.Fatalf("unhealthy gpu1 leaked into CDI: %+v", d)
		}
		env := strings.Join(d.ContainerEdits.Env, "\n") + "\n"
		if !strings.Contains(env, "CUDA_VISIBLE_DEVICES=GPU-0\n") || !strings.Contains(env, "NVIDIA_VISIBLE_DEVICES=GPU-0\n") {
			t.Fatalf("CDI device must select its GPU by UUID: %+v", d)
		}
	}

	// 2. Allocating healthy GPU 0 slice succeeds & includes HAMi drop-in env compat
	reqBody := []byte(`{"device_ids":["open-vgpu-gpu0-s00"]}`)
	resp, err = client.Post("http://unix/v1/allocate", "application/json", bytes.NewReader(reqBody))
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("allocate GPU0 failed: err=%v resp=%v", err, resp)
	}
	var gotSpec AllocationSpec
	if err := json.NewDecoder(resp.Body).Decode(&gotSpec); err != nil {
		t.Fatalf("decode spec: %v", err)
	}
	resp.Body.Close()
	if gotSpec.Env["CUDA_DEVICE_MEMORY_LIMIT"] != "40448m" || gotSpec.Env["VGPU_MEM_LIMIT_MB"] != "40448" {
		t.Fatalf("unexpected allocation env: %+v", gotSpec.Env)
	}

	// 3. Allocating unhealthy GPU 1 slice MUST fail closed (HTTP 400) & increment denials metric
	resp, err = client.Post("http://unix/v1/allocate", "application/json", bytes.NewReader([]byte(`{"device_ids":["open-vgpu-gpu1-s00"]}`)))
	if err != nil || resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected unhealthy GPU1 allocation refused (400), got err=%v resp=%v", err, resp)
	}
	resp.Body.Close()

	// 4. Verify Prometheus /metrics matches Grafana dashboard queries
	resp, err = client.Get("http://unix/metrics")
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("/metrics failed: err=%v", err)
	}
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	resp.Body.Close()
	metrics := buf.String()
	for _, want := range []string{"open_vgpu_slice_mem_limit_bytes", "open_vgpu_active_slices", "open_vgpu_oom_denied_total 1"} {
		if !strings.Contains(metrics, want) {
			t.Fatalf("missing metric %q in:\n%s", want, metrics)
		}
	}

	cancel()
	if err := <-errCh; err != nil {
		t.Fatalf("ServeUnix exit error: %v", err)
	}
}
