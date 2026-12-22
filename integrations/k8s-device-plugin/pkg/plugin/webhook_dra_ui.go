package plugin

import (
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"sort"
	"strconv"
	"strings"
)

const (
	DRADriverName      = "gpu.open-vgpu.ai"
	DRADeviceClassName = "gpu.open-vgpu.ai"
)

// AdmissionReviewV1 implements Kubernetes admission.k8s.io/v1 AdmissionReview with zero external K8s SDK bloat.
type AdmissionReviewV1 struct {
	APIVersion string              `json:"apiVersion"`
	Kind       string              `json:"kind"`
	Request    *AdmissionRequestV1 `json:"request,omitempty"`
	Response   *AdmissionRespV1    `json:"response,omitempty"`
}

type AdmissionRequestV1 struct {
	UID    string          `json:"uid"`
	Object json.RawMessage `json:"object"`
}

type AdmissionRespV1 struct {
	UID       string          `json:"uid"`
	Allowed   bool            `json:"allowed"`
	PatchType string          `json:"patchType,omitempty"`
	Patch     []byte          `json:"patch,omitempty"` // json.Marshal base64-encodes []byte per K8s AdmissionReview spec!
	Status    *AdmissionError `json:"status,omitempty"`
}

type AdmissionError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type partialPod struct {
	Metadata struct {
		UID         string            `json:"uid"`
		Name        string            `json:"name"`
		GenerateName string           `json:"generateName"`
		Annotations map[string]string `json:"annotations"`
	} `json:"metadata"`
	Spec struct {
		Volumes    []map[string]any `json:"volumes"`
		Containers []struct {
			Name         string `json:"name"`
			Env          []struct {
				Name  string `json:"name"`
				Value string `json:"value"`
			} `json:"env"`
			VolumeMounts []map[string]any `json:"volumeMounts"`
			Resources    struct {
				Limits map[string]string `json:"limits"`
			} `json:"resources"`
		} `json:"containers"`
	} `json:"spec"`
}

type jsonPatchOp struct {
	Op    string `json:"op"`
	Path  string `json:"path"`
	Value any    `json:"value,omitempty"`
}

// HandleMutatePod handles Kubernetes MutatingAdmissionWebhook POST /mutate-pods requests,
// supporting both native open-vgpu.ai/* and drop-in HAMi nvidia.com/gpumem & gpucores requests.
func (s *Server) HandleMutatePod(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var review AdmissionReviewV1
	if err := json.NewDecoder(r.Body).Decode(&review); err != nil || review.Request == nil {
		http.Error(w, "invalid AdmissionReview payload", http.StatusBadRequest)
		return
	}

	reply := func(resp AdmissionRespV1) {
		resp.UID = review.Request.UID
		out := AdmissionReviewV1{
			APIVersion: "admission.k8s.io/v1",
			Kind:       "AdmissionReview",
			Response:   &resp,
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(out)
	}

	var pod partialPod
	if err := json.Unmarshal(review.Request.Object, &pod); err != nil || len(pod.Spec.Containers) == 0 {
		reply(AdmissionRespV1{Allowed: true})
		return
	}

	podUID := pod.Metadata.UID
	if podUID == "" {
		podUID = review.Request.UID
	}
	podName := pod.Metadata.Name
	if podName == "" {
		podName = pod.Metadata.GenerateName + podUID
	}

	// Find the first container requesting open-vgpu or HAMi fractional GPU resources.
	targetIdx := -1
	var gpuReq PodGPURequest
	for idx, c := range pod.Spec.Containers {
		req, matched, err := ParsePodGPURequest(podUID, podName, c.Resources.Limits, pod.Metadata.Annotations)
		if err != nil {
			s.bumpDenials()
			reply(AdmissionRespV1{
				Allowed: false,
				Status:  &AdmissionError{Code: http.StatusUnprocessableEntity, Message: err.Error()},
			})
			return
		}
		if matched {
			targetIdx = idx
			gpuReq = req
			break
		}
	}
	if targetIdx < 0 {
		reply(AdmissionRespV1{Allowed: true})
		return
	}

	dec, err := s.sched.SchedulePod(gpuReq)
	if err != nil {
		s.bumpDenials()
		reply(AdmissionRespV1{
			Allowed: false,
			Status:  &AdmissionError{Code: http.StatusConflict, Message: err.Error()},
		})
		return
	}

	// Build RFC 6902 JSONPatch operations for annotations, volumes, env, and volumeMounts.
	var ops []jsonPatchOp
	assignedCSV := strings.Join(dec.GPUUUIDs, ",")
	if pod.Metadata.Annotations == nil {
		ops = append(ops, jsonPatchOp{
			Op:   "add",
			Path: "/metadata/annotations",
			Value: map[string]string{
				"open-vgpu.ai/assigned-gpus":   assignedCSV,
				"open-vgpu.ai/scheduler-policy": dec.Policy,
			},
		})
	} else {
		ops = append(ops,
			jsonPatchOp{Op: "add", Path: "/metadata/annotations/open-vgpu.ai~1assigned-gpus", Value: assignedCSV},
			jsonPatchOp{Op: "add", Path: "/metadata/annotations/open-vgpu.ai~1scheduler-policy", Value: dec.Policy},
		)
	}

	shimVol := map[string]any{
		"name": "open-vgpu-shim",
		"hostPath": map[string]any{
			"path": s.alloc.Config().HostShimPath,
			"type": "File",
		},
	}
	if pod.Spec.Volumes == nil {
		ops = append(ops, jsonPatchOp{Op: "add", Path: "/spec/volumes", Value: []any{shimVol}})
	} else {
		ops = append(ops, jsonPatchOp{Op: "add", Path: "/spec/volumes/-", Value: shimVol})
	}

	c := pod.Spec.Containers[targetIdx]
	envKeys := make([]string, 0, len(dec.Spec.Env))
	for k := range dec.Spec.Env {
		envKeys = append(envKeys, k)
	}
	sort.Strings(envKeys)

	mergedEnv := make([]map[string]string, 0, len(c.Env)+len(envKeys))
	for _, existing := range c.Env {
		if _, overridden := dec.Spec.Env[existing.Name]; overridden || existing.Name == "LD_AUDIT" || existing.Name == "CUDA_INJECTION64_PATH" {
			continue
		}
		mergedEnv = append(mergedEnv, map[string]string{"name": existing.Name, "value": existing.Value})
	}
	for _, k := range envKeys {
		mergedEnv = append(mergedEnv, map[string]string{"name": k, "value": dec.Spec.Env[k]})
	}
	ops = append(ops, jsonPatchOp{
		Op:    "add",
		Path:  fmt.Sprintf("/spec/containers/%d/env", targetIdx),
		Value: mergedEnv,
	})

	shimMount := map[string]any{
		"name":      "open-vgpu-shim",
		"mountPath": DefaultContainerShimPath,
		"readOnly":  true,
	}
	if c.VolumeMounts == nil {
		ops = append(ops, jsonPatchOp{
			Op:    "add",
			Path:  fmt.Sprintf("/spec/containers/%d/volumeMounts", targetIdx),
			Value: []any{shimMount},
		})
	} else {
		ops = append(ops, jsonPatchOp{
			Op:    "add",
			Path:  fmt.Sprintf("/spec/containers/%d/volumeMounts/-", targetIdx),
			Value: shimMount,
		})
	}

	patchBytes, err := json.Marshal(ops)
	if err != nil {
		http.Error(w, "failed to marshal JSONPatch", http.StatusInternalServerError)
		return
	}
	reply(AdmissionRespV1{
		Allowed:   true,
		PatchType: "JSONPatch",
		Patch:     patchBytes,
	})
}

// BuildDRADeviceClass returns a Kubernetes 1.32+ resource.k8s.io/v1beta1 DeviceClass for open-vgpu.
func BuildDRADeviceClass() map[string]any {
	return map[string]any{
		"apiVersion": "resource.k8s.io/v1beta1",
		"kind":       "DeviceClass",
		"metadata": map[string]any{
			"name": DRADeviceClassName,
		},
		"spec": map[string]any{
			"selectors": []map[string]any{
				{
					"cel": map[string]any{
						"expression": fmt.Sprintf("device.driver == %q", DRADriverName),
					},
				},
			},
		},
	}
}

// BuildDRAResourceSlice emits a Kubernetes 1.32+ resource.k8s.io/v1beta1 ResourceSlice advertising
// all healthy GPUs on `nodeName` with consumable memory capacity and topology attributes.
func (s *Server) BuildDRAResourceSlice(nodeName string) map[string]any {
	if nodeName == "" {
		nodeName = "gpu-node-0"
	}
	gpuSummaries, _ := s.sched.Summary()
	devices := make([]map[string]any, 0, len(gpuSummaries))
	for _, g := range gpuSummaries {
		if !g.Healthy {
			continue
		}
		attrs := map[string]any{
			"index":    map[string]any{"int": g.Index},
			"uuid":     map[string]any{"string": g.UUID},
			"model":    map[string]any{"string": g.Name},
			"numaNode": map[string]any{"int": g.NUMANode},
		}
		if len(g.NVLinkPeers) > 0 {
			peers := make([]string, len(g.NVLinkPeers))
			for i, p := range g.NVLinkPeers {
				peers[i] = strconv.Itoa(p)
			}
			attrs["nvlinkPeers"] = map[string]any{"string": strings.Join(peers, ",")}
		}
		devices = append(devices, map[string]any{
			"name": fmt.Sprintf("gpu-%d", g.Index),
			"basic": map[string]any{
				"attributes": attrs,
				"capacity": map[string]any{
					"memory":  fmt.Sprintf("%dMi", g.AllocatableMB),
					"freeMem": fmt.Sprintf("%dMi", g.FreeMB),
					"cores":   strconv.Itoa(100 - g.ReservedCores),
				},
			},
		})
	}
	return map[string]any{
		"apiVersion": "resource.k8s.io/v1beta1",
		"kind":       "ResourceSlice",
		"metadata": map[string]any{
			"name": fmt.Sprintf("%s-%s", nodeName, DRADriverName),
		},
		"spec": map[string]any{
			"nodeName": nodeName,
			"driver":   DRADriverName,
			"pool": map[string]any{
				"name":               nodeName,
				"generation":         1,
				"resourceSliceCount": 1,
			},
			"devices": devices,
		},
	}
}

// RenderDashboardHTML renders a zero-dependency live operator WebUI (replacing HAMi-WebUI with 0 extra pods).
func (s *Server) RenderDashboardHTML() string {
	gpus, pods := s.sched.Summary()
	s.mu.RLock()
	denials := s.denials
	s.mu.RUnlock()

	var cards strings.Builder
	for _, g := range gpus {
		pct := uint64(0)
		if g.AllocatableMB > 0 {
			pct = (g.ReservedMB * 100) / g.AllocatableMB
		}
		badge := `<span class="ok">HEALTHY</span>`
		if !g.Healthy {
			badge = `<span class="bad">QUARANTINED</span>`
		}
		fmt.Fprintf(&cards,
			`<div class="card"><div class="row"><b>GPU %d · %s</b>%s</div>`+
				`<div class="meta">%s · NUMA %d · Active Pods: %d · Compute Reserved: %d%%</div>`+
				`<div class="bar"><div class="fill" style="width:%d%%"></div></div>`+
				`<div class="meta">%d MiB reserved / %d MiB allocatable (%d MiB free)</div></div>`,
			g.Index, html.EscapeString(g.Name), badge,
			html.EscapeString(g.UUID), g.NUMANode, g.ActivePodCount, g.ReservedCores,
			pct, g.ReservedMB, g.AllocatableMB, g.FreeMB,
		)
	}

	var rows strings.Builder
	for _, p := range pods {
		fmt.Fprintf(&rows,
			`<tr><td>%s</td><td>%v</td><td>%v MiB</td><td>%d%%</td><td>%s</td><td>%s</td></tr>`,
			html.EscapeString(p.PodName), p.GPUIndices, p.MemoryMBPerGPU, p.ComputePctPerGPU,
			html.EscapeString(p.Policy), html.EscapeString(p.GangGroup),
		)
	}
	if rows.Len() == 0 {
		rows.WriteString(`<tr><td colspan="6" style="color:#8b949e">No active fractional pods scheduled yet.</td></tr>`)
	}

	return fmt.Sprintf(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>open-vgpu Operator Console</title>
<style>
body{background:#0d1117;color:#e6edf3;font:14px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;margin:0;padding:28px}
h1{font-size:20px;margin:0 0 6px} .sub{color:#8b949e;margin-bottom:22px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;margin-bottom:24px}
.card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:16px}
.row{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px}
.meta{color:#8b949e;font-size:12px;margin:4px 0}
.ok{background:#23863633;color:#3fb950;padding:2px 8px;border-radius:12px;font-size:11px}
.bad{background:#da363333;color:#f85149;padding:2px 8px;border-radius:12px;font-size:11px}
.bar{background:#21262d;height:8px;border-radius:4px;overflow:hidden;margin:8px 0}
.fill{background:#8957e5;height:100%%}
table{width:100%%;border-collapse:collapse;background:#161b22;border:1px solid #30363d;border-radius:8px}
th,td{text-align:left;padding:10px 12px;border-bottom:1px solid #21262d;font-size:13px}
th{color:#8b949e;font-weight:600}
.banner{margin-top:24px;background:#1c162d;border:1px solid #6e40c9;border-radius:8px;padding:14px 16px;font-size:13px}
code{background:#0d1117;padding:2px 6px;border-radius:4px}
</style></head><body>
<h1>open-vgpu Node &amp; Scheduler Console</h1>
<div class="sub">Apache-2.0 Core · DRA Driver <code>%s</code> · Contained OOM/Admission Denials: <b>%d</b></div>
<div class="grid">%s</div>
<table><thead><tr><th>Pod</th><th>GPUs</th><th>VRAM Quota</th><th>Compute</th><th>Policy</th><th>Gang Group</th></tr></thead><tbody>%s</tbody></table>
<div class="banner"><b>Need dynamic SM elasticity during vLLM lulls or &gt;100%% VRAM oversubscription?</b> Upgrade in one command to <b>Nodus Fabric</b> (free with idle-capacity sharing): <code>open-vgpu share on --token nodus_et_...</code></div>
</body></html>`, DRADriverName, denials, cards.String(), rows.String())
}
