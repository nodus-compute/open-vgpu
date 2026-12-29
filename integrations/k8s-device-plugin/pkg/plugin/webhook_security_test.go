package plugin

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func newWebhookTestServer(t *testing.T) (*Server, http.Handler) {
	t.Helper()
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-SEC-0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	srv := NewServer(alloc)
	return srv, srv.Handler()
}

func TestWebhookRejectsOversizedRequestBody(t *testing.T) {
	_, handler := newWebhookTestServer(t)

	oversized := strings.Repeat("a", (2<<20)+1024)
	body := `{"apiVersion":"admission.k8s.io/v1","kind":"AdmissionReview","request":{"uid":"u1","object":{"pad":"` + oversized + `"}}}`
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/mutate-pods", strings.NewReader(body))
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected HTTP 413 for >2 MiB AdmissionReview payload, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestWebhookStripsLoaderHijackEnvVars(t *testing.T) {
	_, handler := newWebhookTestServer(t)

	pod := map[string]any{
		"metadata": map[string]any{
			"uid":  "uid-env-strip",
			"name": "env-strip-pod",
		},
		"spec": map[string]any{
			"containers": []map[string]any{
				{
					"name":  "worker",
					"image": "pytorch/pytorch:2.6.0",
					"env": []map[string]string{
						{"name": "LD_PRELOAD", "value": "/tmp/attacker_preload.so"},
						{"name": "LD_AUDIT", "value": "/tmp/attacker_audit.so"},
						{"name": "CUDA_INJECTION64_PATH", "value": "/tmp/attacker_inj.so"},
						{"name": "NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE", "value": "tcp://10.0.0.9:4444"},
						{"name": "APP_MODE", "value": "production"},
					},
					"resources": map[string]any{
						"limits": map[string]string{
							"open-vgpu.ai/gpu":    "1",
							"open-vgpu.ai/gpumem": "8192",
						},
					},
				},
			},
		},
	}
	podRaw, _ := json.Marshal(pod)
	reviewRaw, _ := json.Marshal(AdmissionReviewV1{
		APIVersion: "admission.k8s.io/v1",
		Kind:       "AdmissionReview",
		Request:    &AdmissionRequestV1{UID: "req-env", Object: podRaw},
	})

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/mutate-pods", bytes.NewReader(reviewRaw)))
	if rec.Code != http.StatusOK {
		t.Fatalf("unexpected HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var resp AdmissionReviewV1
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil || resp.Response == nil || !resp.Response.Allowed {
		t.Fatalf("expected allowed response, got err=%v resp=%+v", err, resp.Response)
	}
	patch := string(resp.Response.Patch)
	for _, banned := range []string{
		"attacker_preload.so",
		"LD_AUDIT",
		"CUDA_INJECTION64_PATH",
		"NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE",
	} {
		if strings.Contains(patch, banned) {
			t.Fatalf("dangerous env %q survived webhook sanitization: %s", banned, patch)
		}
	}
	if !strings.Contains(patch, DefaultContainerShimPath) {
		t.Fatalf("expected trusted LD_PRELOAD in patch: %s", patch)
	}
	var doc map[string]any
	if err := json.Unmarshal(podRaw, &doc); err != nil {
		t.Fatalf("decode pod doc: %v", err)
	}
	applyPatch(t, doc, resp.Response.Patch)
	envEntries := doc["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["env"].([]any)
	envByName := map[string]string{}
	for _, rawEntry := range envEntries {
		entry := rawEntry.(map[string]any)
		name, _ := entry["name"].(string)
		val, _ := entry["value"].(string)
		envByName[name] = val
	}
	for _, stripped := range []string{"LD_AUDIT", "CUDA_INJECTION64_PATH", "NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE"} {
		if _, exists := envByName[stripped]; exists {
			t.Fatalf("dangerous env %q survived in mutated container env: %+v", stripped, envByName)
		}
	}
	if envByName["APP_MODE"] != "production" || envByName["LD_PRELOAD"] != DefaultContainerShimPath {
		t.Fatalf("expected APP_MODE=production and trusted LD_PRELOAD, got %+v", envByName)
	}
}

func TestWebhookHardenedAnnotationRejectsForbiddenHostPathsWithoutLeakingVRAM(t *testing.T) {
	srv, handler := newWebhookTestServer(t)

	forbidden := []string{
		"/var/run/docker.sock",
		"/var/run/../run/docker.sock",
		"/run/containerd/containerd.sock",
		"/dev/infiniband/uverbs0",
		"/dev/rdma",
		"/dev/rdma_cm",
		"/dev/mem",
		"/dev/kmem",
		"/root/.ssh",
	}

	for i, badPath := range forbidden {
		pod := map[string]any{
			"metadata": map[string]any{
				"uid":  "uid-bad-" + badPath,
				"name": "hardened-bad",
				"annotations": map[string]string{
					HardenedPodAnnotation: "true",
				},
			},
			"spec": map[string]any{
				"volumes": []map[string]any{
					{
						"name": "bad-vol",
						"hostPath": map[string]any{
							"path": badPath,
						},
					},
				},
				"containers": []map[string]any{
					{
						"name":  "app",
						"image": "vllm/vllm-openai:latest",
						"resources": map[string]any{
							"limits": map[string]string{
								"open-vgpu.ai/gpu":    "1",
								"open-vgpu.ai/gpumem": "16384",
							},
						},
					},
				},
			},
		}
		podRaw, _ := json.Marshal(pod)
		reviewRaw, _ := json.Marshal(AdmissionReviewV1{
			APIVersion: "admission.k8s.io/v1",
			Kind:       "AdmissionReview",
			Request:    &AdmissionRequestV1{UID: "req-bad", Object: podRaw},
		})
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/mutate-pods", bytes.NewReader(reviewRaw)))
		if rec.Code != http.StatusOK {
			t.Fatalf("case %d (%s): unexpected HTTP %d", i, badPath, rec.Code)
		}
		var resp AdmissionReviewV1
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil || resp.Response == nil {
			t.Fatalf("case %d (%s): decode failed: %v", i, badPath, err)
		}
		if resp.Response.Allowed {
			t.Fatalf("case %d (%s): expected hardened pod with forbidden hostPath to be rejected", i, badPath)
		}
		if resp.Response.Status == nil || resp.Response.Status.Code != http.StatusForbidden {
			t.Fatalf("case %d (%s): expected 403 status, got %+v", i, badPath, resp.Response.Status)
		}
	}

	gpus, pods := srv.Scheduler().Summary()
	if len(pods) != 0 || gpus[0].ReservedMB != 0 {
		t.Fatalf("rejected hardened pods leaked GPU reservation: gpus=%+v pods=%+v", gpus, pods)
	}
}

func TestWebhookHardenedAnnotationInjectsContainerSecurityContext(t *testing.T) {
	_, handler := newWebhookTestServer(t)

	pod := map[string]any{
		"metadata": map[string]any{
			"uid":  "uid-hardened-ok",
			"name": "hardened-vllm",
			"annotations": map[string]string{
				HardenedPodAnnotation: "true",
			},
		},
		"spec": map[string]any{
			"volumes": []map[string]any{
				{
					"name": "models",
					"hostPath": map[string]any{
						"path": "/mnt/models/qwen3",
					},
				},
			},
			"containers": []map[string]any{
				{
					"name":  "vllm",
					"image": "vllm/vllm-openai:latest",
					"resources": map[string]any{
						"limits": map[string]string{
							"open-vgpu.ai/gpu":    "1",
							"open-vgpu.ai/gpumem": "16384",
						},
					},
				},
				{
					"name":  "sidecar",
					"image": "busybox:1.36",
					"securityContext": map[string]any{
						"readOnlyRootFilesystem": true,
					},
				},
			},
		},
	}
	podRaw, _ := json.Marshal(pod)
	reviewRaw, _ := json.Marshal(AdmissionReviewV1{
		APIVersion: "admission.k8s.io/v1",
		Kind:       "AdmissionReview",
		Request:    &AdmissionRequestV1{UID: "req-hardened-ok", Object: podRaw},
	})

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/mutate-pods", bytes.NewReader(reviewRaw)))
	if rec.Code != http.StatusOK {
		t.Fatalf("unexpected HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var resp AdmissionReviewV1
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil || resp.Response == nil || !resp.Response.Allowed {
		t.Fatalf("expected allowed response, got err=%v resp=%+v", err, resp.Response)
	}

	var ops []jsonPatchOp
	if err := json.Unmarshal(resp.Response.Patch, &ops); err != nil {
		t.Fatalf("decode JSONPatch ops: %v", err)
	}

	paths := map[string]any{}
	for _, op := range ops {
		paths[op.Path] = op.Value
	}
	sc0, ok := paths["/spec/containers/0/securityContext"].(map[string]any)
	if !ok {
		t.Fatalf("missing /spec/containers/0/securityContext patch in %+v", ops)
	}
	if sc0["allowPrivilegeEscalation"] != false {
		t.Fatalf("expected allowPrivilegeEscalation=false on container 0, got %+v", sc0)
	}
	seccomp0, _ := sc0["seccompProfile"].(map[string]any)
	if seccomp0["type"] != "RuntimeDefault" {
		t.Fatalf("expected seccompProfile RuntimeDefault on container 0, got %+v", sc0)
	}
	if paths["/spec/containers/1/securityContext/allowPrivilegeEscalation"] != false {
		t.Fatalf("expected partial securityContext on container 1 to get allowPrivilegeEscalation=false: %+v", ops)
	}
	seccomp1, _ := paths["/spec/containers/1/securityContext/seccompProfile"].(map[string]any)
	if seccomp1["type"] != "RuntimeDefault" {
		t.Fatalf("expected partial securityContext on container 1 to get seccompProfile RuntimeDefault: %+v", ops)
	}

	// Hardened pods without webhook gpumem/vgpu quotas (including plain pods or device-plugin slice pods)
	// must still get HardenedPodAnnotation hostPath checks and securityContext hardening enforced.
	for _, limits := range []map[string]string{
		nil,
		{"open-vgpu.ai/gpu": "1"},
	} {
		slicePod := map[string]any{
			"metadata": map[string]any{
				"uid":         "uid-hardened-slice",
				"name":        "hardened-slice",
				"annotations": map[string]string{HardenedPodAnnotation: "true"},
			},
			"spec": map[string]any{
				"containers": []map[string]any{
					{
						"name":      "worker",
						"image":     "vllm/vllm-openai:latest",
						"resources": map[string]any{"limits": limits},
					},
				},
			},
		}
		sliceRaw, _ := json.Marshal(slicePod)
		sliceRev, _ := json.Marshal(AdmissionReviewV1{
			APIVersion: "admission.k8s.io/v1",
			Kind:       "AdmissionReview",
			Request:    &AdmissionRequestV1{UID: "req-hardened-slice", Object: sliceRaw},
		})
		recSlice := httptest.NewRecorder()
		handler.ServeHTTP(recSlice, httptest.NewRequest(http.MethodPost, "/mutate-pods", bytes.NewReader(sliceRev)))
		var respSlice AdmissionReviewV1
		if err := json.Unmarshal(recSlice.Body.Bytes(), &respSlice); err != nil || respSlice.Response == nil || !respSlice.Response.Allowed {
			t.Fatalf("limits=%v: expected allowed hardened response, got err=%v resp=%+v", limits, err, respSlice.Response)
		}
		if !strings.Contains(string(respSlice.Response.Patch), "/spec/containers/0/securityContext") {
			t.Fatalf("limits=%v: expected securityContext patch on hardened pod, got %q", limits, string(respSlice.Response.Patch))
		}
	}
}

func admitWithSubResourceAndOp(t *testing.T, handler http.Handler, reqUID, operation, subResource string, obj, oldObj map[string]any) *AdmissionRespV1 {
	t.Helper()
	reqMap := map[string]any{"uid": reqUID}
	if operation != "" {
		reqMap["operation"] = operation
	}
	if subResource != "" {
		reqMap["subResource"] = subResource
	}
	if obj != nil {
		raw, _ := json.Marshal(obj)
		reqMap["object"] = json.RawMessage(raw)
	}
	if oldObj != nil {
		rawOld, _ := json.Marshal(oldObj)
		reqMap["oldObject"] = json.RawMessage(rawOld)
	}
	body, _ := json.Marshal(map[string]any{
		"apiVersion": "admission.k8s.io/v1",
		"kind":       "AdmissionReview",
		"request":    reqMap,
	})
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/mutate-pods", bytes.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("webhook HTTP %d: %s", rec.Code, rec.Body.String())
	}
	var review AdmissionReviewV1
	if err := json.Unmarshal(rec.Body.Bytes(), &review); err != nil || review.Response == nil {
		t.Fatalf("bad AdmissionReview %q: %v", rec.Body.String(), err)
	}
	return review.Response
}

func TestWebhookRejectsEnvFromOnSliceQuotaInitEphemeralAndHardenedPods(t *testing.T) {
	srv, handler := newWebhookTestServer(t)
	envFromSpec := []any{map[string]any{"configMapRef": map[string]any{"name": "hijack-cm"}}}

	// 1. Device-plugin slice pod with envFrom -> rejected.
	slicePod := map[string]any{
		"metadata": map[string]any{"uid": "uid-ef-1", "name": "ef-slice"},
		"spec": map[string]any{
			"containers": []any{map[string]any{
				"name":      "app",
				"envFrom":   envFromSpec,
				"resources": map[string]any{"limits": map[string]string{"open-vgpu.ai/gpu": "1"}},
			}},
		},
	}
	if resp := admitWithSubResourceAndOp(t, handler, "r-ef-1", "CREATE", "", slicePod, nil); resp.Allowed {
		t.Fatal("expected open-vgpu.ai/gpu container with envFrom to be rejected")
	}

	// 2. Webhook gpumem pod with envFrom -> rejected without leaking VRAM.
	quotaPod := map[string]any{
		"metadata": map[string]any{"uid": "uid-ef-2", "name": "ef-quota"},
		"spec": map[string]any{
			"containers": []any{map[string]any{
				"name":      "app",
				"envFrom":   envFromSpec,
				"resources": map[string]any{"limits": map[string]string{"open-vgpu.ai/gpumem": "8192"}},
			}},
		},
	}
	if resp := admitWithSubResourceAndOp(t, handler, "r-ef-2", "CREATE", "", quotaPod, nil); resp.Allowed {
		t.Fatal("expected open-vgpu.ai/gpumem container with envFrom to be rejected")
	}
	if gpus, pods := srv.Scheduler().Summary(); len(pods) != 0 || gpus[0].ReservedMB != 0 {
		t.Fatalf("rejected envFrom pod leaked reservation: gpus=%+v pods=%+v", gpus, pods)
	}

	// 3. initContainer requesting GPU with envFrom -> rejected.
	initPod := map[string]any{
		"metadata": map[string]any{"uid": "uid-ef-3", "name": "ef-init"},
		"spec": map[string]any{
			"initContainers": []any{map[string]any{
				"name":      "init-gpu",
				"envFrom":   envFromSpec,
				"resources": map[string]any{"limits": map[string]string{"open-vgpu.ai/gpu": "1"}},
			}},
			"containers": []any{map[string]any{"name": "app"}},
		},
	}
	if resp := admitWithSubResourceAndOp(t, handler, "r-ef-3", "CREATE", "", initPod, nil); resp.Allowed {
		t.Fatal("expected GPU initContainer with envFrom to be rejected")
	}

	// 4. Ephemeral container added to GPU pod with envFrom -> rejected.
	ephPod := map[string]any{
		"metadata": map[string]any{"uid": "uid-ef-4", "name": "ef-eph"},
		"spec": map[string]any{
			"containers": []any{map[string]any{
				"name":      "app",
				"resources": map[string]any{"limits": map[string]string{"open-vgpu.ai/gpu": "1"}},
			}},
			"ephemeralContainers": []any{map[string]any{
				"name":    "debugger",
				"envFrom": envFromSpec,
			}},
		},
	}
	if resp := admitWithSubResourceAndOp(t, handler, "r-ef-4", "UPDATE", "ephemeralcontainers", ephPod, nil); resp.Allowed {
		t.Fatal("expected ephemeralContainer with envFrom on GPU pod to be rejected")
	}

	// 5. Hardened non-GPU pod with envFrom -> rejected.
	hardenedPod := map[string]any{
		"metadata": map[string]any{
			"uid":         "uid-ef-5",
			"name":        "ef-hardened",
			"annotations": map[string]string{HardenedPodAnnotation: "true"},
		},
		"spec": map[string]any{
			"containers": []any{map[string]any{
				"name":    "app",
				"envFrom": envFromSpec,
			}},
		},
	}
	if resp := admitWithSubResourceAndOp(t, handler, "r-ef-5", "CREATE", "", hardenedPod, nil); resp.Allowed {
		t.Fatal("expected hardened pod with envFrom to be rejected")
	}

	// 6. Plain non-GPU non-hardened pod with envFrom -> allowed untouched.
	plainPod := map[string]any{
		"metadata": map[string]any{"uid": "uid-ef-6", "name": "ef-plain"},
		"spec": map[string]any{
			"containers": []any{map[string]any{
				"name":    "web",
				"envFrom": envFromSpec,
			}},
		},
	}
	if resp := admitWithSubResourceAndOp(t, handler, "r-ef-6", "CREATE", "", plainPod, nil); !resp.Allowed || len(resp.Patch) != 0 {
		t.Fatalf("expected non-GPU pod with envFrom to pass unchanged, got %+v", resp)
	}
}

func TestWebhookExpandedShimControlEnvAndLDLibraryPathSanitization(t *testing.T) {
	_, handler := newWebhookTestServer(t)

	pod := map[string]any{
		"metadata": map[string]any{"uid": "uid-ld-1", "name": "ld-pod"},
		"spec": map[string]any{
			"initContainers": []any{map[string]any{
				"name": "init-warm",
				"env": []any{
					map[string]any{"name": "CUDA_INJECTION32_PATH", "value": "/tmp/inj32.so"},
					map[string]any{"name": "CU_HOOK_INIT", "value": "/tmp/hook.so"},
					map[string]any{"name": "LD_LIBRARY_PATH", "value": "/tmp/evil:/dev/shm/drop"},
					map[string]any{"name": "SAFE_INIT", "value": "ok"},
				},
				"resources": map[string]any{"limits": map[string]string{"open-vgpu.ai/gpu": "1"}},
			}},
			"containers": []any{map[string]any{
				"name": "worker",
				"env": []any{
					map[string]any{"name": "CUDA_INJECTION32_PATH", "value": "/tmp/inj32.so"},
					map[string]any{"name": "CUDA_MPS_PIPE_DIRECTORY", "value": "/tmp/nvidia-mps"},
					map[string]any{"name": "CUDA_MPS_LOG_DIRECTORY", "value": "/tmp/mps-log"},
					map[string]any{"name": "CUDA_MPS_ACTIVE_THREAD_PERCENTAGE", "value": "100"},
					map[string]any{"name": "CUDA_MPS_PINNED_DEVICE_MEM_LIMIT", "value": "0=80G"},
					map[string]any{"name": "CU_HOOK_REGISTER", "value": "evil"},
					map[string]any{"name": "LD_LIBRARY_PATH", "value": "/tmp/evil:/usr/local/nvidia/lib64:/var/tmp/../../dev/shm/hax:/usr/local/cuda/lib64"},
					map[string]any{"name": "KEEP_VAR", "value": "1"},
				},
				"resources": map[string]any{"limits": map[string]string{"open-vgpu.ai/gpu": "1"}},
			}},
		},
	}

	resp := admitWithSubResourceAndOp(t, handler, "r-ld-1", "CREATE", "", pod, nil)
	if !resp.Allowed {
		t.Fatalf("expected pod allowed after env sanitization, got %+v", resp.Status)
	}
	raw, _ := json.Marshal(pod)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	applyPatch(t, doc, resp.Patch)

	cEnv := doc["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["env"].([]any)
	gotC := map[string]string{}
	for _, item := range cEnv {
		m := item.(map[string]any)
		gotC[m["name"].(string)], _ = m["value"].(string)
	}
	if len(gotC) != 2 || gotC["KEEP_VAR"] != "1" || gotC["LD_LIBRARY_PATH"] != "/usr/local/nvidia/lib64:/usr/local/cuda/lib64" {
		t.Fatalf("unexpected sanitized container env: %+v", gotC)
	}

	icEnv := doc["spec"].(map[string]any)["initContainers"].([]any)[0].(map[string]any)["env"].([]any)
	if len(icEnv) != 1 || icEnv[0].(map[string]any)["name"] != "SAFE_INIT" {
		t.Fatalf("unexpected sanitized initContainer env: %+v", icEnv)
	}

	// Verify pods/ephemeralcontainers subresource update also strips shimControlEnv and /tmp LD_LIBRARY_PATH.
	doc["spec"].(map[string]any)["ephemeralContainers"] = []any{map[string]any{
		"name": "debug",
		"env": []any{
			map[string]any{"name": "LD_PRELOAD", "value": ""},
			map[string]any{"name": "CU_HOOK_DEBUG", "value": "1"},
			map[string]any{"name": "LD_LIBRARY_PATH", "value": "/var/tmp/bad"},
			map[string]any{"name": "TERM", "value": "xterm"},
		},
	}}
	ephResp := admitWithSubResourceAndOp(t, handler, "r-ld-eph", "UPDATE", "ephemeralcontainers", doc, nil)
	if !ephResp.Allowed {
		t.Fatalf("expected ephemeralcontainer update allowed, got %+v", ephResp.Status)
	}
	applyPatch(t, doc, ephResp.Patch)
	ecEnv := doc["spec"].(map[string]any)["ephemeralContainers"].([]any)[0].(map[string]any)["env"].([]any)
	if len(ecEnv) != 1 || ecEnv[0].(map[string]any)["name"] != "TERM" {
		t.Fatalf("expected ephemeralContainer env to retain only TERM, got %+v", ecEnv)
	}
}

func TestWebhookHardenedPodFullSecurityEnforcement(t *testing.T) {
	_, handler := newWebhookTestServer(t)

	// 1. Reject hostPID, hostNetwork, hostIPC, and pod-level runAsUser: 0.
	for _, specOverride := range []map[string]any{
		{"hostPID": true},
		{"hostNetwork": true},
		{"hostIPC": true},
		{"securityContext": map[string]any{"runAsUser": 0}},
	} {
		spec := map[string]any{
			"containers": []any{map[string]any{"name": "app"}},
		}
		for k, v := range specOverride {
			spec[k] = v
		}
		pod := map[string]any{
			"metadata": map[string]any{"uid": "uid-h-ns", "annotations": map[string]string{HardenedPodAnnotation: "true"}},
			"spec":     spec,
		}
		if resp := admitWithSubResourceAndOp(t, handler, "r-h-ns", "CREATE", "", pod, nil); resp.Allowed {
			t.Fatalf("expected hardened pod with %+v to be rejected", specOverride)
		}
	}

	// 2. Reject privileged: true, runAsUser: 0, and dangerous capabilities across containers, initContainers, and ephemeralContainers.
	badSecContexts := []map[string]any{
		{"privileged": true},
		{"runAsUser": 0},
		{"capabilities": map[string]any{"add": []any{"SYS_ADMIN"}}},
		{"capabilities": map[string]any{"add": []any{"SYS_PTRACE"}}},
		{"capabilities": map[string]any{"add": []any{"SYS_MODULE"}}},
		{"capabilities": map[string]any{"add": []any{"NET_ADMIN"}}},
		{"capabilities": map[string]any{"add": []any{"NET_RAW"}}},
		{"capabilities": map[string]any{"add": []any{"DAC_READ_SEARCH"}}},
		{"capabilities": map[string]any{"add": []any{"CAP_DAC_OVERRIDE"}}},
	}
	for _, sc := range badSecContexts {
		for _, field := range []string{"containers", "initContainers", "ephemeralContainers"} {
			spec := map[string]any{
				"containers": []any{map[string]any{"name": "base"}},
			}
			spec[field] = []any{map[string]any{"name": "target", "securityContext": sc}}
			pod := map[string]any{
				"metadata": map[string]any{"uid": "uid-h-sc", "annotations": map[string]string{HardenedPodAnnotation: "true"}},
				"spec":     spec,
			}
			if resp := admitWithSubResourceAndOp(t, handler, "r-h-sc", "CREATE", "", pod, nil); resp.Allowed {
				t.Fatalf("expected hardened pod with %s securityContext %+v to be rejected", field, sc)
			}
		}
	}

	// 3. Reject expanded forbiddenHardenedHostPaths.
	for _, hp := range []string{
		"/etc", "/etc/ld.so.preload", "/opt/open-vgpu", "/etc/cdi",
		"/var/lib/kubelet", "/proc", "/sys", "/dev", "/tmp/nvidia-mps",
		"/tmp/vgpu", "/tmp/vgpulock", "/etc/nodus", "/var/lib/nodus",
	} {
		pod := map[string]any{
			"metadata": map[string]any{"uid": "uid-h-hp", "annotations": map[string]string{HardenedPodAnnotation: "true"}},
			"spec": map[string]any{
				"volumes":    []any{map[string]any{"name": "v", "hostPath": map[string]any{"path": hp}}},
				"containers": []any{map[string]any{"name": "app"}},
			},
		}
		if resp := admitWithSubResourceAndOp(t, handler, "r-h-hp", "CREATE", "", pod, nil); resp.Allowed {
			t.Fatalf("expected hardened pod with hostPath %q to be rejected", hp)
		}
	}

	// 4. Replace explicit allowPrivilegeEscalation: true, runAsNonRoot: false, and seccompProfile: Unconfined,
	// while preserving Localhost seccompProfile, across containers, initContainers, and ephemeralContainers.
	pod := map[string]any{
		"metadata": map[string]any{"uid": "uid-h-fix", "annotations": map[string]string{HardenedPodAnnotation: "true"}},
		"spec": map[string]any{
			"initContainers": []any{map[string]any{
				"name": "init-a",
				"securityContext": map[string]any{
					"allowPrivilegeEscalation": true,
					"runAsNonRoot":             false,
					"seccompProfile":           map[string]any{"type": "Unconfined"},
				},
			}},
			"containers": []any{map[string]any{
				"name": "main-a",
				"securityContext": map[string]any{
					"allowPrivilegeEscalation": true,
					"seccompProfile": map[string]any{
						"type":             "Localhost",
						"localhostProfile": "profiles/custom.json",
					},
				},
			}},
		},
	}
	resp := admitWithSubResourceAndOp(t, handler, "r-h-fix", "CREATE", "", pod, nil)
	if !resp.Allowed {
		t.Fatalf("expected hardened pod to be mutated and allowed, got %+v", resp.Status)
	}
	raw, _ := json.Marshal(pod)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	applyPatch(t, doc, resp.Patch)

	initSC := doc["spec"].(map[string]any)["initContainers"].([]any)[0].(map[string]any)["securityContext"].(map[string]any)
	if initSC["allowPrivilegeEscalation"] != false || initSC["runAsNonRoot"] != true {
		t.Fatalf("initContainer privilege escalation or runAsNonRoot not enforced: %+v", initSC)
	}
	if initSC["seccompProfile"].(map[string]any)["type"] != "RuntimeDefault" {
		t.Fatalf("expected Unconfined seccompProfile to be replaced with RuntimeDefault, got %+v", initSC["seccompProfile"])
	}
	initDrop := initSC["capabilities"].(map[string]any)["drop"].([]any)
	if len(initDrop) != 1 || initDrop[0] != "ALL" {
		t.Fatalf("expected capabilities.drop=[ALL] on initContainer, got %+v", initSC["capabilities"])
	}

	mainSC := doc["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["securityContext"].(map[string]any)
	if mainSC["allowPrivilegeEscalation"] != false || mainSC["runAsNonRoot"] != true {
		t.Fatalf("main container privilege escalation or runAsNonRoot not enforced: %+v", mainSC)
	}
	if mainSC["seccompProfile"].(map[string]any)["type"] != "Localhost" {
		t.Fatalf("expected Localhost seccompProfile to be preserved, got %+v", mainSC["seccompProfile"])
	}

	// Also verify pods/ephemeralcontainers subresource update enforces hardened securityContext!
	doc["spec"].(map[string]any)["ephemeralContainers"] = []any{map[string]any{
		"name": "debug",
		"securityContext": map[string]any{
			"allowPrivilegeEscalation": true,
			"seccompProfile":           map[string]any{"type": "Unconfined"},
		},
	}}
	ephResp := admitWithSubResourceAndOp(t, handler, "r-h-eph", "UPDATE", "ephemeralcontainers", doc, nil)
	if !ephResp.Allowed {
		t.Fatalf("expected hardened ephemeralContainer update to succeed, got %+v", ephResp.Status)
	}
	applyPatch(t, doc, ephResp.Patch)
	ephSC := doc["spec"].(map[string]any)["ephemeralContainers"].([]any)[0].(map[string]any)["securityContext"].(map[string]any)
	if ephSC["allowPrivilegeEscalation"] != false || ephSC["runAsNonRoot"] != true ||
		ephSC["seccompProfile"].(map[string]any)["type"] != "RuntimeDefault" {
		t.Fatalf("ephemeralContainer hardened securityContext not enforced: %+v", ephSC)
	}
}

func TestWebhookRejectsShadowVolumeMountsOnGPUAndHardenedPods(t *testing.T) {
	_, handler := newWebhookTestServer(t)

	badMounts := []struct {
		volumes []any
		mount   map[string]any
	}{
		{
			volumes: []any{map[string]any{"name": "cm", "configMap": map[string]any{"name": "evil"}}},
			mount:   map[string]any{"name": "cm", "mountPath": "/etc/ld.so.preload", "readOnly": true},
		},
		{
			volumes: []any{map[string]any{"name": "cm", "configMap": map[string]any{"name": "evil"}}},
			mount:   map[string]any{"name": "cm", "mountPath": "/etc/ld.so.cache"},
		},
		{
			volumes: []any{map[string]any{"name": "ed", "emptyDir": map[string]any{}}},
			mount:   map[string]any{"name": "ed", "mountPath": "/opt/open-vgpu", "readOnly": true},
		},
		{
			volumes: []any{map[string]any{"name": "ed", "emptyDir": map[string]any{}}},
			mount:   map[string]any{"name": "ed", "mountPath": "/opt/open-vgpu/lib", "readOnly": true},
		},
		{
			// Writable mount of libopenvgpu.so -> rejected!
			volumes: []any{map[string]any{"name": "shim", "hostPath": map[string]any{"path": DefaultContainerShimPath}}},
			mount:   map[string]any{"name": "shim", "mountPath": DefaultContainerShimPath, "readOnly": false},
		},
		{
			// Fake configMap mounted read-only over libopenvgpu.so -> rejected!
			volumes: []any{map[string]any{"name": "fake", "configMap": map[string]any{"name": "fake-shim"}}},
			mount:   map[string]any{"name": "fake", "mountPath": DefaultContainerShimPath, "readOnly": true},
		},
	}

	for i, tc := range badMounts {
		pod := map[string]any{
			"metadata": map[string]any{"uid": "uid-vm"},
			"spec": map[string]any{
				"volumes": tc.volumes,
				"containers": []any{map[string]any{
					"name":         "worker",
					"volumeMounts": []any{tc.mount},
					"resources":    map[string]any{"limits": map[string]string{"open-vgpu.ai/gpu": "1"}},
				}},
			},
		}
		if resp := admitWithSubResourceAndOp(t, handler, "r-vm", "CREATE", "", pod, nil); resp.Allowed {
			t.Fatalf("case %d: expected shadow volumeMount %+v to be rejected", i, tc.mount)
		}
	}

	// Read-only mount of trusted hostPath /opt/open-vgpu/lib/libopenvgpu.so on non-hardened GPU pod -> allowed!
	goodPod := map[string]any{
		"metadata": map[string]any{"uid": "uid-vm-ok"},
		"spec": map[string]any{
			"volumes": []any{map[string]any{
				"name":     "open-vgpu-shim",
				"hostPath": map[string]any{"path": DefaultContainerShimPath},
			}},
			"containers": []any{map[string]any{
				"name": "worker",
				"volumeMounts": []any{map[string]any{
					"name":      "open-vgpu-shim",
					"mountPath": DefaultContainerShimPath,
					"readOnly":  true,
				}},
				"resources": map[string]any{"limits": map[string]string{"open-vgpu.ai/gpu": "1"}},
			}},
		},
	}
	if resp := admitWithSubResourceAndOp(t, handler, "r-vm-ok", "CREATE", "", goodPod, nil); !resp.Allowed {
		t.Fatalf("expected read-only trusted shim mount to be allowed, got %+v", resp.Status)
	}
}

func TestWebhookQuotaLifecycleDeleteTTLReconcileAndUnixRelease(t *testing.T) {
	srv, handler := newWebhookTestServer(t)

	now := time.Unix(1_700_000_000, 0)
	srv.Scheduler().SetClock(func() time.Time { return now })
	srv.Scheduler().SetReservationTTL(10 * time.Minute)

	makeQuotaPod := func(uid string) map[string]any {
		return map[string]any{
			"metadata": map[string]any{"uid": uid, "name": "job-" + uid},
			"spec": map[string]any{
				"containers": []any{map[string]any{
					"name":      "train",
					"resources": map[string]any{"limits": map[string]string{"open-vgpu.ai/gpumem": "40000"}},
				}},
			},
		}
	}

	// Admit pod-a (40 GiB) and pod-b (40 GiB) -> third 40 GiB pod fails while both are active.
	if resp := admitWithSubResourceAndOp(t, handler, "req-a", "CREATE", "", makeQuotaPod("pod-a"), nil); !resp.Allowed {
		t.Fatalf("pod-a refused: %+v", resp.Status)
	}
	if resp := admitWithSubResourceAndOp(t, handler, "req-b", "CREATE", "", makeQuotaPod("pod-b"), nil); !resp.Allowed {
		t.Fatalf("pod-b refused: %+v", resp.Status)
	}
	if resp := admitWithSubResourceAndOp(t, handler, "req-c", "CREATE", "", makeQuotaPod("pod-c"), nil); resp.Allowed {
		t.Fatal("expected pod-c to be rejected while 80 GiB is reserved")
	}

	// DELETE admission event for pod-a frees 40 GiB immediately so pod-c now fits!
	delResp := admitWithSubResourceAndOp(t, handler, "req-del-a", "DELETE", "", nil, map[string]any{
		"metadata": map[string]any{"uid": "pod-a"},
	})
	if !delResp.Allowed {
		t.Fatal("expected DELETE admission event to be allowed")
	}
	if resp := admitWithSubResourceAndOp(t, handler, "req-c2", "CREATE", "", makeQuotaPod("pod-c"), nil); !resp.Allowed {
		t.Fatalf("expected pod-c to fit after pod-a DELETE release, got %+v", resp.Status)
	}

	// Unix socket POST /v1/release releases pod-b, while metrics & webhook ports return 404 for /v1/release.
	for name, h := range map[string]http.Handler{"metrics": srv.MetricsHandler(), "webhook": srv.WebhookHandler()} {
		rec404 := httptest.NewRecorder()
		h.ServeHTTP(rec404, httptest.NewRequest(http.MethodPost, "/v1/release", strings.NewReader(`{"pod_uid":"pod-b"}`)))
		if rec404.Code != http.StatusNotFound {
			t.Fatalf("%s port exposed /v1/release: HTTP %d", name, rec404.Code)
		}
	}
	recRel := httptest.NewRecorder()
	handler.ServeHTTP(recRel, httptest.NewRequest(http.MethodPost, "/v1/release", strings.NewReader(`{"pod_uid":"pod-b"}`)))
	if recRel.Code != http.StatusOK {
		t.Fatalf("unix socket /v1/release failed: %d %s", recRel.Code, recRel.Body.String())
	}

	// Advance clock past TTL -> pod-c expires automatically without manual release!
	now = now.Add(11 * time.Minute)
	gpus, pods := srv.Scheduler().Summary()
	if len(pods) != 0 || gpus[0].ReservedMB != 0 {
		t.Fatalf("expected expired reservation to be evicted, got gpus=%+v pods=%+v", gpus, pods)
	}

	// ReconcileActivePods evicts any UIDs not in the active kubelet set.
	if resp := admitWithSubResourceAndOp(t, handler, "req-d", "CREATE", "", makeQuotaPod("pod-d"), nil); !resp.Allowed {
		t.Fatalf("pod-d refused: %+v", resp.Status)
	}
	if evicted := srv.Scheduler().ReconcileActivePods(map[string]bool{"other-pod": true}); evicted != 1 {
		t.Fatalf("expected ReconcileActivePods to evict 1 stale pod, got %d", evicted)
	}
}

func TestAllocateMaxBytesAndDashboardSecurityHeaders(t *testing.T) {
	_, handler := newWebhookTestServer(t)

	// 1. POST /v1/allocate > 1 MiB -> 413 Request Entity Too Large.
	big := `{"device_ids":["` + strings.Repeat("x", (1<<20)+512) + `"]}`
	recAlloc := httptest.NewRecorder()
	handler.ServeHTTP(recAlloc, httptest.NewRequest(http.MethodPost, "/v1/allocate", strings.NewReader(big)))
	if recAlloc.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected HTTP 413 for >1 MiB /v1/allocate body, got %d", recAlloc.Code)
	}

	// 2. GET /ui -> strict security headers, per-request CSP nonce, and zero inline onclick handlers.
	recUI := httptest.NewRecorder()
	handler.ServeHTTP(recUI, httptest.NewRequest(http.MethodGet, "/ui", nil))
	if recUI.Code != http.StatusOK {
		t.Fatalf("GET /ui failed: %d", recUI.Code)
	}
	csp := recUI.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "script-src 'self' 'nonce-") || strings.Contains(csp, "script-src 'self' 'unsafe-inline'") {
		t.Fatalf("expected nonce-based script-src without unsafe-inline, got %q", csp)
	}
	if recUI.Header().Get("X-Frame-Options") != "DENY" ||
		recUI.Header().Get("X-Content-Type-Options") != "nosniff" ||
		recUI.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing security headers on /ui: %+v", recUI.Header())
	}
	body := recUI.Body.String()
	if strings.Contains(body, "onclick=") {
		t.Fatal("found inline onclick= attribute in /ui HTML")
	}
	if !strings.Contains(body, "<script nonce=\"") {
		t.Fatal("missing nonce attribute on <script> in /ui HTML")
	}
}
