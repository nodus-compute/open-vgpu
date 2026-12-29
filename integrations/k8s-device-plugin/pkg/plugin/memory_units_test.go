package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	pluginapi "k8s.io/kubelet/pkg/apis/deviceplugin/v1beta1"
)

func unitServer(t *testing.T, unitMB uint64, gpuMB ...uint64) *Server {
	t.Helper()
	var gpus []PhysicalGPU
	for i, mb := range gpuMB {
		gpus = append(gpus, PhysicalGPU{Index: i, UUID: fmt.Sprintf("GPU-%d", i), Name: "NVIDIA L4", TotalMemoryMB: mb})
	}
	alloc, err := NewAllocator(gpus, Config{ReserveHeadroomMB: 1024, MemoryUnitMB: unitMB})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	return NewServer(alloc)
}

func limitsOf(t *testing.T, pod map[string]any, list string, i int) (limits, requests map[string]any) {
	t.Helper()
	res := pod["spec"].(map[string]any)[list].([]any)[i].(map[string]any)["resources"].(map[string]any)
	limits, _ = res["limits"].(map[string]any)
	requests, _ = res["requests"].(map[string]any)
	return limits, requests
}

// jsonPod round-trips a pod so patches apply to the types the API server would have.
func jsonPod(t *testing.T, raw string) map[string]any {
	t.Helper()
	var pod map[string]any
	if err := json.Unmarshal([]byte(raw), &pod); err != nil {
		t.Fatal(err)
	}
	return pod
}

func TestMemoryUnitInventory(t *testing.T) {
	srv := unitServer(t, 256, 24576, 8192)
	if srv.ResourceName() != "open-vgpu.ai/gpumem-units" {
		t.Fatalf("resource = %s", srv.ResourceName())
	}
	perGPU := map[int]int{}
	for _, d := range srv.SnapshotDevices() {
		perGPU[d.PhysicalIndex]++
		if d.MemoryLimitMB != 256 {
			t.Fatalf("unit %s stands for %d MiB", d.ID, d.MemoryLimitMB)
		}
	}
	if perGPU[0] != 92 || perGPU[1] != 28 {
		t.Fatalf("units per GPU = %v, want 92 and 28", perGPU)
	}
	for _, unit := range []uint64{1, 63, 16385} {
		if _, err := NewAllocator([]PhysicalGPU{{UUID: "GPU-0", TotalMemoryMB: 24576}}, Config{MemoryUnitMB: unit}); err == nil {
			t.Errorf("unit of %d MiB accepted", unit)
		}
	}
	// 16 GiB units do not fit into an 8 GiB GPU.
	if _, err := NewAllocator([]PhysicalGPU{{UUID: "GPU-0", TotalMemoryMB: 8192}}, Config{MemoryUnitMB: 16384}); err == nil {
		t.Error("a GPU smaller than one unit was accepted")
	}
}

func TestMemoryUnitAllocateSetsOneGPUsCap(t *testing.T) {
	srv := unitServer(t, 256, 24576, 24576)
	kp := NewKubeletPlugin(srv, t.TempDir())
	var all []string
	for _, d := range srv.SnapshotDevices() {
		all = append(all, d.ID)
	}
	pref, _ := kp.GetPreferredAllocation(context.Background(), &pluginapi.PreferredAllocationRequest{
		ContainerRequests: []*pluginapi.ContainerPreferredAllocationRequest{{AvailableDeviceIDs: all, AllocationSize: 12}},
	})
	resp, err := kp.Allocate(context.Background(), &pluginapi.AllocateRequest{
		ContainerRequests: []*pluginapi.ContainerAllocateRequest{{DevicesIDs: pref.ContainerResponses[0].DeviceIDs}},
	})
	if err != nil {
		t.Fatal(err)
	}
	env := resp.ContainerResponses[0].Envs
	if env["VGPU_MEM_LIMIT_MB"] != "3072" || env["CUDA_DEVICE_MEMORY_LIMIT"] != "3072m" || env["CUDA_VISIBLE_DEVICES"] != "GPU-0" {
		t.Fatalf("env = %v", env)
	}
	if env["VGPU_NAME"] != "open-vgpu-gpu0-m0000-x12" {
		t.Fatalf("VGPU_NAME = %q", env["VGPU_NAME"])
	}
	// Units the kubelet had to collect from two GPUs are refused, not turned into two half caps.
	_, err = srv.AllocateSafe([]string{"open-vgpu-gpu0-m0000", "open-vgpu-gpu1-m0000"})
	if err == nil || !strings.Contains(err.Error(), "no single GPU has 512 MiB free") {
		t.Fatalf("units from two GPUs: %v", err)
	}
}

func TestMemoryUnitWebhookTranslates(t *testing.T) {
	for name, tc := range map[string]struct {
		limits map[string]string
		want   string
	}{
		"exact":            {map[string]string{"open-vgpu.ai/gpumem": "4096"}, "16"},
		"rounds up":        {map[string]string{"nvidia.com/gpumem": "3k"}, "12"},
		"HAMi with a vgpu": {map[string]string{"nvidia.com/vgpu": "1", "nvidia.com/gpumem": "4097"}, "17"},
		"replaces a slice": {map[string]string{"open-vgpu.ai/gpu": "1", "open-vgpu.ai/gpumem": "1024"}, "4"},
	} {
		srv := unitServer(t, 256, 24576)
		limits := map[string]string{"cpu": "1"}
		for k, v := range tc.limits {
			limits[k] = v
		}
		raw, _ := json.Marshal(gpuPod(limits, []map[string]any{{"name": "LD_PRELOAD", "value": "/evil.so"}, {"name": "KEEP", "value": "1"}}))
		pod := jsonPod(t, string(raw))
		resp := admit(t, srv, "r", false, pod)
		if !resp.Allowed {
			t.Fatalf("%s: refused: %+v", name, resp.Status)
		}
		applyPatch(t, pod, resp.Patch)
		lim, req := limitsOf(t, pod, "containers", 0)
		if len(lim) != 2 || lim["cpu"] != "1" || lim[MemoryUnitResourceName] != tc.want || req[MemoryUnitResourceName] != tc.want {
			t.Errorf("%s: limits %v requests %v, want %s units", name, lim, req, tc.want)
		}
		spec := pod["spec"].(map[string]any)
		env := spec["containers"].([]any)[0].(map[string]any)["env"].([]any)
		if len(env) != 1 || env[0].(map[string]any)["name"] != "KEEP" {
			t.Errorf("%s: env = %v", name, env)
		}
		if spec["volumes"] != nil {
			t.Errorf("%s: added a volume: %v", name, spec["volumes"])
		}
	}
}

func TestMemoryUnitWebhookContainersAndAnnotations(t *testing.T) {
	srv := unitServer(t, 256, 24576)
	pod := jsonPod(t, `{"metadata":{},"spec":{
		"initContainers":[{"name":"warm","resources":{"limits":{"nvidia.com/gpumem":"512"}}}],
		"containers":[{"name":"llm","resources":{"limits":{"nvidia.com/gpumem":"8192"},"requests":{"nvidia.com/gpumem":"8192"}}},
			{"name":"log","env":[{"name":"CUDA_VISIBLE_DEVICES","value":""}],"resources":{}},
			{"name":"embed","resources":{"limits":{"open-vgpu.ai/gpumem":"2048"}}}]}}`)
	applyPatch(t, pod, admit(t, srv, "r", false, pod).Patch)
	for i, want := range []any{"32", nil, "8"} {
		lim, req := limitsOf(t, pod, "containers", i)
		if lim[MemoryUnitResourceName] != want || req[MemoryUnitResourceName] != want || req["nvidia.com/gpumem"] != nil {
			t.Errorf("container %d: limits %v requests %v, want %v", i, lim, req, want)
		}
	}
	if lim, _ := limitsOf(t, pod, "initContainers", 0); lim[MemoryUnitResourceName] != "2" {
		t.Errorf("init container: %v", lim)
	}
	if env := pod["spec"].(map[string]any)["containers"].([]any)[1].(map[string]any)["env"].([]any); len(env) != 1 {
		t.Errorf("a container without a GPU lost its env: %v", env)
	}

	pod = jsonPod(t, `{"metadata":{"annotations":{"open-vgpu.ai/gpumem":"1000","open-vgpu.ai/gpucores":"30"}},
		"spec":{"containers":[{"name":"a","resources":{}},{"name":"b","resources":{}}]}}`)
	resp := admit(t, srv, "r", false, pod)
	applyPatch(t, pod, resp.Patch)
	first, _ := limitsOf(t, pod, "containers", 0)
	second, _ := limitsOf(t, pod, "containers", 1)
	if first[MemoryUnitResourceName] != "4" || second != nil {
		t.Errorf("annotation: first %v second %v", first, second)
	}
	if len(resp.Warnings) != 1 || !strings.Contains(resp.Warnings[0], "gpucores is not reserved") {
		t.Errorf("warnings = %v", resp.Warnings)
	}
}

func TestMemoryUnitWebhookRefusesWhatItCannotHonour(t *testing.T) {
	srv := unitServer(t, 256, 24576)
	for want, limits := range map[string]map[string]string{
		"needs a size in MiB": {"nvidia.com/gpumem-percentage": "50"},
		"no size at all":      {"nvidia.com/vgpu": "1"},
		"asks for 2 GPUs":     {"nvidia.com/vgpu": "2", "nvidia.com/gpumem": "1024"},
		"minimum 128 MiB":     {"nvidia.com/gpumem": "64"},
		"use one":             {"nvidia.com/gpumem": "1024", MemoryUnitResourceName: "4"},
		"larger than any GPU": {"nvidia.com/gpumem": "18446744073709551615"},
	} {
		resp := admit(t, srv, "r", false, gpuPod(limits, nil))
		if resp.Allowed || resp.Status == nil || !strings.Contains(resp.Status.Message, want) {
			t.Errorf("%v: allowed=%v status=%+v, want %q", limits, resp.Allowed, resp.Status, want)
		}
	}
	pod := gpuPod(map[string]string{"nvidia.com/gpumem": "1024"}, nil)
	pod["metadata"] = map[string]any{"annotations": map[string]string{"nvidia.com/use-gputype": "A100"}}
	if resp := admit(t, srv, "r", false, pod); resp.Allowed {
		t.Error("a GPU type the scheduler cannot see was accepted")
	}
	if resp := admit(t, srv, "r", false, gpuPod(map[string]string{ResourceName: "1"}, nil)); !resp.Allowed || len(resp.Warnings) != 1 {
		t.Errorf("slice request: allowed=%v warnings=%v", resp.Allowed, resp.Warnings)
	}
}

// Issue #78: the webhook held a reservation for every pod it saw, on whichever node answered.
func TestMemoryUnitWebhookKeepsNoState(t *testing.T) {
	srv := unitServer(t, 256, 8192)
	for i := 0; i < 50; i++ { // far more than one node has
		if resp := admit(t, srv, fmt.Sprint(i), false, gpuPod(map[string]string{"nvidia.com/gpumem": "6000"}, nil)); !resp.Allowed {
			t.Fatalf("pod %d refused by a node that will not run it: %+v", i, resp.Status)
		}
	}
	if gpus, pods := srv.Scheduler().Summary(); len(pods) != 0 || gpus[0].ReservedMB != 0 {
		t.Fatalf("webhook reserved memory: %d pods, %+v", len(pods), gpus[0])
	}
}

func TestMemoryUnitMetricsStaySmall(t *testing.T) {
	srv := unitServer(t, 64, 81920)
	rec := httptest.NewRecorder()
	srv.MetricsHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if n := strings.Count(rec.Body.String(), "\n"); n > 20 {
		t.Fatalf("%d metric lines for one GPU", n)
	}
}

// unitKubelet plays the kubelet: it hands out offered units that are not in use, and asks for a preference.
type unitKubelet struct {
	t    *testing.T
	k    *KubeletPlugin
	used map[string]bool
}

// offered returns the free units the plugin offers, per GPU.
func (u *unitKubelet) offered() (ids []string, perGPU map[int]int) {
	perGPU = map[int]int{}
	withheld := u.k.srv.withheldUnits()
	for _, d := range u.k.srv.SnapshotDevices() {
		if d.Healthy && !withheld[d.ID] && !u.used[d.ID] {
			ids = append(ids, d.ID)
			perGPU[d.PhysicalIndex]++
		}
	}
	return ids, perGPU
}

func (u *unitKubelet) start(units int) ([]string, error) {
	u.t.Helper()
	free, _ := u.offered()
	if len(free) < units {
		u.t.Fatalf("scheduler would not have sent %d units here, %d are offered", units, len(free))
	}
	pref, err := u.k.GetPreferredAllocation(context.Background(), &pluginapi.PreferredAllocationRequest{
		ContainerRequests: []*pluginapi.ContainerPreferredAllocationRequest{{AvailableDeviceIDs: free, AllocationSize: int32(units)}}})
	if err != nil {
		u.t.Fatal(err)
	}
	ids := pref.ContainerResponses[0].DeviceIDs
	_, err = u.k.Allocate(context.Background(), &pluginapi.AllocateRequest{
		ContainerRequests: []*pluginapi.ContainerAllocateRequest{{DevicesIDs: ids}}})
	if err == nil {
		for _, id := range ids {
			u.used[id] = true
		}
	}
	return ids, err
}

func (u *unitKubelet) stop(ids []string) {
	for _, id := range ids {
		delete(u.used, id)
	}
}

func TestMemoryUnitsOfferOneGPUAfterASplitRefusal(t *testing.T) {
	k := NewKubeletPlugin(unitServer(t, 256, 24576, 24576), t.TempDir()) // 92 units each
	k.splitWait = 0
	u := &unitKubelet{t: t, k: k, used: map[string]bool{}}
	want := func(when string, gpu0, gpu1 int) {
		t.Helper()
		if _, got := u.offered(); got[0] != gpu0 || got[1] != gpu1 {
			t.Fatalf("%s: offered %v, want %d and %d", when, got, gpu0, gpu1)
		}
	}
	must := func(units int) []string {
		t.Helper()
		ids, err := u.start(units)
		if err != nil {
			t.Fatal(err)
		}
		return ids
	}
	must(56)
	second := must(56)
	want("no refusal yet", 36, 36)

	changed := k.srv.devicesChanged()
	if _, err := u.start(60); err == nil || !strings.Contains(err.Error(), "no single GPU") {
		t.Fatalf("60 units fit no GPU, got %v", err)
	}
	select {
	case <-changed:
	default:
		t.Fatal("the kubelet is not told")
	}
	want("after the refusal the scheduler sees what one GPU has", 36, 0)

	small := must(30)
	want("the offer moves to the GPU with more room", 0, 36)
	u.stop(small)

	// The freed units join the ones on offer, although they are on two GPUs. A refusal sorts that out.
	u.stop(second)
	if _, err := u.start(120); err == nil {
		t.Fatal("120 units fit no GPU")
	}
	want("the emptied GPU is on offer", 0, 92)
	must(60)
	want("the pod that waited runs", 36, 0)

	// A GPU that fails while its units are on offer makes way for the other one.
	k.srv.SetGPUHealth(0, false)
	want("GPU 0 failed", 0, 32)

	// Withholding ends by itself.
	k.srv.mu.Lock()
	k.srv.hold.timer.Reset(0)
	changed = k.srv.changed
	k.srv.mu.Unlock()
	<-changed
	k.srv.SetGPUHealth(0, true)
	want("withholding is over", 36, 32)
}

func TestMemoryUnitSplitRefusalWaits(t *testing.T) {
	k := NewKubeletPlugin(unitServer(t, 256, 4096, 4096), t.TempDir())
	k.splitWait = time.Hour
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := k.Allocate(ctx, &pluginapi.AllocateRequest{ContainerRequests: []*pluginapi.ContainerAllocateRequest{
			{DevicesIDs: []string{"open-vgpu-gpu0-m0000", "open-vgpu-gpu1-m0000"}}}})
		done <- err
	}()
	select {
	case err := <-done:
		t.Fatalf("refused before the kubelet can publish the lower number: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	cancel()
	if err := <-done; err == nil {
		t.Fatal("split units were allocated")
	}
}

func TestSlicesAreNeverWithheld(t *testing.T) {
	alloc, err := NewAllocator([]PhysicalGPU{{Index: 0, UUID: "GPU-0", TotalMemoryMB: 24576}, {Index: 1, UUID: "GPU-1", TotalMemoryMB: 24576}},
		Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatal(err)
	}
	u := &unitKubelet{t: t, k: NewKubeletPlugin(NewServer(alloc), t.TempDir()), used: map[string]bool{}}
	if _, err := u.start(6); err != nil { // slices may span GPUs
		t.Fatal(err)
	}
	if _, got := u.offered(); got[0]+got[1] != 2 || u.k.srv.withheldUnits() != nil {
		t.Fatalf("offered %v", got)
	}
}
