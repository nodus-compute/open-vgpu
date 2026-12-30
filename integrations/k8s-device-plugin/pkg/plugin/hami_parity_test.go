package plugin

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMultiCardHeterogeneousFractionalPartitioning(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
		{Index: 1, UUID: "GPU-1", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	// Request 2 slices on GPU 0 (40,448 MiB) + 1 slice on GPU 1 (20,224 MiB) in one container!
	spec, err := alloc.Allocate([]string{"open-vgpu-gpu0-s00", "open-vgpu-gpu0-s01", "open-vgpu-gpu1-s00"})
	if err != nil {
		t.Fatalf("multi-card Allocate failed: %v", err)
	}
	if spec.Env["CUDA_VISIBLE_DEVICES"] != "GPU-0,GPU-1" || spec.Env["NVIDIA_VISIBLE_DEVICES"] != "GPU-0,GPU-1" {
		t.Fatalf("expected CUDA_VISIBLE_DEVICES=GPU-0,GPU-1, got %+v", spec.Env)
	}
	if spec.Env["CUDA_DEVICE_MEMORY_LIMIT_0"] != "40448m" || spec.Env["CUDA_DEVICE_MEMORY_LIMIT_1"] != "20224m" {
		t.Fatalf("unexpected per-ordinal caps: %+v", spec.Env)
	}
	if spec.Env["VGPU_MEM_LIMIT_MB"] != "" {
		t.Fatalf("multi-card heterogeneous spec must not set single global VGPU_MEM_LIMIT_MB: %+v", spec.Env)
	}
	foundDev0, foundDev1 := false, false
	for _, dn := range spec.Devices {
		if dn.HostPath == "/dev/nvidia0" {
			foundDev0 = true
		}
		if dn.HostPath == "/dev/nvidia1" {
			foundDev1 = true
		}
		if strings.Contains(dn.HostPath, "infiniband") || strings.Contains(dn.HostPath, "rdma") {
			t.Fatalf("RDMA device leaked into multi-card spec: %+v", dn)
		}
	}
	if !foundDev0 || !foundDev1 {
		t.Fatalf("missing /dev/nvidia0 or /dev/nvidia1 in %+v", spec.Devices)
	}
}

func TestSchedulerBinpackSpreadNVLinkTopologyAndVolcanoKueueGang(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-A", Name: "NVIDIA H100 80GB", TotalMemoryMB: 81920, NUMANode: 0, NVLinkPeers: []int{2}},
		{Index: 1, UUID: "GPU-B", Name: "NVIDIA H100 80GB", TotalMemoryMB: 81920, NUMANode: 1, NVLinkPeers: []int{3}},
		{Index: 2, UUID: "GPU-C", Name: "NVIDIA H100 80GB", TotalMemoryMB: 81920, NUMANode: 0, NVLinkPeers: []int{0}},
	}
	sched, err := NewScheduler(gpus, 1024, DefaultHostShimPath)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}

	// 1. Place 20 GiB pod on GPU-A -> GPU-A now has 60,416 MiB free vs 80,896 MiB on B & C.
	d1, err := sched.SchedulePod(PodGPURequest{
		PodUID: "pod-1", PodName: "seed", Count: 1, MemoryMBPerGPU: 20480, ComputePctPerGPU: 40,
		Policy: PolicyBinpack, UseGPUUUIDs: map[string]bool{"GPU-A": true},
	})
	if err != nil || d1.GPUIndices[0] != 0 {
		t.Fatalf("seed placement failed: dec=%+v err=%v", d1, err)
	}
	if d1.Spec.Env["VGPU_SM_LIMIT"] != "40" || d1.Spec.Env["VGPU_COMPUTE_PCT"] != "40" || d1.Spec.Env["CUDA_DEVICE_SM_LIMIT"] != "40" {
		t.Fatalf("expected VGPU_SM_LIMIT=40 injected for ComputePctPerGPU=40, got %+v", d1.Spec.Env)
	}

	// 2. Binpack MUST pack next 20 GiB pod onto GPU 0 (tightest remaining free VRAM = 39,936 MiB)!
	d2, err := sched.SchedulePod(PodGPURequest{
		PodUID: "pod-2", PodName: "binpack-2", Count: 1, MemoryMBPerGPU: 20480, ComputePctPerGPU: 30, Policy: PolicyBinpack,
	})
	if err != nil || d2.GPUIndices[0] != 0 {
		t.Fatalf("expected binpack onto GPU 0, got %+v err=%v", d2, err)
	}

	// 3. Spread MUST place next 20 GiB pod onto GPU 1 (full 80,896 MiB free)!
	d3, err := sched.SchedulePod(PodGPURequest{
		PodUID: "pod-3", PodName: "spread-3", Count: 1, MemoryMBPerGPU: 20480, ComputePctPerGPU: 30, Policy: PolicySpread,
	})
	if err != nil || d3.GPUIndices[0] != 1 {
		t.Fatalf("expected spread onto GPU 1, got %+v err=%v", d3, err)
	}

	// Release pods 1..3 so all 3 GPUs are completely empty for NVLink topology test
	for _, id := range []string{"pod-1", "pod-2", "pod-3"} {
		if !sched.ReleasePod(id) {
			t.Fatalf("ReleasePod(%s) returned false", id)
		}
	}

	// 4. Multi-GPU (Count=2) MUST prefer NVLink + same-NUMA pair (GPU 0 & GPU 2) over GPU 0 & GPU 1!
	dNV, err := sched.SchedulePod(PodGPURequest{
		PodUID: "pod-tp2", PodName: "vllm-tp2", Count: 2, MemoryMBPerGPU: 32768, ComputePctPerGPU: 50,
	})
	if err != nil || len(dNV.GPUIndices) != 2 || dNV.GPUIndices[0] != 0 || dNV.GPUIndices[1] != 2 {
		t.Fatalf("expected NVLink pair [0, 2], got %+v err=%v", dNV, err)
	}
	sched.ReleasePod("pod-tp2")

	// 5. Volcano / Kueue Atomic Gang Scheduling: 4 members each needing 60 GiB on a 3-GPU node (minMember=4)
	// MUST fail and atomically roll back ALL partial reservations!
	members := []PodGPURequest{
		{PodUID: "g-1", PodName: "g-1", Count: 1, MemoryMBPerGPU: 61440},
		{PodUID: "g-2", PodName: "g-2", Count: 1, MemoryMBPerGPU: 61440},
		{PodUID: "g-3", PodName: "g-3", Count: 1, MemoryMBPerGPU: 61440},
		{PodUID: "g-4", PodName: "g-4", Count: 1, MemoryMBPerGPU: 61440},
	}
	if _, err := sched.ScheduleGang("volcano-pg-1", 4, members); err == nil {
		t.Fatal("expected impossible 4x60GiB gang on 3x80GiB node to fail closed")
	}
	sums, activePods := sched.Summary()
	if len(activePods) != 0 {
		t.Fatalf("gang rollback leaked reservations: %+v", activePods)
	}
	for _, g := range sums {
		if g.ReservedMB != 0 || g.ReservedCores != 0 {
			t.Fatalf("gang rollback leaked GPU reservation: %+v", g)
		}
	}

	// 3-member gang fits cleanly -> atomic admission succeeds!
	admitted, err := sched.ScheduleGang("kueue-wl-1", 3, members[:3])
	if err != nil || len(admitted) != 3 {
		t.Fatalf("expected 3-member gang to succeed, got len=%d err=%v", len(admitted), err)
	}
	for _, dec := range admitted {
		sched.ReleasePod(dec.PodUID)
	}

	// 6. Native open-vgpu.ai/gpucores < 100 injects VGPU_SM_LIMIT, whereas 100 leaves it unset.
	reqSub, matched, err := ParsePodGPURequest("pod-sm-35", "native-sm", map[string]string{
		"open-vgpu.ai/gpu":      "1",
		"open-vgpu.ai/gpumem":   "4096",
		"open-vgpu.ai/gpucores": "35",
	}, nil)
	if err != nil || !matched {
		t.Fatalf("ParsePodGPURequest(gpucores=35) failed: matched=%v err=%v", matched, err)
	}
	decSub, err := sched.SchedulePod(reqSub)
	if err != nil || decSub.Spec.Env["VGPU_SM_LIMIT"] != "35" {
		t.Fatalf("expected VGPU_SM_LIMIT=35 for open-vgpu.ai/gpucores=35, got dec=%+v err=%v", decSub, err)
	}
	sched.ReleasePod("pod-sm-35")

	reqFull, matched, err := ParsePodGPURequest("pod-sm-100", "native-full", map[string]string{
		"open-vgpu.ai/gpu":      "1",
		"open-vgpu.ai/gpumem":   "4096",
		"open-vgpu.ai/gpucores": "100",
	}, nil)
	if err != nil || !matched {
		t.Fatalf("ParsePodGPURequest(gpucores=100) failed: matched=%v err=%v", matched, err)
	}
	decFull, err := sched.SchedulePod(reqFull)
	if err != nil || decFull.Spec.Env["VGPU_SM_LIMIT"] != "" {
		t.Fatalf("expected no VGPU_SM_LIMIT when gpucores=100, got dec=%+v err=%v", decFull, err)
	}
	sched.ReleasePod("pod-sm-100")
}

func TestMutatingWebhookHAMiDropInDRAResourceSliceAndDashboardUI(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-000", Name: "NVIDIA A100-SXM4-80GB", TotalMemoryMB: 81920, NUMANode: 0, NVLinkPeers: []int{1}},
		{Index: 1, UUID: "GPU-111", Name: "NVIDIA A100-SXM4-80GB", TotalMemoryMB: 81920, NUMANode: 0, NVLinkPeers: []int{0}},
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	srv := NewServer(alloc)
	handler := srv.Handler()

	// 1. Send an unmodified HAMi Pod YAML (nvidia.com/vgpu=1, nvidia.com/gpumem=12288, nvidia.com/gpucores=45, hami.io/node-scheduler-policy=spread)
	hamiPod := map[string]any{
		"metadata": map[string]any{
			"uid":  "uid-hami-1",
			"name": "hami-dropin-pod",
			"annotations": map[string]string{
				"hami.io/node-scheduler-policy": "spread",
			},
		},
		"spec": map[string]any{
			"containers": []map[string]any{
				{
					"name":  "app",
					"image": "vllm/vllm-openai:latest",
					"env": []map[string]string{
						{"name": "LD_PRELOAD", "value": "/tmp/evil.so"},
						{"name": "MODEL", "value": "Qwen3-8B"},
					},
					"resources": map[string]any{
						"limits": map[string]string{
							"nvidia.com/vgpu":     "1",
							"nvidia.com/gpumem":   "12288",
							"nvidia.com/gpucores": "45",
						},
					},
				},
			},
		},
	}
	podRaw, _ := json.Marshal(hamiPod)
	reviewReq, _ := json.Marshal(AdmissionReviewV1{
		APIVersion: "admission.k8s.io/v1",
		Kind:       "AdmissionReview",
		Request:    &AdmissionRequestV1{UID: "req-1", Object: podRaw},
	})

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/mutate-pods", bytes.NewReader(reviewReq)))
	if rec.Code != http.StatusOK {
		t.Fatalf("webhook HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var reviewResp AdmissionReviewV1
	if err := json.Unmarshal(rec.Body.Bytes(), &reviewResp); err != nil {
		t.Fatalf("decode AdmissionReview: %v", err)
	}
	if reviewResp.Response == nil || !reviewResp.Response.Allowed || reviewResp.Response.PatchType != "JSONPatch" {
		t.Fatalf("expected Allowed JSONPatch response, got %+v", reviewResp.Response)
	}
	patchStr := string(reviewResp.Response.Patch)
	if strings.Contains(patchStr, "/tmp/evil.so") {
		t.Fatalf("untrusted LD_PRELOAD survived webhook mutation: %s", patchStr)
	}
	for _, want := range []string{
		"libopenvgpu.so",
		"12288",
		"VGPU_SM_LIMIT",
		"VGPU_COMPUTE_PCT",
		"CUDA_DEVICE_SM_LIMIT",
		"45",
		"open-vgpu.ai~1assigned-gpus",
	} {
		if !strings.Contains(patchStr, want) {
			t.Fatalf("missing %q in JSONPatch: %s", want, patchStr)
		}
	}

	// 2. Verify K8s 1.32+ DRA ResourceSlice reflects live reservation & excludes unhealthy GPUs
	srv.SetGPUHealth(1, false)
	recDRA := httptest.NewRecorder()
	handler.ServeHTTP(recDRA, httptest.NewRequest(http.MethodGet, "/v1/dra/resource-slice?node=worker-a100-01", nil))
	if recDRA.Code != http.StatusOK || !strings.Contains(recDRA.Body.String(), "resource.k8s.io/v1beta1") || strings.Contains(recDRA.Body.String(), "GPU-111") {
		t.Fatalf("unexpected DRA ResourceSlice output: %s", recDRA.Body.String())
	}

	// 3. Verify built-in /ui WebUI renders active pod & quarantined GPU status cleanly
	recUI := httptest.NewRecorder()
	handler.ServeHTTP(recUI, httptest.NewRequest(http.MethodGet, "/ui", nil))
	if recUI.Code != http.StatusOK || !strings.Contains(recUI.Body.String(), "hami-dropin-pod") || !strings.Contains(recUI.Body.String(), "QUARANTINED") {
		t.Fatalf("unexpected /ui HTML output: %s", recUI.Body.String())
	}
}
