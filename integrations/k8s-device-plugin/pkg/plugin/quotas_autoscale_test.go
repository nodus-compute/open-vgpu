package plugin

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newTwoTierTestServer(t *testing.T) *Server {
	t.Helper()
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-H100-0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920, NUMANode: 0},
		{Index: 1, UUID: "GPU-L40S-1", Name: "NVIDIA L40S 48GB", TotalMemoryMB: 49152, NUMANode: 0},
	}
	alloc, err := NewAllocator(gpus, Config{
		SlicesPerGPU:      4,
		ReserveHeadroomMB: 1024,
		HostShimPath:      DefaultHostShimPath,
	})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	return NewServer(alloc)
}

func TestEmbeddedTeamQuotasFairShareBorrowAndExternalPassthrough(t *testing.T) {
	srv := newTwoTierTestServer(t)
	sched := srv.Scheduler()

	noBorrow := false
	policy := QuotaPolicy{
		Mode:        SchedulerModeEmbedded,
		StrictTeams: true,
		RunAICompat: true,
		Teams: []TeamQuotaSpec{
			{
				Team:               "inference-prod",
				GuaranteedMemoryMB: 20480,
				MaxMemoryMB:        40960,
				MaxGPUs:            2,
				Weight:             3,
				Priority:           PriorityGold,
			},
			{
				Team:                 "research-batch",
				GuaranteedMemoryMB:   16384,
				MaxMemoryMB:          32768,
				MaxGPUs:              1,
				Weight:               1,
				Priority:             PriorityPreemptible,
				AllowOverQuotaBorrow: &noBorrow,
			},
		},
	}
	if err := sched.SetQuotaPolicy(policy); err != nil {
		t.Fatalf("SetQuotaPolicy: %v", err)
	}

	// 1. StrictTeams rejects an unconfigured team in embedded mode.
	if _, err := sched.SchedulePod(PodGPURequest{
		PodUID:         "uid-unknown",
		PodName:        "rogue-pod",
		Team:           "shadow-team",
		Count:          1,
		MemoryMBPerGPU: 8192,
	}); err == nil || !strings.Contains(err.Error(), "strict_teams") {
		t.Fatalf("expected strict_teams rejection, got %v", err)
	}

	// 2. Guaranteed allocation for inference-prod (16384 MiB <= 20480 MiB guaranteed -> 0 borrowed).
	d1, err := sched.SchedulePod(PodGPURequest{
		PodUID:         "uid-prod-1",
		PodName:        "vllm-prod-1",
		Team:           "inference-prod",
		Count:          1,
		MemoryMBPerGPU: 16384,
		UseGPUType:     "H100",
	})
	if err != nil {
		t.Fatalf("SchedulePod prod-1: %v", err)
	}
	if d1.BorrowedMB != 0 || d1.Preemptible {
		t.Fatalf("expected 0 borrowed & non-preemptible for guaranteed gold pod, got %+v", d1)
	}

	// 3. Second inference-prod pod crosses guaranteed 20480 MiB (16384 + 16384 = 32768 <= 40960 max -> 12288 MiB borrowed).
	d2, err := sched.SchedulePod(PodGPURequest{
		PodUID:         "uid-prod-2",
		PodName:        "vllm-prod-2",
		Team:           "inference-prod",
		Count:          1,
		MemoryMBPerGPU: 16384,
		UseGPUType:     "L40S",
	})
	if err != nil {
		t.Fatalf("SchedulePod prod-2: %v", err)
	}
	if d2.BorrowedMB != 12288 || !d2.Preemptible {
		t.Fatalf("expected 12288 MiB borrowed & preemptible burst flag, got %+v", d2)
	}

	// 4. Third inference-prod pod exceeds MaxGPUs (2) and is rejected in embedded mode.
	if _, err := sched.SchedulePod(PodGPURequest{
		PodUID:         "uid-prod-3",
		PodName:        "vllm-prod-3",
		Team:           "inference-prod",
		Count:          1,
		MemoryMBPerGPU: 4096,
	}); err == nil || !strings.Contains(err.Error(), "max_gpus") {
		t.Fatalf("expected max_gpus quota rejection, got %v", err)
	}

	// 5. research-batch has AllowOverQuotaBorrow=false, so exceeding 16384 MiB guaranteed is rejected even though MaxMemoryMB is 32768.
	if _, err := sched.SchedulePod(PodGPURequest{
		PodUID:         "uid-batch-over",
		PodName:        "ray-over",
		Team:           "research-batch",
		Count:          1,
		MemoryMBPerGPU: 20480,
	}); err == nil || !strings.Contains(err.Error(), "over-quota borrowing disabled") {
		t.Fatalf("expected over-quota borrow rejection, got %v", err)
	}

	// 6. Verify QuotaReport Hamilton fair-share (75% / 25%), two-tier GPU counts (1 H100 Frontier + 1 L40S Inference = $350/mo), and chargeback.
	rep := sched.QuotaReport()
	if rep.Mode != SchedulerModeEmbedded || rep.InferenceGPUCount != 1 || rep.FrontierHBMGPUCount != 1 {
		t.Fatalf("unexpected quota report header: %+v", rep)
	}
	if rep.NodeNodusSoftwareMonthlyUSD != 350.0 {
		t.Fatalf("expected $350/mo ($250 H100 + $100 L40S), got %.2f", rep.NodeNodusSoftwareMonthlyUSD)
	}
	if len(rep.Teams) != 2 || rep.Teams[0].FairShareTargetPct != 75 || rep.Teams[1].FairShareTargetPct != 25 {
		t.Fatalf("unexpected Hamilton fair-share targets: %+v", rep.Teams)
	}
	if rep.Teams[0].HourlyCloudComputeUSD <= 0 || rep.Teams[0].NodusSoftwareMonthlyUSD <= 0 {
		t.Fatalf("expected positive cloud & Nodus software chargeback for active team: %+v", rep.Teams[0])
	}

	// 7. Switching to external mode bypasses embedded team quota caps while preserving slicing & chargeback accounting.
	extPolicy := policy
	extPolicy.Mode = SchedulerModeExternal
	if err := sched.SetQuotaPolicy(extPolicy); err != nil {
		t.Fatalf("SetQuotaPolicy external: %v", err)
	}
	if _, err := sched.SchedulePod(PodGPURequest{
		PodUID:         "uid-ext-pass",
		PodName:        "kueue-admitted-pod",
		Team:           "unconfigured-kueue-team",
		Count:          1,
		MemoryMBPerGPU: 4096,
	}); err != nil {
		t.Fatalf("expected external scheduler mode to allow pod admitted by external queue, got %v", err)
	}
}

func TestRunAIDropInWebhookAdmissionStripsNvidiaGPUAndAssignsTeam(t *testing.T) {
	srv := newTwoTierTestServer(t)

	// Unmodified Run:ai fractional Pod: requests nvidia.com/gpu: "1" alongside gpu-fraction: "0.25" and run.ai/project: "recsys-prod"
	reviewReq := map[string]any{
		"apiVersion": "admission.k8s.io/v1",
		"kind":       "AdmissionReview",
		"request": map[string]any{
			"uid":       "req-runai-1",
			"operation": "CREATE",
			"object": map[string]any{
				"apiVersion": "v1",
				"kind":       "Pod",
				"metadata": map[string]any{
					"uid":       "pod-runai-1",
					"name":      "recsys-embedder",
					"namespace": "ml-serving",
					"labels": map[string]string{
						"run.ai/project": "recsys-prod",
					},
					"annotations": map[string]string{
						"gpu-fraction": "0.25",
					},
				},
				"spec": map[string]any{
					"containers": []map[string]any{
						{
							"name":  "sidecar-proxy",
							"image": "envoyproxy/envoy:v1.31.0",
						},
						{
							"name":  "triton",
							"image": "nvcr.io/nvidia/tritonserver:25.02-py3",
							"resources": map[string]any{
								"limits":   map[string]string{"nvidia.com/gpu": "1"},
								"requests": map[string]string{"nvidia.com/gpu": "1"},
							},
						},
					},
				},
			},
		},
	}

	raw, _ := json.Marshal(reviewReq)
	req := httptest.NewRequest(http.MethodPost, "/mutate-pods", bytes.NewReader(raw))
	rec := httptest.NewRecorder()
	srv.WebhookHandler().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK from webhook, got %d: %s", rec.Code, rec.Body.String())
	}
	var resp AdmissionReviewV1
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode AdmissionReview: %v", err)
	}
	if resp.Response == nil || !resp.Response.Allowed || len(resp.Response.Patch) == 0 {
		t.Fatalf("expected allowed mutating patch, got %+v", resp.Response)
	}

	patchStr := string(resp.Response.Patch)
	for _, want := range []string{
		"/spec/containers/1/resources/limits/nvidia.com~1gpu",
		"/spec/containers/1/resources/requests/nvidia.com~1gpu",
		"/metadata/annotations/open-vgpu.ai~1team",
		"recsys-prod",
		"VGPU_MEM_LIMIT_MB",
	} {
		if !strings.Contains(patchStr, want) {
			t.Fatalf("expected JSONPatch to contain %q, got: %s", want, patchStr)
		}
	}
}

func TestDeterministicIdleScaleToZeroConsolidationAndEndpoints(t *testing.T) {
	srv := newTwoTierTestServer(t)
	sched := srv.Scheduler()

	now := time.Date(2027, 1, 15, 12, 0, 0, 0, time.UTC)
	sched.SetClock(func() time.Time { return now })

	// Initially idle for 0s -> idle-cooldown, not yet scale-to-zero ready.
	a0 := sched.AutoscaleReport()
	if a0.ScaleToZeroReady || a0.RecommendedNodeAnnotations["karpenter.sh/do-not-disrupt"] != "true" {
		t.Fatalf("expected initial idle cooldown protection, got %+v", a0)
	}

	// Advance clock 6 minutes (>= 5m default) with 0 pods -> scale-to-zero ready!
	now = now.Add(6 * time.Minute)
	aIdle := sched.AutoscaleReport()
	if !aIdle.ScaleToZeroReady || aIdle.RecommendedNodeAnnotations["karpenter.sh/do-not-disrupt"] != "false" {
		t.Fatalf("expected scale-to-zero ready after 6m idle, got %+v", aIdle)
	}
	if aIdle.PotentialHourlySavingsUSD <= 0 {
		t.Fatalf("expected positive potential hourly savings when scale-to-zero ready, got %+v", aIdle)
	}

	// Schedule a small non-gold pod (8 GiB out of ~128 GiB total < 35% threshold) -> consolidation candidate.
	if _, err := sched.SchedulePod(PodGPURequest{
		PodUID:         "uid-small",
		PodName:        "small-worker",
		Team:           "dev-team",
		Priority:       PriorityNormal,
		Count:          1,
		MemoryMBPerGPU: 8192,
	}); err != nil {
		t.Fatalf("SchedulePod small: %v", err)
	}
	aCons := sched.AutoscaleReport()
	if aCons.ScaleToZeroReady || !aCons.ConsolidationCandidate {
		t.Fatalf("expected underutilized node consolidation candidate, got %+v", aCons)
	}

	// Add a gold-priority pod -> node is protected from disruption!
	if _, err := sched.SchedulePod(PodGPURequest{
		PodUID:         "uid-gold",
		PodName:        "gold-vllm",
		Team:           "prod-slo",
		Priority:       PriorityGold,
		Count:          1,
		MemoryMBPerGPU: 8192,
	}); err != nil {
		t.Fatalf("SchedulePod gold: %v", err)
	}
	aGold := sched.AutoscaleReport()
	if aGold.ConsolidationCandidate || aGold.GoldProtectedPods != 1 || aGold.RecommendedNodeAnnotations["karpenter.sh/do-not-disrupt"] != "true" {
		t.Fatalf("expected gold pod disruption protection, got %+v", aGold)
	}

	// Verify read-only MetricsHandler serves /v1/quotas, /v1/autoscale, /metrics, and blocks /v1/gang/schedule on :9400!
	ro := srv.MetricsHandler()
	for _, ep := range []string{"/v1/quotas", "/v1/autoscale", "/v1/summary", "/metrics"} {
		rec := httptest.NewRecorder()
		ro.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, ep, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s returned %d", ep, rec.Code)
		}
		if ep == "/metrics" {
			body := rec.Body.String()
			for _, m := range []string{
				"open_vgpu_team_reserved_memory_bytes",
				"open_vgpu_team_hourly_cost_usd",
				"open_vgpu_node_scale_to_zero_ready",
				"open_vgpu_gpu_tier_monthly_usd",
			} {
				if !strings.Contains(body, m) {
					t.Fatalf("missing metric %q in /metrics", m)
				}
			}
		}
	}

	// /v1/gang/schedule MUST NOT be reachable on MetricsHandler (:9400), only on Unix-socket Handler().
	recBlocked := httptest.NewRecorder()
	ro.ServeHTTP(recBlocked, httptest.NewRequest(http.MethodPost, "/v1/gang/schedule", strings.NewReader(`{}`)))
	if recBlocked.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for /v1/gang/schedule on read-only MetricsHandler, got %d", recBlocked.Code)
	}

	gangPayload, _ := json.Marshal(map[string]any{
		"gang_id":    "ddp-job-1",
		"min_member": 2,
		"members": []PodGPURequest{
			{PodUID: "gang-m1", PodName: "trainer-0", Team: "ddp-team", Count: 1, MemoryMBPerGPU: 8192},
			{PodUID: "gang-m2", PodName: "trainer-1", Team: "ddp-team", Count: 1, MemoryMBPerGPU: 8192},
		},
	})
	recGang := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recGang, httptest.NewRequest(http.MethodPost, "/v1/gang/schedule", bytes.NewReader(gangPayload)))
	if recGang.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on Unix Handler /v1/gang/schedule, got %d: %s", recGang.Code, recGang.Body.String())
	}

	// Verify LoadQuotaPolicyFile round-trips cleanly.
	tmpFile := filepath.Join(t.TempDir(), "quotas.json")
	if err := os.WriteFile(tmpFile, []byte(`{"mode":"embedded","strict_teams":false,"teams":[{"team":"alpha","max_gpus":4,"weight":2}]}`), 0o600); err != nil {
		t.Fatalf("write quotas.json: %v", err)
	}
	loaded, err := LoadQuotaPolicyFile(tmpFile)
	if err != nil || len(loaded.Teams) != 1 || loaded.Teams[0].Team != "alpha" || loaded.Teams[0].Weight != 2 {
		t.Fatalf("LoadQuotaPolicyFile failed: %+v, err=%v", loaded, err)
	}
}
