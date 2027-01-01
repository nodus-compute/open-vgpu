package plugin

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func oneGPUServer(t *testing.T) *Server {
	t.Helper()
	alloc, err := NewAllocator([]PhysicalGPU{{Index: 0, UUID: "GPU-aaaa", Name: "NVIDIA A100-SXM4-80GB", TotalMemoryMB: 81920}},
		Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	return NewServer(alloc)
}

// admit sends one pod through /mutate-pods the way the API server does and returns the response.
func admit(t *testing.T, srv *Server, reqUID string, dryRun bool, pod map[string]any) *AdmissionRespV1 {
	t.Helper()
	raw, _ := json.Marshal(pod)
	body, _ := json.Marshal(map[string]any{
		"apiVersion": "admission.k8s.io/v1",
		"kind":       "AdmissionReview",
		"request":    map[string]any{"uid": reqUID, "dryRun": dryRun, "object": json.RawMessage(raw)},
	})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/mutate-pods", bytes.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("webhook HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var review AdmissionReviewV1
	if err := json.Unmarshal(rec.Body.Bytes(), &review); err != nil || review.Response == nil {
		t.Fatalf("bad AdmissionReview %q: %v", rec.Body.String(), err)
	}
	return review.Response
}

// applyPatch applies the "add" and "remove" operations of an RFC 6902 patch, like the API server.
func applyPatch(t *testing.T, doc map[string]any, patch []byte) {
	t.Helper()
	var ops []struct {
		Op    string `json:"op"`
		Path  string `json:"path"`
		Value any    `json:"value"`
	}
	if err := json.Unmarshal(patch, &ops); err != nil {
		t.Fatalf("patch is not JSON: %v", err)
	}
	for _, op := range ops {
		keys := strings.Split(strings.TrimPrefix(op.Path, "/"), "/")
		for i := range keys {
			keys[i] = strings.NewReplacer("~1", "/", "~0", "~").Replace(keys[i])
		}
		var edit func(node any, keys []string) any
		edit = func(node any, keys []string) any {
			key := keys[0]
			switch n := node.(type) {
			case map[string]any:
				if len(keys) > 1 {
					child, ok := n[key]
					if !ok {
						t.Fatalf("%s %s: no %q", op.Op, op.Path, key)
					}
					n[key] = edit(child, keys[1:])
				} else if op.Op == "add" || op.Op == "replace" {
					n[key] = op.Value
				} else {
					delete(n, key)
				}
				return n
			case []any:
				if key == "-" && len(keys) == 1 && op.Op == "add" {
					return append(n, op.Value)
				}
				i, err := strconv.Atoi(key)
				if err != nil || i < 0 || i >= len(n) {
					t.Fatalf("%s %s: bad index %q for %d entries", op.Op, op.Path, key, len(n))
				}
				if len(keys) > 1 {
					n[i] = edit(n[i], keys[1:])
					return n
				}
				if op.Op != "remove" {
					t.Fatalf("unsupported %s at %s", op.Op, op.Path)
				}
				return append(n[:i:i], n[i+1:]...)
			}
			t.Fatalf("%s %s: cannot descend into %T", op.Op, op.Path, node)
			return nil
		}
		edit(doc, keys)
	}
}

func gpuPod(limits map[string]string, env []map[string]any) map[string]any {
	c := map[string]any{"name": "app", "resources": map[string]any{"limits": limits}}
	if env != nil {
		c["env"] = env
	}
	return map[string]any{
		"metadata": map[string]any{"generateName": "app-"},
		"spec":     map[string]any{"containers": []any{c}},
	}
}

// A pod that only asks for memory used to reserve the whole GPU's compute, so no second pod fit.
func TestTwoMemoryOnlyPodsShareOneGPU(t *testing.T) {
	srv := oneGPUServer(t)
	for i := 1; i <= 4; i++ {
		resp := admit(t, srv, fmt.Sprintf("req-%d", i), false, gpuPod(map[string]string{"nvidia.com/gpumem": "16384"}, nil))
		if !resp.Allowed {
			t.Fatalf("pod %d asking for 16 GiB of an 80 GiB GPU was refused: %+v", i, resp.Status)
		}
	}
	gpus, pods := srv.Scheduler().Summary()
	if len(pods) != 4 || gpus[0].ReservedMB != 4*16384 || gpus[0].ReservedCores != 0 {
		t.Fatalf("expected 4 pods and 65536 MiB reserved, got %d pods, %+v", len(pods), gpus[0])
	}
	// Memory is still enforced: 80896 MiB allocatable, 65536 taken.
	if resp := admit(t, srv, "req-5", false, gpuPod(map[string]string{"nvidia.com/gpumem": "16384"}, nil)); resp.Allowed {
		t.Fatal("a fifth 16 GiB pod fit into 15360 MiB")
	}
	// An explicit compute share is still reserved and enforced.
	srv = oneGPUServer(t)
	for i, want := range []bool{true, true, false} {
		resp := admit(t, srv, fmt.Sprintf("cores-%d", i), false,
			gpuPod(map[string]string{"nvidia.com/gpumem": "4096", "nvidia.com/gpucores": "50"}, nil))
		if resp.Allowed != want {
			t.Fatalf("pod %d with gpucores=50: allowed=%v, want %v", i, resp.Allowed, want)
		}
	}
}

// The webhook rebuilt the env list from name and value alone, which emptied every other entry.
func TestWebhookKeepsEnvFromSecretsAndFields(t *testing.T) {
	srv := oneGPUServer(t)
	secret := map[string]any{"secretKeyRef": map[string]any{"name": "hf", "key": "token"}}
	field := map[string]any{"fieldRef": map[string]any{"fieldPath": "status.podIP"}}
	pod := gpuPod(map[string]string{"nvidia.com/gpumem": "8192"}, []map[string]any{
		{"name": "HF_TOKEN", "valueFrom": secret},
		{"name": "LD_PRELOAD", "value": "/tmp/evil.so"},
		{"name": "MODEL", "value": "Qwen3-8B"},
		{"name": "LD_AUDIT", "value": "/tmp/audit.so"},
		{"name": "POD_IP", "valueFrom": field},
		{"name": "VGPU_MEM_LIMIT_MB", "value": "999999"},
	})
	resp := admit(t, srv, "req-env", false, pod)
	if !resp.Allowed || resp.PatchType != "JSONPatch" {
		t.Fatalf("expected a patch, got %+v", resp)
	}
	raw, _ := json.Marshal(pod)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	applyPatch(t, doc, resp.Patch)

	env := doc["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["env"].([]any)
	got := map[string]map[string]any{}
	for _, e := range env {
		entry := e.(map[string]any)
		name := entry["name"].(string)
		if _, dup := got[name]; dup {
			t.Fatalf("%s is set twice: %v", name, env)
		}
		got[name] = entry
	}
	if fmt.Sprint(got["HF_TOKEN"]["valueFrom"]) != fmt.Sprint(secret) {
		t.Fatalf("secret reference lost: %v", got["HF_TOKEN"])
	}
	if fmt.Sprint(got["POD_IP"]["valueFrom"]) != fmt.Sprint(field) {
		t.Fatalf("field reference lost: %v", got["POD_IP"])
	}
	if got["MODEL"]["value"] != "Qwen3-8B" {
		t.Fatalf("plain variable lost: %v", got["MODEL"])
	}
	if got["LD_PRELOAD"]["value"] != DefaultContainerShimPath || got["VGPU_MEM_LIMIT_MB"]["value"] != "8192" {
		t.Fatalf("the pod's own LD_PRELOAD or limit survived: %v / %v", got["LD_PRELOAD"], got["VGPU_MEM_LIMIT_MB"])
	}
	if _, kept := got["LD_AUDIT"]; kept {
		t.Fatal("LD_AUDIT survived")
	}

	// No env at all: the list is created.
	pod = gpuPod(map[string]string{"nvidia.com/gpumem": "8192"}, nil)
	resp = admit(t, srv, "req-noenv", false, pod)
	raw, _ = json.Marshal(pod)
	doc = map[string]any{}
	_ = json.Unmarshal(raw, &doc)
	applyPatch(t, doc, resp.Patch)
	if env := doc["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["env"].([]any); len(env) < 5 {
		t.Fatalf("expected the injected variables, got %v", env)
	}
}

// A slice pod got the webhook's env on top of the kubelet's: a whole-GPU limit, on a GPU of the
// webhook's choosing, both overriding what the device plugin set for the slice.
func TestWebhookLeavesDevicePluginSlicesAlone(t *testing.T) {
	srv := oneGPUServer(t)
	resp := admit(t, srv, "req-slice", false, gpuPod(map[string]string{"open-vgpu.ai/gpu": "1"}, nil))
	if !resp.Allowed || len(resp.Patch) != 0 {
		t.Fatalf("a slice pod must pass unchanged, got patch %s", resp.Patch)
	}
	if _, pods := srv.Scheduler().Summary(); len(pods) != 0 {
		t.Fatalf("a slice pod reserved scheduler capacity: %+v", pods)
	}
	// Requests the webhook does own are still handled.
	for _, limits := range []map[string]string{
		{"nvidia.com/vgpu": "1"},
		{"open-vgpu.ai/gpu": "1", "open-vgpu.ai/gpumem": "4096"},
		{"open-vgpu.ai/gpumem-percentage": "10"},
	} {
		if resp := admit(t, oneGPUServer(t), "req", false, gpuPod(limits, nil)); !strings.Contains(string(resp.Patch), "VGPU_MEM_LIMIT_MB") {
			t.Fatalf("limits %v must still be handled by the webhook", limits)
		}
	}
}

// Pod env wins over the env the kubelet sets for a slice, so a pod could lift its own limit.
func TestSlicePodCannotOverrideItsLimit(t *testing.T) {
	srv := oneGPUServer(t)
	pod := gpuPod(map[string]string{"open-vgpu.ai/gpu": "1"}, []map[string]any{
		{"name": "VGPU_MEM_LIMIT_MB", "value": "999999"},
		{"name": "MODEL", "value": "qwen"},
		{"name": "LD_PRELOAD", "value": ""},
		{"name": "CUDA_DEVICE_MEMORY_LIMIT_0", "value": "999999m"},
	})
	pod["spec"].(map[string]any)["initContainers"] = []any{map[string]any{
		"name":      "warm",
		"env":       []map[string]any{{"name": "CUDA_DEVICE_MEMORY_LIMIT", "value": "0"}, {"name": "KEEP", "value": "1"}},
		"resources": map[string]any{"limits": map[string]string{"open-vgpu.ai/gpu": "1"}},
	}}
	resp := admit(t, srv, "req-raise", false, pod)
	if !resp.Allowed {
		t.Fatalf("refused: %+v", resp.Status)
	}
	raw, _ := json.Marshal(pod)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	applyPatch(t, doc, resp.Patch)
	spec := doc["spec"].(map[string]any)
	if env := fmt.Sprint(spec["containers"].([]any)[0].(map[string]any)["env"]); env != "[map[name:MODEL value:qwen]]" {
		t.Fatalf("expected only MODEL to stay, got %s", env)
	}
	if env := fmt.Sprint(spec["initContainers"].([]any)[0].(map[string]any)["env"]); env != "[map[name:KEEP value:1]]" {
		t.Fatalf("expected only KEEP to stay in the init container, got %s", env)
	}
	if _, pods := srv.Scheduler().Summary(); len(pods) != 0 {
		t.Fatalf("a slice pod reserved scheduler capacity: %+v", pods)
	}
}

// Nothing advertises nvidia.com/gpumem and friends, so a pod that kept them stayed Pending. And a
// slice count left next to gpumem made the kubelet hand out a slice of its own choosing on top.
func TestWebhookTakesItsResourcesOutOfTheLimits(t *testing.T) {
	srv := oneGPUServer(t)
	pod := gpuPod(map[string]string{"nvidia.com/vgpu": "1", "nvidia.com/gpumem": "4096", "nvidia.com/gpucores": "30", "cpu": "2"}, nil)
	c := pod["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)
	c["resources"].(map[string]any)["requests"] = map[string]string{"nvidia.com/vgpu": "1", "nvidia.com/gpumem": "4096", "cpu": "1"}
	resp := admit(t, srv, "req-hami", false, pod)
	raw, _ := json.Marshal(pod)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	applyPatch(t, doc, resp.Patch)
	res := doc["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["resources"].(map[string]any)
	if fmt.Sprint(res["limits"]) != "map[cpu:2]" || fmt.Sprint(res["requests"]) != "map[cpu:1]" {
		t.Fatalf("expected only cpu to stay, got limits=%v requests=%v", res["limits"], res["requests"])
	}

	pod = gpuPod(map[string]string{"open-vgpu.ai/gpu": "1", "open-vgpu.ai/gpumem": "4096"}, nil)
	resp = admit(t, srv, "req-native", false, pod)
	raw, _ = json.Marshal(pod)
	doc = map[string]any{}
	_ = json.Unmarshal(raw, &doc)
	applyPatch(t, doc, resp.Patch)
	res = doc["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["resources"].(map[string]any)
	if fmt.Sprint(res["limits"]) != "map[]" {
		t.Fatalf("the slice count must go when the webhook places the pod, got %v", res["limits"])
	}

	// Two containers asking is refused, not half done.
	pod = gpuPod(map[string]string{"nvidia.com/gpumem": "4096"}, nil)
	spec := pod["spec"].(map[string]any)
	spec["containers"] = append(spec["containers"].([]any), map[string]any{
		"name": "second", "resources": map[string]any{"limits": map[string]string{"nvidia.com/gpumem": "4096"}}})
	if resp := admit(t, srv, "req-two", false, pod); resp.Allowed || !strings.Contains(resp.Status.Message, "only one container") {
		t.Fatalf("expected a refusal naming the reason, got %+v", resp)
	}
}

// The metrics port is plain HTTP on the pod network. It must not allocate or admit.
func TestMetricsAndWebhookPortsServeOnlyTheirOwnPaths(t *testing.T) {
	srv := oneGPUServer(t)
	code := func(h http.Handler, method, path string) int {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader("{}")))
		return rec.Code
	}
	for _, path := range []string{"/healthz", "/metrics", "/ui", "/v1/summary", "/v1/devices", "/v1/dra/resource-slice", "/v1/fleet-node"} {
		if c := code(srv.MetricsHandler(), http.MethodGet, path); c != http.StatusOK {
			t.Errorf("metrics port: GET %s = %d", path, c)
		}
	}
	for _, path := range []string{"/v1/allocate", "/mutate-pods"} {
		if c := code(srv.MetricsHandler(), http.MethodPost, path); c != http.StatusNotFound {
			t.Errorf("metrics port: POST %s = %d, want 404", path, c)
		}
		if c := code(srv.Handler(), http.MethodPost, path); c == http.StatusNotFound {
			t.Errorf("unix socket: POST %s is gone", path)
		}
	}
	for path, want := range map[string]int{"/mutate-pods": http.StatusBadRequest, "/healthz": http.StatusOK,
		"/v1/allocate": http.StatusNotFound, "/metrics": http.StatusNotFound, "/ui": http.StatusNotFound} {
		if c := code(srv.WebhookHandler(), http.MethodPost, path); c != want {
			t.Errorf("webhook port: POST %s = %d, want %d", path, c, want)
		}
	}
}

// `kubectl apply --dry-run=server` creates nothing, so it must not hold GPU memory afterwards.
func TestDryRunAdmissionReservesNothing(t *testing.T) {
	srv := oneGPUServer(t)
	for i := 0; i < 20; i++ {
		resp := admit(t, srv, fmt.Sprintf("dry-%d", i), true, gpuPod(map[string]string{"nvidia.com/gpumem": "40960"}, nil))
		if !resp.Allowed || len(resp.Patch) == 0 {
			t.Fatalf("dry run %d: expected the same answer as a real request, got %+v", i, resp)
		}
	}
	if gpus, pods := srv.Scheduler().Summary(); len(pods) != 0 || gpus[0].ReservedMB != 0 {
		t.Fatalf("dry runs left %d pods and %d MiB reserved", len(pods), gpus[0].ReservedMB)
	}
	if resp := admit(t, srv, "real", false, gpuPod(map[string]string{"nvidia.com/gpumem": "40960"}, nil)); !resp.Allowed {
		t.Fatalf("real pod refused after dry runs: %+v", resp.Status)
	}
}

// The API server rewrites a plain limit such as "3000" to "3k" before the webhook sees it.
func TestGPUMemAcceptsTheAPIServersThousands(t *testing.T) {
	for raw, want := range map[string]uint64{"3k": 3000, "20k": 20000, "4096": 4096, "2Gi": 2048} {
		req, matched, err := ParsePodGPURequest("uid", "pod", map[string]string{"open-vgpu.ai/gpumem": raw}, nil)
		if err != nil || !matched || req.MemoryMBPerGPU != want {
			t.Errorf("gpumem %q: got %d MiB (matched=%v, err=%v), want %d", raw, req.MemoryMBPerGPU, matched, err, want)
		}
	}
}

func nodeNameIn(node string) map[string]any {
	return map[string]any{"key": "metadata.name", "operator": "In", "values": []any{node}}
}

// The GPU UUIDs written into a pod belong to the node whose plugin answered, so the scheduler
// must not be left free to put the pod anywhere else.
func TestWebhookPinsThePodToItsOwnNode(t *testing.T) {
	t.Setenv("NODE_NAME", "node-a")
	zone := map[string]any{"key": "zone", "operator": "In", "values": []any{"a"}}
	for name, affinity := range map[string]map[string]any{
		"no affinity":       nil,
		"pod affinity only": {"podAntiAffinity": map[string]any{}},
		"preferred only":    {"nodeAffinity": map[string]any{"preferredDuringSchedulingIgnoredDuringExecution": []any{}}},
		"two terms": {"nodeAffinity": map[string]any{"requiredDuringSchedulingIgnoredDuringExecution": map[string]any{
			"nodeSelectorTerms": []any{
				map[string]any{"matchExpressions": []any{zone}},
				map[string]any{"matchFields": []any{map[string]any{"key": "metadata.name", "operator": "NotIn", "values": []any{"node-z"}}}},
			}}}},
	} {
		srv := oneGPUServer(t)
		pod := gpuPod(map[string]string{"nvidia.com/gpumem": "4096"}, nil)
		if affinity != nil {
			pod["spec"].(map[string]any)["affinity"] = affinity
		}
		resp := admit(t, srv, "pin", false, pod)
		if !resp.Allowed {
			t.Fatalf("%s: refused: %+v", name, resp.Status)
		}
		raw, _ := json.Marshal(pod)
		var doc map[string]any
		_ = json.Unmarshal(raw, &doc)
		applyPatch(t, doc, resp.Patch)
		raw, _ = json.Marshal(doc)
		var got partialPod
		if err := json.Unmarshal(raw, &got); err != nil {
			t.Fatal(err)
		}
		if node := boundNode(&got); node != "node-a" {
			t.Errorf("%s: pod can still be scheduled away from node-a (bound to %q): %s", name, node, raw)
		}
		if name == "two terms" {
			terms := doc["spec"].(map[string]any)["affinity"].(map[string]any)["nodeAffinity"].(map[string]any)["requiredDuringSchedulingIgnoredDuringExecution"].(map[string]any)["nodeSelectorTerms"].([]any)
			if terms[0].(map[string]any)["matchExpressions"] == nil || len(terms[1].(map[string]any)["matchFields"].([]any)) != 2 {
				t.Errorf("the pod's own node rules were not kept: %s", raw)
			}
		}
	}
}

// A pod that already has a node cannot be given the GPUs of another one.
func TestWebhookRefusesPodsBoundToAnotherNode(t *testing.T) {
	t.Setenv("NODE_NAME", "node-a")
	daemonSetAffinity := func(node string) map[string]any {
		return map[string]any{"nodeAffinity": map[string]any{"requiredDuringSchedulingIgnoredDuringExecution": map[string]any{
			"nodeSelectorTerms": []any{map[string]any{"matchFields": []any{nodeNameIn(node)}}}}}}
	}
	srv := oneGPUServer(t)
	for _, node := range []string{"node-b", "node-a"} {
		for _, how := range []string{"nodeName", "affinity"} {
			pod := gpuPod(map[string]string{"nvidia.com/gpumem": "4096"}, nil)
			if how == "nodeName" {
				pod["spec"].(map[string]any)["nodeName"] = node
			} else {
				pod["spec"].(map[string]any)["affinity"] = daemonSetAffinity(node)
			}
			resp := admit(t, srv, node+how, false, pod)
			if resp.Allowed != (node == "node-a") {
				t.Fatalf("pod bound to %s by %s: allowed=%v (%+v)", node, how, resp.Allowed, resp.Status)
			}
			if resp.Allowed && bytes.Contains(resp.Patch, []byte("/spec/affinity")) {
				t.Errorf("pod already bound to this node by %s had its affinity changed: %s", how, resp.Patch)
			}
		}
	}
	if _, pods := srv.Scheduler().Summary(); len(pods) != 2 {
		t.Fatalf("%d reservations, want the 2 pods of node-a only", len(pods))
	}
}
