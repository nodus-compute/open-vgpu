package plugin

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	pluginapi "k8s.io/kubelet/pkg/apis/deviceplugin/v1beta1"
)

var twoGPUs = []PhysicalGPU{
	{Index: 0, UUID: "GPU-aaaa", TotalMemoryMB: 81920},
	{Index: 1, UUID: "GPU-bbbb", TotalMemoryMB: 81920},
}

func TestParseGPUProbe(t *testing.T) {
	for name, tc := range map[string]struct {
		out  string
		gpus []PhysicalGPU
		want map[int]bool
	}{
		"both answer":      {"0, GPU-aaaa, 81559\n1, GPU-bbbb, 81559\n", twoGPUs, map[int]bool{0: true, 1: true}},
		"row missing":      {"0, GPU-aaaa, 81559\n", twoGPUs, map[int]bool{0: true, 1: false}},
		"lost GPU row":     {"0, GPU-aaaa, 81559\n1, GPU-bbbb, [GPU is lost]\n", twoGPUs, map[int]bool{0: true, 1: false}},
		"error text only":  {"Unable to determine the device handle for GPU0000:3B:00.0: Unknown Error\n", twoGPUs, map[int]bool{0: false, 1: false}},
		"no output":        {"", twoGPUs, map[int]bool{0: false, 1: false}},
		"zero memory":      {"0, GPU-aaaa, 0\n1, GPU-bbbb, 81559\n", twoGPUs, map[int]bool{0: false, 1: true}},
		"index moved":      {"0, GPU-bbbb, 81559\n", twoGPUs, map[int]bool{0: false, 1: true}}, // GPU 0 gone, GPU 1 renumbered
		"no UUID uses idx": {"1, , 24576\n", []PhysicalGPU{{Index: 0}, {Index: 1}}, map[int]bool{0: false, 1: true}},
	} {
		if got := ParseGPUProbe(tc.out, tc.gpus); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: got %v, want %v", name, got, tc.want)
		}
	}
}

// fakeSMI writes a stand-in nvidia-smi whose behaviour is read from a state file on every call.
// One line per GPU: "<uuid> ok|lost|gone|hang|fail".
//   - lost: the row is printed with an error in place of the memory size
//   - gone: no row, exit 0
//   - fail: any call that touches this GPU exits 9 without output
//   - hang: any call that touches this GPU sleeps
func fakeSMI(t *testing.T) (command string, set func(state string)) {
	t.Helper()
	dir := t.TempDir()
	state := filepath.Join(dir, "state")
	script := `#!/bin/sh
only=""
for a in "$@"; do case "$a" in --id=*) only="${a#--id=}";; esac; done
i=0
while read -r uuid st; do
  if [ -z "$only" ] || [ "$only" = "$uuid" ]; then
    case "$st" in
      ok) echo "$i, $uuid, 81559";;
      lost) echo "$i, $uuid, [GPU is lost]";;
      fail) exit 9;;
      hang) exec sleep 60;;
    esac
  fi
  i=$((i+1))
done < "` + state + `"
`
	command = filepath.Join(dir, "nvidia-smi")
	if err := os.WriteFile(command, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return command, func(s string) {
		tmp := state + ".tmp"
		if err := os.WriteFile(tmp, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(tmp, state); err != nil {
			t.Fatal(err)
		}
	}
}

func TestNvidiaSMIProbeKeepsHealthyGPUsWhenOneBreaksTheWholeCall(t *testing.T) {
	command, set := fakeSMI(t)
	probe := NvidiaSMIProbe(command)
	for state, want := range map[string]map[int]bool{
		"GPU-aaaa ok\nGPU-bbbb ok\n":   {0: true, 1: true},
		"GPU-aaaa ok\nGPU-bbbb lost\n": {0: true, 1: false},
		"GPU-aaaa gone\nGPU-bbbb ok\n": {0: false, 1: true},
		// The call for all GPUs fails or hangs; asking each GPU on its own still finds the good one.
		"GPU-aaaa ok\nGPU-bbbb fail\n":   {0: true, 1: false},
		"GPU-aaaa hang\nGPU-bbbb ok\n":   {0: false, 1: true},
		"GPU-aaaa fail\nGPU-bbbb fail\n": {0: false, 1: false},
	} {
		set(state)
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		start := time.Now()
		got := probe(ctx, twoGPUs)
		cancel()
		if !reflect.DeepEqual(got, want) {
			t.Errorf("state %q: got %v, want %v", state, got, want)
		}
		if d := time.Since(start); d > 4*time.Second {
			t.Errorf("state %q: probe took %v, past its 2s deadline", state, d)
		}
	}
	// A missing binary must read as "nothing answers", not as healthy.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if got := NvidiaSMIProbe(filepath.Join(t.TempDir(), "missing"))(ctx, twoGPUs); got[0] || got[1] {
		t.Errorf("missing nvidia-smi reported healthy GPUs: %v", got)
	}
}

// scriptedProbe returns the next scripted answer on each call, then repeats the last one.
type scriptedProbe struct {
	mu    sync.Mutex
	steps []map[int]bool
	calls int
}

func (p *scriptedProbe) probe(context.Context, []PhysicalGPU) map[int]bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	i := p.calls
	if i >= len(p.steps) {
		i = len(p.steps) - 1
	}
	p.calls++
	return p.steps[i]
}

func (p *scriptedProbe) count() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.calls
}

func newTwoGPUServer(t *testing.T) *Server {
	t.Helper()
	alloc, err := NewAllocator(twoGPUs, Config{SlicesPerGPU: 2, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	return NewServer(alloc)
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func TestHealthMonitorDebouncesIsolatesAndRecovers(t *testing.T) {
	srv := newTwoGPUServer(t)
	up, down := map[int]bool{0: true, 1: true}, map[int]bool{0: true, 1: false}
	p := &scriptedProbe{steps: []map[int]bool{
		up, down, down, up, // two bad probes then a good one: not enough to change anything
		down, down, down, // three in a row: GPU 1 goes unhealthy
		up, up, down, // recovery is debounced the same way
		up, up, up,
	}}
	var changes []string
	var mu sync.Mutex
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go (&HealthMonitor{Server: srv, Probe: p.probe, Interval: 5 * time.Millisecond, OnChange: func() {
		mu.Lock()
		defer mu.Unlock()
		state := "gpu1-down"
		if srv.GPUHealthy(1) {
			state = "gpu1-up"
		}
		changes = append(changes, state)
		if !srv.GPUHealthy(0) {
			changes = append(changes, "gpu0-touched")
		}
	}}).Run(ctx)

	waitFor(t, "probe 4", func() bool { return p.count() >= 5 })
	if !srv.GPUHealthy(1) {
		t.Fatal("GPU 1 marked unhealthy after 2 bad probes, expected 3 in a row")
	}
	waitFor(t, "GPU 1 unhealthy", func() bool { return !srv.GPUHealthy(1) })
	if n := p.count(); n < 7 {
		t.Fatalf("GPU 1 marked unhealthy after %d probes, expected the 7th", n)
	}
	for _, d := range srv.SnapshotDevices() {
		if d.Healthy != (d.PhysicalIndex == 0) {
			t.Fatalf("expected only GPU 0 slices healthy, got %+v", d)
		}
	}
	if _, err := srv.AllocateSafe([]string{"open-vgpu-gpu1-s00"}); err == nil {
		t.Fatal("allocation on the failed GPU was not refused")
	}
	if _, err := srv.AllocateSafe([]string{"open-vgpu-gpu0-s00"}); err != nil {
		t.Fatalf("allocation on the healthy sibling refused: %v", err)
	}
	waitFor(t, "GPU 1 healthy again", func() bool { return srv.GPUHealthy(1) })
	if n := p.count(); n < 13 {
		t.Fatalf("GPU 1 recovered after %d probes, expected the 13th", n)
	}
	waitFor(t, "second OnChange", func() bool { mu.Lock(); defer mu.Unlock(); return len(changes) >= 2 })
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(changes, ",") != "gpu1-down,gpu1-up" {
		t.Fatalf("unexpected changes: %v", changes)
	}
}

func TestHealthMonitorTreatsAStuckProbeAsFailureAndRecovers(t *testing.T) {
	srv := newTwoGPUServer(t)
	release := make(chan struct{})
	var mu sync.Mutex
	calls := 0
	probe := func(context.Context, []PhysicalGPU) map[int]bool {
		mu.Lock()
		calls++
		first := calls == 1
		mu.Unlock()
		if first {
			<-release // blocked in the driver: ignores its context
		}
		return map[int]bool{0: true, 1: true}
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	m := &HealthMonitor{Server: srv, Probe: probe, Interval: 5 * time.Millisecond, Threshold: 2}
	m.stuckGrace = 5 * time.Millisecond
	go m.Run(ctx)

	waitFor(t, "both GPUs unhealthy", func() bool { return !srv.GPUHealthy(0) && !srv.GPUHealthy(1) })
	mu.Lock()
	if calls != 1 {
		t.Fatalf("%d probes started while the first one was stuck, expected 1", calls)
	}
	mu.Unlock()
	close(release)
	waitFor(t, "both GPUs healthy", func() bool { return srv.GPUHealthy(0) && srv.GPUHealthy(1) })
}

// The whole path the kubelet sees: nvidia-smi stops reporting a GPU, its slices go Unhealthy on the
// open ListAndWatch stream, the CDI spec drops them, and both come back when the GPU does.
func TestGPUFailureReachesKubeletAndCDI(t *testing.T) {
	dir := t.TempDir()
	kubelet := startFakeKubelet(t, dir)
	srv, kp, _ := startKubeletPlugin(t, dir)
	kubelet.waitRegister(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	stream, err := dialPlugin(t, kp.SocketPath()).ListAndWatch(ctx, &pluginapi.Empty{})
	if err != nil {
		t.Fatalf("ListAndWatch: %v", err)
	}
	if got := recvHealth(t, stream); got["open-vgpu-gpu1-s00"] != pluginapi.Healthy {
		t.Fatalf("unexpected first device list: %v", got)
	}

	command, set := fakeSMI(t)
	set("GPU-0 ok\nGPU-1 ok\n")
	cdi := filepath.Join(dir, "cdi", "open-vgpu.json")
	go (&HealthMonitor{Server: srv, Probe: NvidiaSMIProbe(command), Interval: 20 * time.Millisecond, OnChange: func() {
		if err := srv.WriteCDISpec(cdi); err != nil {
			t.Errorf("WriteCDISpec: %v", err)
		}
	}}).Run(ctx)

	set("GPU-0 ok\nGPU-1 lost\n")
	got := recvHealth(t, stream)
	if got["open-vgpu-gpu1-s00"] != pluginapi.Unhealthy || got["open-vgpu-gpu1-s01"] != pluginapi.Unhealthy ||
		got["open-vgpu-gpu0-s00"] != pluginapi.Healthy || got["open-vgpu-gpu0-s01"] != pluginapi.Healthy {
		t.Fatalf("expected only GPU 1 slices unhealthy, got %v", got)
	}
	waitFor(t, "CDI without GPU 1", func() bool {
		raw, err := os.ReadFile(cdi)
		return err == nil && strings.Contains(string(raw), "open-vgpu-gpu0-s00") && !strings.Contains(string(raw), "open-vgpu-gpu1")
	})

	set("GPU-0 ok\nGPU-1 ok\n")
	if got := recvHealth(t, stream); got["open-vgpu-gpu1-s00"] != pluginapi.Healthy {
		t.Fatalf("recovery not streamed: %v", got)
	}
	waitFor(t, "CDI with GPU 1 back", func() bool {
		raw, err := os.ReadFile(cdi)
		return err == nil && strings.Contains(string(raw), "open-vgpu-gpu1-s01")
	})
}
