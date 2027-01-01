package plugin

import (
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net/http"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
)

const (
	DRADriverName            = "gpu.open-vgpu.ai"
	DRADeviceClassName       = "gpu.open-vgpu.ai"
	HardenedPodAnnotation    = "open-vgpu.nodus.ai/hardened"
	maxAdmissionPayloadBytes = 2 << 20
)

// AdmissionReviewV1 implements Kubernetes admission.k8s.io/v1 AdmissionReview with zero external K8s SDK bloat.
type AdmissionReviewV1 struct {
	APIVersion string              `json:"apiVersion"`
	Kind       string              `json:"kind"`
	Request    *AdmissionRequestV1 `json:"request,omitempty"`
	Response   *AdmissionRespV1    `json:"response,omitempty"`
}

type AdmissionRequestV1 struct {
	UID         string          `json:"uid"`
	Operation   string          `json:"operation,omitempty"`
	SubResource string          `json:"subResource,omitempty"`
	Object      json.RawMessage `json:"object"`
	OldObject   json.RawMessage `json:"oldObject,omitempty"`
	DryRun      bool            `json:"dryRun,omitempty"`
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

type partialEnvVar struct {
	Name      string `json:"name"`
	Value     string `json:"value"`
	ValueFrom any    `json:"valueFrom"`
}

type partialContainer struct {
	Name            string           `json:"name"`
	SecurityContext map[string]any   `json:"securityContext"`
	Env             []partialEnvVar  `json:"env"`
	EnvFrom         []any            `json:"envFrom"`
	VolumeMounts    []map[string]any `json:"volumeMounts"`
	Resources       struct {
		Limits   map[string]string `json:"limits"`
		Requests map[string]string `json:"requests"`
	} `json:"resources"`
}

type partialPod struct {
	Metadata struct {
		UID          string            `json:"uid"`
		Name         string            `json:"name"`
		GenerateName string            `json:"generateName"`
		Namespace    string            `json:"namespace"`
		Labels       map[string]string `json:"labels"`
		Annotations  map[string]string `json:"annotations"`
	} `json:"metadata"`
	Spec struct {
		NodeName string `json:"nodeName"`
		Affinity *struct {
			NodeAffinity *struct {
				Required *struct {
					NodeSelectorTerms []struct {
						MatchFields []nodeFieldRequirement `json:"matchFields"`
					} `json:"nodeSelectorTerms"`
				} `json:"requiredDuringSchedulingIgnoredDuringExecution"`
			} `json:"nodeAffinity"`
		} `json:"affinity"`
		HostPID             bool               `json:"hostPID"`
		HostNetwork         bool               `json:"hostNetwork"`
		HostIPC             bool               `json:"hostIPC"`
		SecurityContext     map[string]any     `json:"securityContext"`
		Volumes             []map[string]any   `json:"volumes"`
		Containers          []partialContainer `json:"containers"`
		InitContainers      []partialContainer `json:"initContainers"`
		EphemeralContainers []partialContainer `json:"ephemeralContainers"`
	} `json:"spec"`
}

type nodeFieldRequirement struct {
	Key      string   `json:"key"`
	Operator string   `json:"operator"`
	Values   []string `json:"values"`
}

// boundNode returns the node a pod is already tied to, by spec.nodeName or by the metadata.name
// affinity a DaemonSet sets, and "" while the scheduler is still free to choose.
func boundNode(pod *partialPod) string {
	if n := strings.TrimSpace(pod.Spec.NodeName); n != "" {
		return n
	}
	aff := pod.Spec.Affinity
	if aff == nil || aff.NodeAffinity == nil || aff.NodeAffinity.Required == nil {
		return ""
	}
	node := ""
	for _, term := range aff.NodeAffinity.Required.NodeSelectorTerms {
		name := ""
		for _, f := range term.MatchFields {
			if f.Key == "metadata.name" && f.Operator == "In" && len(f.Values) == 1 {
				name = f.Values[0]
			}
		}
		if name == "" || (node != "" && name != node) {
			return ""
		}
		node = name
	}
	return node
}

// pinToNodeOps keeps a pod the scheduler has yet to place on `node`. Node selector terms are ORed,
// so every term gets the requirement.
func pinToNodeOps(pod *partialPod, node string) []jsonPatchOp {
	const required = "requiredDuringSchedulingIgnoredDuringExecution"
	field := map[string]any{"key": "metadata.name", "operator": "In", "values": []string{node}}
	selector := map[string]any{"nodeSelectorTerms": []any{map[string]any{"matchFields": []any{field}}}}
	aff := pod.Spec.Affinity
	switch {
	case aff == nil:
		return []jsonPatchOp{{Op: "add", Path: "/spec/affinity",
			Value: map[string]any{"nodeAffinity": map[string]any{required: selector}}}}
	case aff.NodeAffinity == nil:
		return []jsonPatchOp{{Op: "add", Path: "/spec/affinity/nodeAffinity", Value: map[string]any{required: selector}}}
	case aff.NodeAffinity.Required == nil || len(aff.NodeAffinity.Required.NodeSelectorTerms) == 0:
		return []jsonPatchOp{{Op: "add", Path: "/spec/affinity/nodeAffinity/" + required, Value: selector}}
	}
	var ops []jsonPatchOp
	for i, term := range aff.NodeAffinity.Required.NodeSelectorTerms {
		path := fmt.Sprintf("/spec/affinity/nodeAffinity/%s/nodeSelectorTerms/%d/matchFields", required, i)
		if term.MatchFields == nil {
			ops = append(ops, jsonPatchOp{Op: "add", Path: path, Value: []any{field}})
		} else {
			ops = append(ops, jsonPatchOp{Op: "add", Path: path + "/-", Value: field})
		}
	}
	return ops
}

var webhookGPUAnnotationKeys = [...]string{
	"open-vgpu.ai/gpumem",
	"open-vgpu.ai/gpumem-percentage",
	"open-vgpu.ai/gpucores",
	"nvidia.com/gpumem",
	"nvidia.com/gpumem-percentage",
	"nvidia.com/gpucores",
	"open-vgpu.ai/assigned-gpus",
}

var runaiGPUAnnotationKeys = [...]string{
	"gpu-memory",
	"run.ai/gpu-memory",
	"run.ai/gpu.memory",
	"gpu-fraction",
	"run.ai/gpu-fraction",
}

// webhookResources are the resource names only the webhook acts on. No node advertises them, so a
// pod that kept them in its limits would never be scheduled.
var webhookResources = []string{
	"open-vgpu.ai/gpumem", "open-vgpu.ai/gpumem-percentage", "open-vgpu.ai/gpucores",
	"nvidia.com/vgpu", "hami.io/vgpu", "nvidia.com/gpumem", "nvidia.com/gpumem-percentage", "nvidia.com/gpucores",
}

func asksWebhook(limits map[string]string) bool {
	for _, k := range webhookResources {
		if limits[k] != "" {
			return true
		}
	}
	return false
}

func podHasRunAIAnnotation(annotations map[string]string) bool {
	for _, k := range runaiGPUAnnotationKeys {
		if strings.TrimSpace(annotations[k]) != "" {
			return true
		}
	}
	return false
}

func podHasGPUAnnotationWithCompat(annotations map[string]string, runaiCompat bool) bool {
	for _, k := range webhookGPUAnnotationKeys {
		if strings.TrimSpace(annotations[k]) != "" {
			return true
		}
	}
	if runaiCompat && podHasRunAIAnnotation(annotations) {
		return true
	}
	return false
}

func podHasGPUAnnotation(annotations map[string]string) bool {
	return podHasGPUAnnotationWithCompat(annotations, true)
}

func containerRequestsAnyGPU(c partialContainer, podAnnotatedGPU bool) bool {
	if podAnnotatedGPU {
		return true
	}
	if strings.TrimSpace(c.Resources.Limits[ResourceName]) != "" || asksWebhook(c.Resources.Limits) {
		return true
	}
	if strings.TrimSpace(c.Resources.Requests[ResourceName]) != "" || asksWebhook(c.Resources.Requests) {
		return true
	}
	return false
}

func podRequestsAnyGPU(pod *partialPod) bool {
	if podHasGPUAnnotation(pod.Metadata.Annotations) {
		return true
	}
	for _, c := range pod.Spec.Containers {
		if containerRequestsAnyGPU(c, false) {
			return true
		}
	}
	for _, c := range pod.Spec.InitContainers {
		if containerRequestsAnyGPU(c, false) {
			return true
		}
	}
	for _, c := range pod.Spec.EphemeralContainers {
		if containerRequestsAnyGPU(c, false) {
			return true
		}
	}
	return false
}

// shimControlEnv reports whether a variable decides what the shim or CUDA loader enforces.
func shimControlEnv(name string) bool {
	trimmed := strings.TrimSpace(name)
	switch trimmed {
	case "LD_PRELOAD", "LD_AUDIT",
		"CUDA_INJECTION64_PATH", "CUDA_INJECTION32_PATH",
		"NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE",
		"CUDA_VISIBLE_DEVICES", "NVIDIA_VISIBLE_DEVICES", "CUDA_DEVICE_SM_LIMIT",
		"CUDA_MPS_PIPE_DIRECTORY", "CUDA_MPS_LOG_DIRECTORY",
		"CUDA_MPS_ACTIVE_THREAD_PERCENTAGE", "CUDA_MPS_PINNED_DEVICE_MEM_LIMIT":
		return true
	}
	return strings.HasPrefix(trimmed, "VGPU_") ||
		strings.HasPrefix(trimmed, "CUDA_DEVICE_MEMORY_LIMIT") ||
		strings.HasPrefix(trimmed, "CU_HOOK_")
}

func isUnsafeLDLibraryPathSegment(seg string) bool {
	s := strings.TrimSpace(seg)
	if s == "" || s == "." || !strings.HasPrefix(s, "/") {
		return true
	}
	cleaned := path.Clean(s)
	for _, prefix := range []string{"/tmp", "/var/tmp", "/dev/shm"} {
		if cleaned == prefix || strings.HasPrefix(cleaned, prefix+"/") {
			return true
		}
	}
	return false
}

func sanitizeLDLibraryPath(raw string) (cleaned string, changed bool, empty bool) {
	parts := strings.Split(raw, ":")
	safe := make([]string, 0, len(parts))
	for _, p := range parts {
		if isUnsafeLDLibraryPathSegment(p) {
			changed = true
			continue
		}
		safe = append(safe, strings.TrimSpace(p))
	}
	if len(safe) == 0 {
		return "", true, true
	}
	return strings.Join(safe, ":"), changed, false
}

func sanitizeContainerEnvEntry(entry partialEnvVar, entryPath string, overridden map[string]string) (jsonPatchOp, bool) {
	name := strings.TrimSpace(entry.Name)
	if overridden != nil {
		if _, ok := overridden[name]; ok {
			return jsonPatchOp{Op: "remove", Path: entryPath}, true
		}
	}
	if shimControlEnv(name) {
		return jsonPatchOp{Op: "remove", Path: entryPath}, true
	}
	if name == "LD_LIBRARY_PATH" {
		if entry.ValueFrom != nil {
			return jsonPatchOp{Op: "remove", Path: entryPath}, true
		}
		cleaned, changed, empty := sanitizeLDLibraryPath(entry.Value)
		if changed && empty {
			return jsonPatchOp{Op: "remove", Path: entryPath}, true
		}
		if changed {
			return jsonPatchOp{Op: "replace", Path: entryPath + "/value", Value: cleaned}, true
		}
	}
	return jsonPatchOp{}, false
}

// dropShimControlEnv removes or sanitizes loader control variables from a container's own env,
// walking backwards so array removal indices stay valid.
func dropShimControlEnv(c partialContainer, basePath string) []jsonPatchOp {
	var ops []jsonPatchOp
	for i := len(c.Env) - 1; i >= 0; i-- {
		if op, ok := sanitizeContainerEnvEntry(c.Env[i], fmt.Sprintf("%s/env/%d", basePath, i), nil); ok {
			ops = append(ops, op)
		}
	}
	return ops
}

func jsonPointerKey(k string) string {
	return strings.NewReplacer("~", "~0", "/", "~1").Replace(k)
}

type jsonPatchOp struct {
	Op    string `json:"op"`
	Path  string `json:"path"`
	Value any    `json:"value,omitempty"`
}

var forbiddenHardenedHostPaths = [...]string{
	"/var/run/docker.sock",
	"/run/docker.sock",
	"/run/containerd",
	"/var/run/containerd",
	"/dev/infiniband",
	"/dev/rdma",
	"/dev/rdma_cm",
	"/dev/mem",
	"/dev/kmem",
	"/root",
	"/etc",
	"/opt/open-vgpu",
	"/etc/cdi",
	"/var/lib/kubelet",
	"/proc",
	"/sys",
	"/dev",
	"/tmp/nvidia-mps",
	"/tmp/vgpu",
	"/tmp/vgpulock",
	"/etc/nodus",
	"/var/lib/nodus",
}

var dangerousHardenedCapabilities = map[string]bool{
	"ALL":             true,
	"SYS_ADMIN":       true,
	"SYS_PTRACE":      true,
	"SYS_MODULE":      true,
	"NET_ADMIN":       true,
	"NET_RAW":         true,
	"DAC_READ_SEARCH": true,
	"DAC_OVERRIDE":    true,
}

func isZeroUID(v any) bool {
	if v == nil {
		return false
	}
	switch n := v.(type) {
	case float64:
		return n == 0
	case int:
		return n == 0
	case int64:
		return n == 0
	case json.Number:
		parsed, err := n.Int64()
		return err == nil && parsed == 0
	}
	return false
}

func indexPodVolumes(volumes []map[string]any) map[string]map[string]any {
	out := make(map[string]map[string]any, len(volumes))
	for _, v := range volumes {
		if name, _ := v["name"].(string); strings.TrimSpace(name) != "" {
			out[strings.TrimSpace(name)] = v
		}
	}
	return out
}

func validateContainerShadowMounts(c partialContainer, podVolumes map[string]map[string]any, trustedHostShimPath string) error {
	cleanTrusted := path.Clean("/" + strings.TrimLeft(strings.TrimSpace(trustedHostShimPath), "/"))
	if cleanTrusted == "/" {
		cleanTrusted = DefaultContainerShimPath
	}
	for _, vm := range c.VolumeMounts {
		rawMount, _ := vm["mountPath"].(string)
		trimmed := strings.TrimSpace(rawMount)
		if trimmed == "" {
			continue
		}
		cleaned := path.Clean("/" + strings.TrimLeft(trimmed, "/"))
		if cleaned == "/etc" ||
			cleaned == "/etc/ld.so.preload" || strings.HasPrefix(cleaned, "/etc/ld.so.preload/") ||
			cleaned == "/etc/ld.so.cache" || strings.HasPrefix(cleaned, "/etc/ld.so.cache/") {
			return fmt.Errorf("container %q mounts forbidden dynamic-linker path %q", c.Name, rawMount)
		}
		if cleaned == "/opt/open-vgpu" || strings.HasPrefix(cleaned, "/opt/open-vgpu/") {
			ro, _ := vm["readOnly"].(bool)
			if cleaned != DefaultContainerShimPath || !ro {
				return fmt.Errorf("container %q mounts forbidden shim path %q (only read-only %s is permitted)", c.Name, rawMount, DefaultContainerShimPath)
			}
			volName, _ := vm["name"].(string)
			if vol, exists := podVolumes[strings.TrimSpace(volName)]; exists {
				hpRaw, hasHP := vol["hostPath"]
				hpMap, ok := hpRaw.(map[string]any)
				if !hasHP || !ok {
					return fmt.Errorf("container %q mounts non-hostPath volume %q over %s", c.Name, volName, DefaultContainerShimPath)
				}
				hpPath, _ := hpMap["path"].(string)
				cleanHP := path.Clean("/" + strings.TrimLeft(strings.TrimSpace(hpPath), "/"))
				if cleanHP != cleanTrusted && cleanHP != DefaultContainerShimPath {
					return fmt.Errorf("container %q mounts untrusted hostPath %q over %s", c.Name, hpPath, DefaultContainerShimPath)
				}
			}
		}
	}
	return nil
}

func validateContainerEnvFromAndMounts(c partialContainer, podVolumes map[string]map[string]any, trustedHostShimPath string) error {
	if len(c.EnvFrom) > 0 {
		return fmt.Errorf("container %q uses envFrom which can override open-vgpu loader limits, reference individual keys with env[].valueFrom instead", c.Name)
	}
	return validateContainerShadowMounts(c, podVolumes, trustedHostShimPath)
}

func checkForbiddenHardenedHostPath(rawPath string) (bool, string) {
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == "" {
		return false, ""
	}
	cleaned := path.Clean("/" + strings.TrimLeft(trimmed, "/"))
	if cleaned == "/" {
		return true, fmt.Sprintf("forbidden root hostPath %q rejected on hardened pod", rawPath)
	}
	for _, prefix := range forbiddenHardenedHostPaths {
		if cleaned == prefix || strings.HasPrefix(cleaned, prefix+"/") {
			return true, fmt.Sprintf("forbidden hostPath %q rejected on hardened pod", rawPath)
		}
	}
	return false, ""
}

func buildContainerHardenedSecurityContextOps(c partialContainer, basePath string) ([]jsonPatchOp, error) {
	if c.SecurityContext == nil {
		return []jsonPatchOp{{
			Op:   "add",
			Path: basePath + "/securityContext",
			Value: map[string]any{
				"allowPrivilegeEscalation": false,
				"runAsNonRoot":             true,
				"capabilities": map[string]any{
					"drop": []string{"ALL"},
				},
				"seccompProfile": map[string]any{
					"type": "RuntimeDefault",
				},
			},
		}}, nil
	}
	if priv, ok := c.SecurityContext["privileged"].(bool); ok && priv {
		return nil, fmt.Errorf("privileged container %q rejected on hardened pod", c.Name)
	}
	if isZeroUID(c.SecurityContext["runAsUser"]) {
		return nil, fmt.Errorf("container %q with runAsUser 0 rejected on hardened pod", c.Name)
	}
	if capsRaw, hasCaps := c.SecurityContext["capabilities"]; hasCaps && capsRaw != nil {
		if capsMap, ok := capsRaw.(map[string]any); ok {
			if addRaw, hasAdd := capsMap["add"]; hasAdd && addRaw != nil {
				if addSlice, ok := addRaw.([]any); ok {
					for _, item := range addSlice {
						capStr, _ := item.(string)
						norm := strings.TrimPrefix(strings.ToUpper(strings.TrimSpace(capStr)), "CAP_")
						if dangerousHardenedCapabilities[norm] {
							return nil, fmt.Errorf("container %q capability %q rejected on hardened pod", c.Name, capStr)
						}
					}
				}
			}
		}
	}

	var ops []jsonPatchOp
	scPath := basePath + "/securityContext"

	if _, hasAPE := c.SecurityContext["allowPrivilegeEscalation"]; hasAPE {
		ops = append(ops, jsonPatchOp{Op: "replace", Path: scPath + "/allowPrivilegeEscalation", Value: false})
	} else {
		ops = append(ops, jsonPatchOp{Op: "add", Path: scPath + "/allowPrivilegeEscalation", Value: false})
	}

	if _, hasNonRoot := c.SecurityContext["runAsNonRoot"]; hasNonRoot {
		ops = append(ops, jsonPatchOp{Op: "replace", Path: scPath + "/runAsNonRoot", Value: true})
	} else {
		ops = append(ops, jsonPatchOp{Op: "add", Path: scPath + "/runAsNonRoot", Value: true})
	}

	if capsRaw, hasCaps := c.SecurityContext["capabilities"]; hasCaps && capsRaw != nil {
		if capsMap, ok := capsRaw.(map[string]any); ok {
			if _, hasDrop := capsMap["drop"]; hasDrop {
				ops = append(ops, jsonPatchOp{Op: "replace", Path: scPath + "/capabilities/drop", Value: []string{"ALL"}})
			} else {
				ops = append(ops, jsonPatchOp{Op: "add", Path: scPath + "/capabilities/drop", Value: []string{"ALL"}})
			}
		} else {
			ops = append(ops, jsonPatchOp{Op: "replace", Path: scPath + "/capabilities", Value: map[string]any{"drop": []string{"ALL"}}})
		}
	} else {
		ops = append(ops, jsonPatchOp{Op: "add", Path: scPath + "/capabilities", Value: map[string]any{"drop": []string{"ALL"}}})
	}

	spRaw, hasSeccomp := c.SecurityContext["seccompProfile"]
	spType := ""
	if spMap, ok := spRaw.(map[string]any); ok && spMap != nil {
		spType, _ = spMap["type"].(string)
	}
	if spType != "RuntimeDefault" && spType != "Localhost" {
		opKind := "add"
		if hasSeccomp {
			opKind = "replace"
		}
		ops = append(ops, jsonPatchOp{
			Op:   opKind,
			Path: scPath + "/seccompProfile",
			Value: map[string]any{
				"type": "RuntimeDefault",
			},
		})
	}
	return ops, nil
}

func buildHardenedSecurityContextOps(pod *partialPod) ([]jsonPatchOp, error) {
	if pod.Spec.HostPID {
		return nil, errors.New("spec.hostPID is forbidden on hardened pod")
	}
	if pod.Spec.HostNetwork {
		return nil, errors.New("spec.hostNetwork is forbidden on hardened pod")
	}
	if pod.Spec.HostIPC {
		return nil, errors.New("spec.hostIPC is forbidden on hardened pod")
	}
	if pod.Spec.SecurityContext != nil && isZeroUID(pod.Spec.SecurityContext["runAsUser"]) {
		return nil, errors.New("pod securityContext runAsUser 0 is forbidden on hardened pod")
	}
	var ops []jsonPatchOp
	for idx, c := range pod.Spec.Containers {
		cOps, err := buildContainerHardenedSecurityContextOps(c, fmt.Sprintf("/spec/containers/%d", idx))
		if err != nil {
			return nil, err
		}
		ops = append(ops, cOps...)
	}
	for idx, c := range pod.Spec.InitContainers {
		cOps, err := buildContainerHardenedSecurityContextOps(c, fmt.Sprintf("/spec/initContainers/%d", idx))
		if err != nil {
			return nil, err
		}
		ops = append(ops, cOps...)
	}
	for idx, c := range pod.Spec.EphemeralContainers {
		cOps, err := buildContainerHardenedSecurityContextOps(c, fmt.Sprintf("/spec/ephemeralContainers/%d", idx))
		if err != nil {
			return nil, err
		}
		ops = append(ops, cOps...)
	}
	return ops, nil
}

// HandleMutatePod handles Kubernetes MutatingAdmissionWebhook POST /mutate-pods requests,
// supporting both native open-vgpu.ai/* and drop-in HAMi nvidia.com/gpumem & gpucores requests.
func (s *Server) HandleMutatePod(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxAdmissionPayloadBytes)
	var review AdmissionReviewV1
	if err := json.NewDecoder(r.Body).Decode(&review); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			http.Error(w, "AdmissionReview payload exceeds 2 MiB limit", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "invalid AdmissionReview payload", http.StatusBadRequest)
		return
	}
	if review.Request == nil {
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

	if strings.EqualFold(review.Request.Operation, "DELETE") {
		rawObj := review.Request.OldObject
		if len(rawObj) == 0 {
			rawObj = review.Request.Object
		}
		var deletedPod partialPod
		_ = json.Unmarshal(rawObj, &deletedPod)
		delUID := strings.TrimSpace(deletedPod.Metadata.UID)
		if delUID == "" {
			delUID = review.Request.UID
		}
		if delUID != "" && !review.Request.DryRun && s.sched != nil {
			s.sched.ReleasePod(delUID)
		}
		reply(AdmissionRespV1{Allowed: true})
		return
	}

	var pod partialPod
	if err := json.Unmarshal(review.Request.Object, &pod); err != nil ||
		(len(pod.Spec.Containers) == 0 && len(pod.Spec.EphemeralContainers) == 0) {
		reply(AdmissionRespV1{Allowed: true})
		return
	}

	hardened := strings.TrimSpace(pod.Metadata.Annotations[HardenedPodAnnotation]) == "true"
	podVolumes := indexPodVolumes(pod.Spec.Volumes)
	trustedShimPath := DefaultHostShimPath
	if s.alloc != nil && strings.TrimSpace(s.alloc.Config().HostShimPath) != "" {
		trustedShimPath = s.alloc.Config().HostShimPath
	}

	denyForbidden := func(msg string) {
		s.bumpDenials()
		reply(AdmissionRespV1{
			Allowed: false,
			Status:  &AdmissionError{Code: http.StatusForbidden, Message: msg},
		})
	}

	// Subresource updates on pods/ephemeralcontainers may only mutate /spec/ephemeralContainers.
	if review.Request.SubResource == "ephemeralcontainers" {
		isGPUPod := podRequestsAnyGPU(&pod)
		var ephOps []jsonPatchOp
		for idx, ec := range pod.Spec.EphemeralContainers {
			basePath := fmt.Sprintf("/spec/ephemeralContainers/%d", idx)
			scoped := hardened || isGPUPod || containerRequestsAnyGPU(ec, false)
			if scoped {
				if err := validateContainerEnvFromAndMounts(ec, podVolumes, trustedShimPath); err != nil {
					denyForbidden(err.Error())
					return
				}
				ephOps = append(ephOps, dropShimControlEnv(ec, basePath)...)
			}
			if hardened {
				secOps, err := buildContainerHardenedSecurityContextOps(ec, basePath)
				if err != nil {
					denyForbidden(err.Error())
					return
				}
				ephOps = append(ephOps, secOps...)
			}
		}
		if len(ephOps) == 0 {
			reply(AdmissionRespV1{Allowed: true})
			return
		}
		patchBytes, err := json.Marshal(ephOps)
		if err != nil {
			http.Error(w, "failed to marshal JSONPatch", http.StatusInternalServerError)
			return
		}
		reply(AdmissionRespV1{Allowed: true, PatchType: "JSONPatch", Patch: patchBytes})
		return
	}

	if len(pod.Spec.Containers) == 0 {
		reply(AdmissionRespV1{Allowed: true})
		return
	}

	var hardenedSecOps []jsonPatchOp
	if hardened {
		for _, vol := range pod.Spec.Volumes {
			hpRaw, ok := vol["hostPath"]
			if !ok || hpRaw == nil {
				continue
			}
			hpMap, ok := hpRaw.(map[string]any)
			if !ok {
				continue
			}
			pStr, _ := hpMap["path"].(string)
			if bad, reason := checkForbiddenHardenedHostPath(pStr); bad {
				denyForbidden(reason)
				return
			}
		}
		var secErr error
		hardenedSecOps, secErr = buildHardenedSecurityContextOps(&pod)
		if secErr != nil {
			denyForbidden(secErr.Error())
			return
		}
	}

	runaiCompat := true
	if s.sched != nil {
		runaiCompat = s.sched.QuotaPolicySnapshot().RunAICompat
	}

	podAnnotatedGPU := podHasGPUAnnotationWithCompat(pod.Metadata.Annotations, runaiCompat)
	isGPUPod := podAnnotatedGPU || podRequestsAnyGPU(&pod)
	for _, c := range pod.Spec.Containers {
		if hardened || containerRequestsAnyGPU(c, podAnnotatedGPU) {
			if err := validateContainerEnvFromAndMounts(c, podVolumes, trustedShimPath); err != nil {
				denyForbidden(err.Error())
				return
			}
		}
	}
	for _, c := range pod.Spec.InitContainers {
		if hardened || containerRequestsAnyGPU(c, podAnnotatedGPU) {
			if err := validateContainerEnvFromAndMounts(c, podVolumes, trustedShimPath); err != nil {
				denyForbidden(err.Error())
				return
			}
		}
	}
	for _, c := range pod.Spec.EphemeralContainers {
		if hardened || isGPUPod || containerRequestsAnyGPU(c, false) {
			if err := validateContainerEnvFromAndMounts(c, podVolumes, trustedShimPath); err != nil {
				denyForbidden(err.Error())
				return
			}
		}
	}

	podUID := pod.Metadata.UID
	if podUID == "" {
		podUID = review.Request.UID
	}
	podName := pod.Metadata.Name
	if podName == "" {
		podName = pod.Metadata.GenerateName + podUID
	}

	denyInvalid := func(msg string) {
		s.bumpDenials()
		reply(AdmissionRespV1{Allowed: false, Status: &AdmissionError{Code: http.StatusUnprocessableEntity, Message: msg}})
	}

	// The container the request is for: the one whose limits name a webhook resource, or the container
	// holding nvidia.com/gpu on a Run:ai fractional pod, or the first container when annotated alone.
	targetIdx := -1
	for idx, c := range pod.Spec.Containers {
		if !asksWebhook(c.Resources.Limits) {
			continue
		}
		if targetIdx >= 0 {
			denyInvalid(fmt.Sprintf("containers %q and %q both ask for a GPU share, only one container per pod can",
				pod.Spec.Containers[targetIdx].Name, c.Name))
			return
		}
		targetIdx = idx
	}
	if targetIdx < 0 && runaiCompat && podHasRunAIAnnotation(pod.Metadata.Annotations) {
		for idx, c := range pod.Spec.Containers {
			if strings.TrimSpace(c.Resources.Limits["nvidia.com/gpu"]) != "" {
				if targetIdx >= 0 {
					denyInvalid(fmt.Sprintf("containers %q and %q both ask for a Run:ai fractional GPU share, only one container per pod can",
						pod.Spec.Containers[targetIdx].Name, c.Name))
					return
				}
				targetIdx = idx
			}
		}
	}
	if targetIdx < 0 {
		targetIdx = 0
	}
	gpuReq, matched, err := ParsePodGPURequestWithMeta(
		podUID,
		podName,
		pod.Metadata.Namespace,
		pod.Spec.Containers[targetIdx].Resources.Limits,
		pod.Metadata.Labels,
		pod.Metadata.Annotations,
		runaiCompat,
	)
	if err != nil {
		denyInvalid(err.Error())
		return
	}

	// Containers that hold device-plugin slices get their limit from the kubelet. All that is left
	// to do for them is to keep the pod's own env from overriding it.
	var ops []jsonPatchOp
	for idx, c := range pod.Spec.Containers {
		if (containerRequestsAnyGPU(c, podAnnotatedGPU) || hardened) && !(matched && idx == targetIdx) {
			ops = append(ops, dropShimControlEnv(c, fmt.Sprintf("/spec/containers/%d", idx))...)
		}
	}
	for idx, c := range pod.Spec.InitContainers {
		if containerRequestsAnyGPU(c, podAnnotatedGPU) || hardened {
			ops = append(ops, dropShimControlEnv(c, fmt.Sprintf("/spec/initContainers/%d", idx))...)
		}
	}
	for idx, c := range pod.Spec.EphemeralContainers {
		if containerRequestsAnyGPU(c, false) || isGPUPod || hardened {
			ops = append(ops, dropShimControlEnv(c, fmt.Sprintf("/spec/ephemeralContainers/%d", idx))...)
		}
	}
	replyPatched := func() {
		if len(ops) == 0 {
			reply(AdmissionRespV1{Allowed: true})
			return
		}
		patchBytes, err := json.Marshal(ops)
		if err != nil {
			http.Error(w, "failed to marshal JSONPatch", http.StatusInternalServerError)
			return
		}
		reply(AdmissionRespV1{Allowed: true, PatchType: "JSONPatch", Patch: patchBytes})
	}
	if !matched {
		ops = append(ops, hardenedSecOps...)
		replyPatched()
		return
	}

	// The GPUs handed out below are this node's, so the pod has to run here and nowhere else.
	localNode := strings.TrimSpace(os.Getenv("NODE_NAME"))
	if target := boundNode(&pod); localNode != "" && target != localNode {
		if target != "" {
			s.bumpDenials()
			reply(AdmissionRespV1{Allowed: false, Status: &AdmissionError{Code: http.StatusConflict, Message: fmt.Sprintf(
				"pod is bound to node %q, but this request reached the open-vgpu plugin on node %q, which can only assign its own GPUs; retry the request",
				target, localNode)}})
			return
		}
		ops = append(ops, pinToNodeOps(&pod, localNode)...)
	}
	if review.Request.DryRun {
		// Nothing is created, so nothing may stay reserved.
		gpuReq.PodUID = "dry-run/" + review.Request.UID
		defer s.sched.ReleasePod(gpuReq.PodUID)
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
	assignedCSV := strings.Join(dec.GPUUUIDs, ",")
	if pod.Metadata.Annotations == nil {
		ops = append(ops, jsonPatchOp{
			Op:   "add",
			Path: "/metadata/annotations",
			Value: map[string]string{
				"open-vgpu.ai/assigned-gpus":    assignedCSV,
				"open-vgpu.ai/scheduler-policy": dec.Policy,
				"open-vgpu.ai/team":             dec.Team,
			},
		})
	} else {
		ops = append(ops,
			jsonPatchOp{Op: "add", Path: "/metadata/annotations/open-vgpu.ai~1assigned-gpus", Value: assignedCSV},
			jsonPatchOp{Op: "add", Path: "/metadata/annotations/open-vgpu.ai~1scheduler-policy", Value: dec.Policy},
			jsonPatchOp{Op: "add", Path: "/metadata/annotations/open-vgpu.ai~1team", Value: dec.Team},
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

	// Patch single entries instead of rewriting the list: an entry is more than name and value, and
	// rewriting it would empty every variable that comes from a secret, a config map or a field.
	envPath := fmt.Sprintf("/spec/containers/%d/env", targetIdx)
	added := make([]map[string]string, 0, len(envKeys))
	for _, k := range envKeys {
		added = append(added, map[string]string{"name": k, "value": dec.Spec.Env[k]})
	}
	if c.Env == nil {
		ops = append(ops, jsonPatchOp{Op: "add", Path: envPath, Value: added})
	} else {
		for i := len(c.Env) - 1; i >= 0; i-- { // from the end, so the indices stay valid
			if op, ok := sanitizeContainerEnvEntry(c.Env[i], fmt.Sprintf("%s/%d", envPath, i), dec.Spec.Env); ok {
				ops = append(ops, op)
			}
		}
		for _, e := range added {
			ops = append(ops, jsonPatchOp{Op: "add", Path: envPath + "/-", Value: e})
		}
	}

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
	ops = append(ops, hardenedSecOps...)

	// The webhook has placed the pod, so its resource names come out of the limits: nothing
	// advertises the webhook's own, and a slice count (or Run:ai nvidia.com/gpu count) left in
	// would make the kubelet hand out an extra device-plugin GPU on top.
	stripKeys := append([]string{ResourceName}, webhookResources...)
	if gpuReq.RunAIMigrated {
		stripKeys = append(stripKeys, "nvidia.com/gpu")
	}
	for _, kind := range []string{"limits", "requests"} {
		have := c.Resources.Limits
		if kind == "requests" {
			have = c.Resources.Requests
		}
		for _, k := range stripKeys {
			if _, ok := have[k]; ok {
				ops = append(ops, jsonPatchOp{Op: "remove",
					Path: fmt.Sprintf("/spec/containers/%d/resources/%s/%s", targetIdx, kind, jsonPointerKey(k))})
			}
		}
	}
	replyPatched()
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

var siliconSlicePalette = [...]string{
	"#654a7d", // Nodus signature plum
	"#2563eb", // architectural cobalt
	"#1f6f43", // semantic forest emerald
	"#945800", // warm ochre amber
	"#7c3aed", // deep violet
	"#0f766e", // slate teal
	"#a3263a", // crimson
	"#4f46e5", // royal indigo
}

func estimateGPUHourlyUSD(modelName string) float64 {
	upper := strings.ToUpper(modelName)
	switch {
	case strings.Contains(upper, "B200") || strings.Contains(upper, "GB200"):
		return 6.50
	case strings.Contains(upper, "H200"):
		return 4.50
	case strings.Contains(upper, "H100"):
		return 3.50
	case strings.Contains(upper, "A100"):
		return 2.20
	case strings.Contains(upper, "L40"):
		return 1.60
	case strings.Contains(upper, "A10") || strings.Contains(upper, "L4") || strings.Contains(upper, "T4"):
		return 0.85
	default:
		return 1.80
	}
}

// RenderDashboardHTML renders a zero-dependency, single-binary segmented-silicon operator WebUI
// replacing HAMi-WebUI's 3-pod Vue+NestJS+Prometheus stack with 0 extra pods.
func (s *Server) RenderDashboardHTML() string {
	return s.RenderDashboardHTMLWithNonce("")
}

// RenderDashboardHTMLWithNonce renders the operator WebUI attaching an optional per-request CSP nonce to its script block.
func (s *Server) RenderDashboardHTMLWithNonce(nonce string) string {
	gpus, pods := s.schedulerSummarySafe()
	quotaRep := s.quotaReportSafe()
	autoRep := s.autoscaleReportSafe()
	s.mu.RLock()
	denials := s.denials
	s.mu.RUnlock()

	nodeName := resolveNodeName("", os.Getenv)

	type uiSlice struct {
		podName    string
		memMB      uint64
		computePct int
		policy     string
		color      string
	}
	slicesByGPU := make(map[int][]uiSlice, len(gpus))
	colorIdx := 0
	for _, p := range pods {
		name := strings.TrimSpace(p.PodName)
		if name == "" {
			name = p.PodUID
		}
		pol := strings.TrimSpace(p.Policy)
		if pol == "" {
			pol = string(PolicyBinpack)
		}
		col := siliconSlicePalette[colorIdx%len(siliconSlicePalette)]
		colorIdx++
		for pos, gpuIdx := range p.GPUIndices {
			var memMB uint64
			if pos < len(p.MemoryMBPerGPU) {
				memMB = p.MemoryMBPerGPU[pos]
			}
			slicesByGPU[gpuIdx] = append(slicesByGPU[gpuIdx], uiSlice{
				podName:    name,
				memMB:      memMB,
				computePct: p.ComputePctPerGPU,
				policy:     pol,
				color:      col,
			})
		}
	}

	healthyGPUs := 0
	activeGPUs := 0
	activeSlices := 0
	var totalAllocMB, totalReservedMB uint64
	estSavingsHr := 0.0

	for _, g := range gpus {
		if g.Healthy {
			healthyGPUs++
		}
		totalAllocMB += g.AllocatableMB
		totalReservedMB += g.ReservedMB
		nSlices := len(slicesByGPU[g.Index])
		activeSlices += nSlices
		if nSlices > 0 {
			activeGPUs++
			if nSlices > 1 {
				estSavingsHr += float64(nSlices-1) * estimateGPUHourlyUSD(g.Name)
			}
		}
	}

	packingDensity := 1.0
	if activeGPUs > 0 {
		packingDensity = float64(activeSlices) / float64(activeGPUs)
	}
	clusterVRAMPct := 0.0
	if totalAllocMB > 0 {
		clusterVRAMPct = (float64(totalReservedMB) * 100.0) / float64(totalAllocMB)
	}
	if clusterVRAMPct > 100.0 {
		clusterVRAMPct = 100.0
	}
	totalFreeMB := uint64(0)
	if totalAllocMB > totalReservedMB {
		totalFreeMB = totalAllocMB - totalReservedMB
	}

	var cards strings.Builder
	for _, g := range gpus {
		gpuSlices := slicesByGPU[g.Index]
		badge := `<span class="badge ok">HEALTHY</span>`
		if !g.Healthy {
			badge = `<span class="badge bad">QUARANTINED</span>`
		}

		nvlinkLabel := "PCIe Topology"
		if len(g.NVLinkPeers) > 0 {
			peerStrs := make([]string, len(g.NVLinkPeers))
			for i, peer := range g.NVLinkPeers {
				peerStrs[i] = fmt.Sprintf("GPU %d", peer)
			}
			nvlinkLabel = "NVLink → " + strings.Join(peerStrs, ", ")
		}

		tier := ClassifyGPUTier(g.Name, g.TotalMemoryMB)
		tierLabel := "$250/mo Frontier HBM"
		if tier == GPUTierInference48G {
			tierLabel = "$100/mo Inference <=48G"
		}

		vramPct := 0.0
		if g.AllocatableMB > 0 {
			vramPct = (float64(g.ReservedMB) * 100.0) / float64(g.AllocatableMB)
		}
		if vramPct > 100.0 {
			vramPct = 100.0
		}

		var segs strings.Builder
		var legend strings.Builder
		usedPctSum := 0.0
		for _, sl := range gpuSlices {
			segPct := 0.0
			if g.AllocatableMB > 0 {
				segPct = (float64(sl.memMB) * 100.0) / float64(g.AllocatableMB)
			}
			if segPct > 100.0-usedPctSum {
				segPct = 100.0 - usedPctSum
			}
			usedPctSum += segPct
			escPod := html.EscapeString(sl.podName)
			escPol := html.EscapeString(sl.policy)
			tip := fmt.Sprintf("%s · %d MiB · %d%% SM · %s", escPod, sl.memMB, sl.computePct, escPol)
			fmt.Fprintf(&segs,
				`<div class="silicon-seg" style="width:%.2f%%;background:%s" title="%s"></div>`,
				segPct, sl.color, tip,
			)
			fmt.Fprintf(&legend,
				`<span class="slice-chip" title="%s"><span class="dot" style="background:%s"></span><b>%s</b> <span class="mono">%d MiB · %d%%</span></span>`,
				tip, sl.color, escPod, sl.memMB, sl.computePct,
			)
		}
		freePct := 100.0 - usedPctSum
		if freePct < 0 {
			freePct = 0
		}
		freeTip := fmt.Sprintf("Free Allocatable Headroom · %d MiB", g.FreeMB)
		if freePct > 0 || len(gpuSlices) == 0 {
			w := freePct
			if len(gpuSlices) == 0 {
				w = 100.0
			}
			fmt.Fprintf(&segs,
				`<div class="silicon-seg silicon-free" style="width:%.2f%%" title="%s"></div>`,
				w, freeTip,
			)
		}
		fmt.Fprintf(&legend,
			`<span class="slice-chip slice-chip-free" title="%s"><span class="dot dot-free"></span>Free <span class="mono">%d MiB</span></span>`,
			freeTip, g.FreeMB,
		)

		smPct := g.ReservedCores
		if smPct < 0 {
			smPct = 0
		}
		smBarPct := smPct
		if smBarPct > 100 {
			smBarPct = 100
		}
		freeCores := 100 - smBarPct

		escName := html.EscapeString(g.Name)
		escUUID := html.EscapeString(g.UUID)
		escNVLink := html.EscapeString(nvlinkLabel)
		escTier := html.EscapeString(tierLabel)

		fmt.Fprintf(&cards,
			`<div class="gpu-card" id="gpu-card-%d" data-nvlink="%s">`+
				`<div class="card-head">`+
				`<div><div class="gpu-title"><span class="gpu-idx mono">GPU %d</span> %s</div></div>`+
				`%s`+
				`</div>`+
				`<div class="pills">`+
				`<span class="pill mono" title="Physical GPU UUID">%s</span>`+
				`<span class="pill">NUMA %d</span>`+
				`<span class="pill pill-topo">%s</span>`+
				`<span class="pill mono">%s</span>`+
				`<span class="pill mono">%d slice(s)</span>`+
				`</div>`+
				`<div class="metric-block">`+
				`<div class="metric-label"><span>Segmented HBM Allocation</span><span class="mono">%d / %d MiB (%.1f%%) · %d MiB free</span></div>`+
				`<div class="silicon-bar" role="img" aria-label="GPU %d segmented HBM bar">%s</div>`+
				`<div class="slice-legend">%s</div>`+
				`</div>`+
				`<div class="metric-block">`+
				`<div class="metric-label"><span>SM Compute Reservation</span><span class="mono">%d%% reserved · %d%% headroom</span></div>`+
				`<div class="sm-bar"><div class="sm-fill" style="width:%d%%"></div></div>`+
				`</div>`+
				`</div>`,
			g.Index, escNVLink,
			g.Index, escName,
			badge,
			escUUID,
			g.NUMANode,
			escNVLink,
			escTier,
			len(gpuSlices),
			g.ReservedMB, g.AllocatableMB, vramPct, g.FreeMB,
			g.Index, segs.String(),
			legend.String(),
			smPct, freeCores,
			smBarPct,
		)
	}

	var quotaRows strings.Builder
	for _, t := range quotaRep.Teams {
		quotaCap := "unbounded"
		if t.MaxMemoryMB > 0 {
			quotaCap = fmt.Sprintf("%d MiB max", t.MaxMemoryMB)
		} else if t.GuaranteedMemoryMB > 0 {
			quotaCap = fmt.Sprintf("%d MiB guar", t.GuaranteedMemoryMB)
		}
		borrowTag := ""
		if t.BorrowedMemoryMB > 0 {
			borrowTag = fmt.Sprintf(` <span class="badge warn">+%d MiB borrowed</span>`, t.BorrowedMemoryMB)
		}
		fmt.Fprintf(&quotaRows,
			`<tr>`+
				`<td><span class="pod-name mono">%s</span></td>`+
				`<td><span class="pill mono">%s</span></td>`+
				`<td class="mono">%d%% (w=%d)</td>`+
				`<td class="mono">%d / %d</td>`+
				`<td class="mono">%d MiB · %s%s</td>`+
				`<td class="mono">$%.2f/hr · $%.0f/mo</td>`+
				`<td class="mono">$%.2f/mo</td>`+
				`</tr>`,
			html.EscapeString(t.Team),
			html.EscapeString(string(t.Priority)),
			t.FairShareTargetPct, t.Weight,
			t.ActivePods, t.ActiveGPUSlices,
			t.ReservedMemoryMB, html.EscapeString(quotaCap), borrowTag,
			t.HourlyCloudComputeUSD, t.MonthlyProjectedUSD,
			t.NodusSoftwareMonthlyUSD,
		)
	}
	if quotaRows.Len() == 0 {
		quotaRows.WriteString(`<tr><td colspan="7" class="empty-row">Zero active team allocations yet. Pods map automatically via open-vgpu.ai/team, run.ai/project, or namespace.</td></tr>`)
	}

	autoBadge := `<span class="badge ok">ACTIVE</span>`
	if autoRep.ScaleToZeroReady {
		autoBadge = `<span class="badge warn">SCALE-TO-ZERO READY</span>`
	} else if autoRep.ConsolidationCandidate {
		autoBadge = `<span class="badge warn">CONSOLIDATION CANDIDATE</span>`
	} else if autoRep.GoldProtectedPods > 0 {
		autoBadge = `<span class="badge ok">GOLD SLO PROTECTED</span>`
	}
	doNotDisrupt := autoRep.RecommendedNodeAnnotations["karpenter.sh/do-not-disrupt"]
	if doNotDisrupt == "" {
		doNotDisrupt = "true"
	}

	var rows strings.Builder
	for _, p := range pods {
		podLabel := strings.TrimSpace(p.PodName)
		if podLabel == "" {
			podLabel = p.PodUID
		}
		teamLabel := strings.TrimSpace(p.Team)
		if teamLabel == "" {
			teamLabel = "default"
		}
		gpuParts := make([]string, len(p.GPUIndices))
		for i, idx := range p.GPUIndices {
			gpuParts[i] = fmt.Sprintf("GPU %d", idx)
		}
		memParts := make([]string, len(p.MemoryMBPerGPU))
		for i, mb := range p.MemoryMBPerGPU {
			memParts[i] = fmt.Sprintf("%d MiB", mb)
		}
		pol := strings.TrimSpace(p.Policy)
		if pol == "" {
			pol = string(PolicyBinpack)
		}
		gang := strings.TrimSpace(p.GangGroup)
		gangCell := `<span class="muted">—</span>`
		if gang != "" {
			gangCell = `<span class="pill mono">` + html.EscapeString(gang) + `</span>`
		}
		fmt.Fprintf(&rows,
			`<tr>`+
				`<td><span class="pod-name mono">%s</span></td>`+
				`<td><span class="pill mono">%s</span></td>`+
				`<td class="mono">%s</td>`+
				`<td class="mono">%s</td>`+
				`<td class="mono">%d%%</td>`+
				`<td><span class="pill">%s</span></td>`+
				`<td>%s</td>`+
				`</tr>`,
			html.EscapeString(podLabel),
			html.EscapeString(teamLabel),
			html.EscapeString(strings.Join(gpuParts, ", ")),
			html.EscapeString(strings.Join(memParts, " + ")),
			p.ComputePctPerGPU,
			html.EscapeString(pol),
			gangCell,
		)
	}
	if rows.Len() == 0 {
		rows.WriteString(`<tr><td colspan="7" class="empty-row">No active fractional pods scheduled yet. Deploy a native open-vgpu, HAMi, or Run:ai Pod YAML below.</td></tr>`)
	}

	gpuSub := "All silicon healthy & isolated"
	if healthyGPUs < len(gpus) {
		gpuSub = fmt.Sprintf("%d GPU(s) quarantined · siblings unaffected", len(gpus)-healthyGPUs)
	}

	nonceAttr := ""
	if trimmedNonce := strings.TrimSpace(nonce); trimmedNonce != "" {
		nonceAttr = fmt.Sprintf(` nonce="%s"`, html.EscapeString(trimmedNonce))
	}

	repl := strings.NewReplacer(
		"{{CSP_NONCE_ATTR}}", nonceAttr,
		"{{NODE_NAME}}", html.EscapeString(nodeName),
		"{{VERSION}}", html.EscapeString(PluginVersion),
		"{{DRA_DRIVER}}", html.EscapeString(DRADriverName),
		"{{SCHED_MODE}}", html.EscapeString(string(quotaRep.Mode)),
		"{{KPI_GPUS}}", fmt.Sprintf("%d / %d", healthyGPUs, len(gpus)),
		"{{KPI_GPUS_SUB}}", html.EscapeString(gpuSub),
		"{{KPI_SLICES}}", fmt.Sprintf("%d / %d", activeSlices, len(pods)),
		"{{KPI_DENSITY}}", fmt.Sprintf("%.2f×", packingDensity),
		"{{KPI_SAVINGS}}", fmt.Sprintf("$%.2f/hr", estSavingsHr),
		"{{KPI_VRAM}}", fmt.Sprintf("%d / %d MiB", totalReservedMB, totalAllocMB),
		"{{KPI_VRAM_PCT}}", fmt.Sprintf("%.1f%% reserved · %d MiB free", clusterVRAMPct, totalFreeMB),
		"{{KPI_VRAM_BAR}}", fmt.Sprintf("%.1f", clusterVRAMPct),
		"{{KPI_DENIALS}}", strconv.FormatUint(denials, 10),
		"{{JAINS_INDEX}}", fmt.Sprintf("%.4f", quotaRep.JainsFairnessIndex),
		"{{UNALLOC_IDLE_HR}}", fmt.Sprintf("$%.2f/hr", quotaRep.UnallocatedIdleHourlyUSD),
		"{{NODUS_MO_TOTAL}}", fmt.Sprintf("$%.0f/mo", quotaRep.NodeNodusSoftwareMonthlyUSD),
		"{{AUTOSCALE_BADGE}}", autoBadge,
		"{{AUTOSCALE_REASON}}", html.EscapeString(autoRep.Reason),
		"{{AUTOSCALE_DND}}", html.EscapeString(doNotDisrupt),
		"{{AUTOSCALE_SAVINGS}}", fmt.Sprintf("$%.2f/hr", autoRep.PotentialHourlySavingsUSD),
		"{{POD_COUNT}}", strconv.Itoa(len(pods)),
		"{{GPU_CARDS}}", cards.String(),
		"{{QUOTA_ROWS}}", quotaRows.String(),
		"{{POD_ROWS}}", rows.String(),
	)
	return repl.Replace(dashboardHTMLTemplate)
}

const dashboardHTMLTemplate = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>open-vgpu · Segmented-Silicon Operator Console</title>
<style>
:root {
  color-scheme: light;
  --white: #fbfafa;
  --bg: #fbfafa;
  --wash: #fcfbfd;
  --card: #ffffff;
  --card-elev: #f4eff8;
  --band: #efedf3;
  --code-bg: #fcfbfd;
  --border: #dfdae2;
  --border-hi: #d4cbd9;
  --ink: #211c29;
  --fg: #211c29;
  --fg-dim: #625b69;
  --fg-muted: #625b69;
  --purple: #654a7d;
  --lav: #b9a0cf;
  --tint: #e8dbf0;
  --pick: #eae4f6;
  --ok: #1f6f43;
  --ok-bg: #edf7f1;
  --warn: #945800;
  --warn-bg: #fdf5e6;
  --bad: #a3263a;
  --bad-bg: #fdecea;
  --mono: "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  --sans: Instrument, "Instrument Sans", -apple-system, BlinkMacSystemFont, Arial, sans-serif;
}
::selection { background: var(--tint); color: var(--ink); }
* { box-sizing: border-box; border-radius: 0; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--fg);
  font: 13.5px/1.48 var(--sans);
  -webkit-font-smoothing: antialiased;
}
.shell { max-width: 1280px; margin: 0 auto; padding: 22px 26px 44px; }
.mono { font-family: var(--mono); font-variant-numeric: tabular-nums; }
.muted { color: var(--fg-muted); }

.topbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  padding: 14px 16px;
  margin-bottom: 18px;
  background: var(--wash);
  border: 1px solid var(--border);
  border-top: 2px solid var(--ink);
}
.brand { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.logo-mark {
  width: 30px; height: 30px;
  background: var(--ink);
  display: inline-flex; align-items: center; justify-content: center;
  font: 600 13px var(--mono); color: #ffffff;
}
.brand h1 { font-size: 16.5px; font-weight: 600; letter-spacing: -0.02em; margin: 0; color: var(--ink); }
.brand-sub { color: var(--fg-dim); font-size: 12px; margin-top: 1px; }
.tag {
  display: inline-flex; align-items: center; gap: 6px;
  background: var(--card); border: 1px solid var(--border);
  color: var(--fg-dim); padding: 3px 9px; font-size: 11.5px;
}
.live-dot {
  width: 7px; height: 7px; background: var(--ok);
}
.controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.btn {
  background: var(--card); color: var(--ink); border: 1px solid var(--border-hi);
  padding: 6px 12px; font: 500 12px var(--sans);
  cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
  text-decoration: none;
}
.btn:hover { background: var(--card-elev); border-color: var(--purple); }
.btn-active { background: var(--pick); border-color: var(--ink); box-shadow: inset 3px 0 var(--ink); color: var(--ink); }
.btn-primary { background: var(--ink); border-color: var(--ink); color: #ffffff; }
.btn-primary:hover { background: var(--purple); border-color: var(--purple); color: #ffffff; }

.kpi-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(215px, 1fr));
  gap: 10px;
  margin-bottom: 16px;
}
.kpi-card {
  background: var(--card);
  border: 1px solid var(--border);
  border-top: 2px solid var(--purple);
  padding: 13px 15px;
}
.kpi-label { color: var(--fg-dim); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; }
.kpi-val { font: 600 20px/1.25 var(--mono); margin: 6px 0 4px; color: var(--ink); }
.kpi-val .savings { color: var(--ok); font-size: 13.5px; font-weight: 600; margin-left: 6px; }
.kpi-sub { color: var(--fg-muted); font-size: 11.5px; }
.micro-bar { background: var(--band); height: 5px; overflow: hidden; margin-top: 7px; border: 1px solid var(--border); }
.micro-fill { background: var(--purple); height: 100%; }

.autoscale-strip {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px;
  background: var(--wash); border: 1px solid var(--border); border-left: 3px solid var(--purple);
  padding: 10px 14px; margin-bottom: 18px; font-size: 12.5px;
}
.autoscale-left { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.autoscale-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; color: var(--fg-dim); }

.section-head {
  display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;
  margin: 20px 0 10px;
}
.section-head h2 { font-size: 13.5px; font-weight: 600; margin: 0; text-transform: uppercase; letter-spacing: 0.04em; color: var(--ink); }
.section-note { font-size: 12px; color: var(--fg-muted); }

.gpu-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(400px, 1fr));
  gap: 12px;
}
@media (max-width: 520px) {
  .gpu-grid { grid-template-columns: 1fr; }
}
.gpu-card {
  background: var(--card);
  border: 1px solid var(--border);
  padding: 15px 17px;
}
.card-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 10px; }
.gpu-title { font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 8px; color: var(--ink); }
.gpu-idx {
  background: var(--pick); color: var(--purple);
  border: 1px solid var(--lav);
  padding: 1px 7px; font-size: 11.5px;
}
.badge {
  padding: 2px 8px; font: 600 10.5px var(--mono); letter-spacing: 0.04em; text-transform: uppercase;
}
.ok { background: var(--ok-bg); color: var(--ok); border: 1px solid var(--ok); }
.warn { background: var(--warn-bg); color: var(--warn); border: 1px solid var(--warn); }
.bad { background: var(--bad-bg); color: var(--bad); border: 1px solid var(--bad); }

.pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.pill {
  background: var(--wash); border: 1px solid var(--border); color: var(--fg-dim);
  padding: 2px 8px; font-size: 11.5px;
}
.pill-topo { color: var(--purple); border-color: var(--lav); background: var(--pick); }

.metric-block { margin-top: 11px; }
.metric-label {
  display: flex; justify-content: space-between; align-items: center;
  font-size: 11.5px; color: var(--fg-dim); margin-bottom: 5px;
}
.silicon-bar {
  display: flex; width: 100%; height: 14px;
  overflow: hidden; background: var(--band); border: 1px solid var(--border);
  gap: 1px;
}
.silicon-seg {
  height: 100%; min-width: 4px;
  transition: width 0.2s ease;
}
.silicon-free {
  background: repeating-linear-gradient(
    -45deg,
    #f4eff8,
    #f4eff8 5px,
    #efedf3 5px,
    #efedf3 10px
  );
}
.slice-legend { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.slice-chip {
  display: inline-flex; align-items: center; gap: 6px;
  background: var(--wash); border: 1px solid var(--border);
  padding: 2px 8px; font-size: 11.5px; color: var(--fg-dim);
}
.slice-chip b { color: var(--ink); font-weight: 600; }
.slice-chip-free { color: var(--fg-muted); border-style: dashed; }
.dot { width: 8px; height: 8px; display: inline-block; }
.dot-free { background: var(--band); border: 1px solid var(--border-hi); }

.sm-bar {
  width: 100%; height: 7px; overflow: hidden;
  background: var(--band); border: 1px solid var(--border);
}
.sm-fill {
  height: 100%;
  background: var(--purple);
  transition: width 0.2s ease;
}

.table-wrap {
  background: var(--card); border: 1px solid var(--border);
  overflow-x: auto;
}
table { width: 100%; border-collapse: collapse; }
th, td {
  text-align: left; padding: 9px 13px;
  border-bottom: 1px solid var(--border); font-size: 12.5px;
}
tr:last-child td { border-bottom: none; }
th {
  color: var(--ink); font-weight: 600; font-size: 11px;
  text-transform: uppercase; letter-spacing: 0.05em; background: var(--band);
}
.pod-name { color: var(--ink); font-weight: 600; }
.empty-row { color: var(--fg-muted); text-align: center; padding: 18px 14px; }

details.quickstart-panel {
  margin-top: 18px;
  background: var(--wash);
  border: 1px solid var(--border);
  padding: 12px 15px;
}
details.quickstart-panel summary {
  cursor: pointer;
  font-weight: 600;
  font-size: 13px;
  color: var(--purple);
}
.drawer {
  margin-top: 12px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
  gap: 12px;
}
@media (max-width: 520px) {
  .drawer { grid-template-columns: 1fr; }
}
.drawer-card {
  background: var(--card); border: 1px solid var(--border);
  padding: 14px 16px;
}
.drawer-head {
  display: flex; justify-content: space-between; align-items: center; gap: 10px;
  margin-bottom: 8px;
}
.drawer-title { font-size: 13px; font-weight: 600; color: var(--ink); }
.drawer-desc { font-size: 12px; color: var(--fg-dim); margin-bottom: 10px; }
pre.snippet {
  margin: 0; padding: 10px 12px;
  background: var(--code-bg); border: 1px solid var(--border);
  color: var(--ink); font: 11.5px/1.55 var(--mono); overflow-x: auto;
}
.drawer-desc a, .banner a { color: var(--purple); text-decoration: underline; }

.banner {
  margin-top: 16px;
  background: var(--pick);
  border: 1px solid var(--lav);
  padding: 11px 15px;
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px;
  font-size: 12.5px; color: var(--ink);
}
.banner code {
  background: var(--card); border: 1px solid var(--border-hi);
  padding: 3px 8px; font-family: var(--mono); font-size: 11.5px; color: var(--purple);
}
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <span class="logo-mark">vG</span>
      <div>
        <h1>open-vgpu Segmented-Silicon Console</h1>
        <div class="brand-sub">Turnkey Quota Scheduler · Chargeback · DRA <span class="mono">{{DRA_DRIVER}}</span></div>
      </div>
      <span class="tag mono"><span class="live-dot" id="live-dot"></span>Node: <span id="node-id">{{NODE_NAME}}</span></span>
      <span class="tag mono">Scheduler: <span id="sched-mode">{{SCHED_MODE}}</span></span>
      <span class="tag mono">v{{VERSION}}</span>
    </div>
    <div class="controls">
      <button type="button" class="btn btn-active" id="autorefresh-btn" aria-pressed="true">
        <span class="mono" id="autorefresh-label">Auto-Refresh: 5s ON</span>
      </button>
      <button type="button" class="btn" id="sync-now-btn">Sync Now</button>
      <a class="btn btn-primary" href="#quickstart-drawer">Pod YAML &amp; Fleet Link</a>
    </div>
  </header>

  <section class="kpi-strip" aria-label="Executive Cluster GPU KPIs">
    <div class="kpi-card">
      <div class="kpi-label">Physical GPUs</div>
      <div class="kpi-val mono" id="kpi-gpus">{{KPI_GPUS}}</div>
      <div class="kpi-sub" id="kpi-gpus-sub">{{KPI_GPUS_SUB}}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Active Fractional Slices / Pods</div>
      <div class="kpi-val mono" id="kpi-slices">{{KPI_SLICES}}</div>
      <div class="kpi-sub">Native, HAMi &amp; Run:ai manifests</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Packing Density &amp; Est. Savings</div>
      <div class="kpi-val mono"><span id="kpi-density">{{KPI_DENSITY}}</span><span class="savings" id="kpi-savings">{{KPI_SAVINGS}}</span></div>
      <div class="kpi-sub">Consolidated vs whole-GPU pods</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Cluster VRAM Reserved / Allocatable</div>
      <div class="kpi-val mono" id="kpi-vram">{{KPI_VRAM}}</div>
      <div class="kpi-sub mono" id="kpi-vram-pct">{{KPI_VRAM_PCT}}</div>
      <div class="micro-bar"><div class="micro-fill" id="kpi-vram-bar" style="width:{{KPI_VRAM_BAR}}%"></div></div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Contained OOM / Admission Denials</div>
      <div class="kpi-val mono" id="kpi-denials">{{KPI_DENIALS}}</div>
      <div class="kpi-sub">Fail-closed C11 shim &amp; quota guard</div>
    </div>
  </section>

  <section class="autoscale-strip" id="autoscale-bar" aria-label="Idle Node Scale-to-Zero and Consolidation">
    <div class="autoscale-left">
      <strong>Node Scale-to-Zero &amp; Consolidation</strong>
      <span id="autoscale-badge">{{AUTOSCALE_BADGE}}</span>
      <span id="autoscale-reason">{{AUTOSCALE_REASON}}</span>
    </div>
    <div class="autoscale-right mono">
      <span>karpenter.sh/do-not-disrupt=<b id="autoscale-dnd">{{AUTOSCALE_DND}}</b></span>
      <span>Reclaimable: <b id="autoscale-savings">{{AUTOSCALE_SAVINGS}}</b></span>
    </div>
  </section>

  <div class="section-head">
    <h2>Per-GPU Segmented Silicon Telemetry</h2>
    <span class="section-note mono" id="sync-status">Live feed: GET /v1/fleet-node</span>
  </div>
  <section class="gpu-grid" id="gpu-grid">{{GPU_CARDS}}</section>

  <div class="section-head">
    <h2>Turnkey Team Quotas &amp; GPU Chargeback</h2>
    <span class="section-note mono">Jain Fairness: <b id="jains-index">{{JAINS_INDEX}}</b> · Unallocated Idle: <b id="unalloc-idle">{{UNALLOC_IDLE_HR}}</b> · Flat Software Basis: <b id="nodus-mo-total">{{NODUS_MO_TOTAL}}</b></span>
  </div>
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Team / Project</th>
          <th>Priority</th>
          <th>Fair-Share</th>
          <th>Pods / Slices</th>
          <th>VRAM Reserved / Quota</th>
          <th>Cloud Compute</th>
          <th>Nodus Flat Tier</th>
        </tr>
      </thead>
      <tbody id="quotas-tbody">{{QUOTA_ROWS}}</tbody>
    </table>
  </div>

  <div class="section-head">
    <h2>Active Fractional Pods (<span id="pod-count">{{POD_COUNT}}</span>)</h2>
    <span class="section-note">Drop-in <span class="mono">open-vgpu.ai/*</span>, HAMi <span class="mono">nvidia.com/gpumem</span> &amp; Run:ai <span class="mono">gpu-fraction</span></span>
  </div>
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Pod</th>
          <th>Team</th>
          <th>GPUs</th>
          <th>VRAM Quota</th>
          <th>Compute %</th>
          <th>Scheduler Policy</th>
          <th>Gang Group</th>
        </tr>
      </thead>
      <tbody id="pods-tbody">{{POD_ROWS}}</tbody>
    </table>
  </div>

  <details class="quickstart-panel" id="quickstart-drawer" open>
    <summary>+ Fractional Pod YAML &amp; Multi-Node Fleet Link</summary>
    <section class="drawer">
      <div class="drawer-card">
        <div class="drawer-head">
          <span class="drawer-title">1. Schedule a Fractional GPU Pod</span>
          <button type="button" class="btn mono" data-copy-target="pod-yaml-snippet">Copy YAML</button>
        </div>
        <div class="drawer-desc">Request exact MiB, SM compute %, and team quota via <span class="mono">open-vgpu.ai/gpu</span> + <span class="mono">open-vgpu.ai/gpumem</span>:</div>
        <pre class="snippet" id="pod-yaml-snippet">apiVersion: v1
kind: Pod
metadata:
  name: vllm-qwen-fractional
  annotations:
    open-vgpu.ai/team: "inference-prod"
    open-vgpu.ai/scheduler-policy: "binpack"
spec:
  containers:
    - name: vllm
      image: vllm/vllm-openai:v0.9.1
      resources:
        limits:
          open-vgpu.ai/gpu: "1"
          open-vgpu.ai/gpumem: "24576"
          open-vgpu.ai/gpucores: "50"</pre>
      </div>

      <div class="drawer-card">
        <div class="drawer-head">
          <span class="drawer-title">2. Link Cluster to Multi-Node Fleet Control Plane</span>
          <button type="button" class="btn mono" data-copy-target="fleet-helm-snippet">Copy Helm Cmd</button>
        </div>
        <div class="drawer-desc">Stream live <span class="mono">open_vgpu.fleet.node.v1</span> topology to <a href="https://vgpu.nodus-compute.ai/fleet" target="_blank" rel="noopener noreferrer">https://vgpu.nodus-compute.ai/fleet</a>:</div>
        <pre class="snippet" id="fleet-helm-snippet">helm upgrade --install open-vgpu ./charts/open-vgpu \
  --namespace kube-system \
  --set fleet.hubUrl=https://vgpu.nodus-compute.ai \
  --set fleet.writeToken=ovgpu_wt_YOUR_WRITE_TOKEN</pre>
      </div>
    </section>
  </details>

  <div class="banner">
    <div>
      <b>Nodus Fabric Turnkey Upgrade:</b> 5 ns CUDA 12.8 Green-Context SM elasticity (<span class="mono">32 ↔ 132 SMs</span>), 135.6% CUDA VMM memory ballooning, and NodusSeal HBM zero-scrub enclaves at flat $100 or $250/GPU/mo.
    </div>
    <div><code>open-vgpu share on --token nodus_et_...</code></div>
  </div>
</div>

<script{{CSP_NONCE_ATTR}}>
(function() {
  var PALETTE = ["#654a7d","#2563eb","#1f6f43","#945800","#7c3aed","#0f766e","#a3263a","#4f46e5"];
  var autoRefresh = true;
  var timerId = null;

  function hourlyRate(name) {
    var u = String(name || "").toUpperCase();
    if (u.indexOf("B200") >= 0 || u.indexOf("GB200") >= 0) return 6.50;
    if (u.indexOf("H200") >= 0) return 4.50;
    if (u.indexOf("H100") >= 0) return 3.50;
    if (u.indexOf("A100") >= 0) return 2.20;
    if (u.indexOf("L40") >= 0) return 1.60;
    if (u.indexOf("A10") >= 0 || u.indexOf("L4") >= 0 || u.indexOf("T4") >= 0) return 0.85;
    return 1.80;
  }

  function mk(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  function renderQuotasAndAutoscale(q, a) {
    if (q && Array.isArray(q.teams)) {
      var modeEl = document.getElementById("sched-mode");
      if (modeEl && q.mode) modeEl.textContent = q.mode;
      var jEl = document.getElementById("jains-index");
      if (jEl && typeof q.jains_fairness_index === "number") jEl.textContent = q.jains_fairness_index.toFixed(4);
      var uEl = document.getElementById("unalloc-idle");
      if (uEl && typeof q.unallocated_idle_hourly_usd === "number") uEl.textContent = "$" + q.unallocated_idle_hourly_usd.toFixed(2) + "/hr";
      var mEl = document.getElementById("nodus-mo-total");
      if (mEl && typeof q.node_nodus_software_monthly_usd === "number") mEl.textContent = "$" + q.node_nodus_software_monthly_usd.toFixed(0) + "/mo";

      var qBody = document.getElementById("quotas-tbody");
      if (qBody) {
        qBody.textContent = "";
        if (q.teams.length === 0) {
          var trE = mk("tr");
          var tdE = mk("td", "empty-row", "Zero active team allocations yet. Pods map automatically via open-vgpu.ai/team, run.ai/project, or namespace.");
          tdE.colSpan = 7;
          trE.appendChild(tdE);
          qBody.appendChild(trE);
        } else {
          q.teams.forEach(function(t) {
            var tr = mk("tr");
            var td1 = mk("td"); td1.appendChild(mk("span", "pod-name mono", t.team)); tr.appendChild(td1);
            var td2 = mk("td"); td2.appendChild(mk("span", "pill mono", t.priority || "normal")); tr.appendChild(td2);
            tr.appendChild(mk("td", "mono", (t.fair_share_target_pct || 0) + "% (w=" + (t.weight || 1) + ")"));
            tr.appendChild(mk("td", "mono", (t.active_pods || 0) + " / " + (t.active_gpu_slices || 0)));
            var cap = t.max_memory_mb > 0 ? (t.max_memory_mb + " MiB max") : (t.guaranteed_memory_mb > 0 ? (t.guaranteed_memory_mb + " MiB guar") : "unbounded");
            var td5 = mk("td", "mono", (t.reserved_memory_mb || 0) + " MiB · " + cap + " ");
            if (t.borrowed_memory_mb > 0) td5.appendChild(mk("span", "badge warn", "+" + t.borrowed_memory_mb + " MiB borrowed"));
            tr.appendChild(td5);
            tr.appendChild(mk("td", "mono", "$" + (t.hourly_cloud_compute_usd || 0).toFixed(2) + "/hr · $" + (t.monthly_projected_cloud_usd || 0).toFixed(0) + "/mo"));
            tr.appendChild(mk("td", "mono", "$" + (t.nodus_software_monthly_usd || 0).toFixed(2) + "/mo"));
            qBody.appendChild(tr);
          });
        }
      }
    }
    if (a) {
      var bWrap = document.getElementById("autoscale-badge");
      if (bWrap) {
        bWrap.textContent = "";
        var cls = "badge ok", txt = "ACTIVE";
        if (a.scale_to_zero_ready) { cls = "badge warn"; txt = "SCALE-TO-ZERO READY"; }
        else if (a.consolidation_candidate) { cls = "badge warn"; txt = "CONSOLIDATION CANDIDATE"; }
        else if (a.gold_protected_pods > 0) { cls = "badge ok"; txt = "GOLD SLO PROTECTED"; }
        bWrap.appendChild(mk("span", cls, txt));
      }
      var rEl = document.getElementById("autoscale-reason");
      if (rEl && a.reason) rEl.textContent = a.reason;
      var dEl = document.getElementById("autoscale-dnd");
      if (dEl && a.recommended_node_annotations) dEl.textContent = a.recommended_node_annotations["karpenter.sh/do-not-disrupt"] || "true";
      var sEl = document.getElementById("autoscale-savings");
      if (sEl && typeof a.potential_hourly_savings_usd === "number") sEl.textContent = "$" + a.potential_hourly_savings_usd.toFixed(2) + "/hr";
    }
  }

  function renderFleetSnapshot(snap) {
    if (!snap || !Array.isArray(snap.gpus)) return;
    if (snap.node_id) {
      var nodeEl = document.getElementById("node-id");
      if (nodeEl) nodeEl.textContent = snap.node_id;
    }

    var healthy = 0, activeGPUs = 0, activeSlices = 0, totalAlloc = 0, totalRes = 0, savings = 0;
    var podsMap = {};
    var podColor = {};
    var cIdx = 0;

    snap.gpus.forEach(function(g) {
      if (g.healthy) healthy++;
      totalAlloc += (g.allocatable_mb || 0);
      totalRes += (g.reserved_mb || 0);
      var sl = Array.isArray(g.slices) ? g.slices : [];
      activeSlices += sl.length;
      if (sl.length > 0) {
        activeGPUs++;
        if (sl.length > 1) savings += (sl.length - 1) * hourlyRate(g.name);
      }
      sl.forEach(function(s) {
        var key = s.name || s.id;
        if (!podColor[key]) {
          podColor[key] = PALETTE[cIdx % PALETTE.length];
          cIdx++;
        }
        if (!podsMap[key]) {
          podsMap[key] = { name: key, team: "default", gpus: [], mems: [], compute: s.compute_pct || 100, policy: s.policy || "binpack" };
        }
        podsMap[key].gpus.push("GPU " + g.index);
        podsMap[key].mems.push((s.mem_limit_mb || 0) + " MiB");
      });
    });

    var podKeys = Object.keys(podsMap);
    var density = activeGPUs > 0 ? (activeSlices / activeGPUs) : 1.0;
    var vramPct = totalAlloc > 0 ? Math.min(100, (totalRes * 100) / totalAlloc) : 0;
    var freeTotal = totalAlloc > totalRes ? (totalAlloc - totalRes) : 0;

    document.getElementById("kpi-gpus").textContent = healthy + " / " + snap.gpus.length;
    document.getElementById("kpi-gpus-sub").textContent = healthy < snap.gpus.length
      ? ((snap.gpus.length - healthy) + " GPU(s) quarantined · siblings unaffected")
      : "All silicon healthy & isolated";
    document.getElementById("kpi-slices").textContent = activeSlices + " / " + podKeys.length;
    document.getElementById("kpi-density").textContent = density.toFixed(2) + "×";
    document.getElementById("kpi-savings").textContent = "$" + savings.toFixed(2) + "/hr";
    document.getElementById("kpi-vram").textContent = totalRes + " / " + totalAlloc + " MiB";
    document.getElementById("kpi-vram-pct").textContent = vramPct.toFixed(1) + "% reserved · " + freeTotal + " MiB free";
    document.getElementById("kpi-vram-bar").style.width = vramPct.toFixed(1) + "%";
    document.getElementById("kpi-denials").textContent = String(snap.denials || 0);
    document.getElementById("pod-count").textContent = String(podKeys.length);

    var grid = document.getElementById("gpu-grid");
    var prevTopo = {};
    Array.prototype.forEach.call(grid.querySelectorAll(".gpu-card"), function(c) {
      prevTopo[c.id] = c.getAttribute("data-nvlink") || "PCIe Topology";
    });
    grid.textContent = "";

    snap.gpus.forEach(function(g) {
      var cardId = "gpu-card-" + g.index;
      var topo = prevTopo[cardId] || "PCIe Topology";
      var card = mk("div", "gpu-card");
      card.id = cardId;
      card.setAttribute("data-nvlink", topo);

      var head = mk("div", "card-head");
      var titleWrap = mk("div");
      var title = mk("div", "gpu-title");
      title.appendChild(mk("span", "gpu-idx mono", "GPU " + g.index));
      title.appendChild(document.createTextNode(" " + (g.name || "NVIDIA GPU")));
      titleWrap.appendChild(title);
      head.appendChild(titleWrap);
      head.appendChild(mk("span", g.healthy ? "badge ok" : "badge bad", g.healthy ? "HEALTHY" : "QUARANTINED"));
      card.appendChild(head);

      var sl = Array.isArray(g.slices) ? g.slices : [];
      var pills = mk("div", "pills");
      pills.appendChild(mk("span", "pill mono", g.uuid || ""));
      pills.appendChild(mk("span", "pill", "NUMA " + (g.numa_node || 0)));
      pills.appendChild(mk("span", "pill pill-topo", topo));
      pills.appendChild(mk("span", "pill mono", sl.length + " slice(s)"));
      card.appendChild(pills);

      var gPct = g.allocatable_mb > 0 ? Math.min(100, ((g.reserved_mb || 0) * 100) / g.allocatable_mb) : 0;
      var mb1 = mk("div", "metric-block");
      var ml1 = mk("div", "metric-label");
      ml1.appendChild(mk("span", "", "Segmented HBM Allocation"));
      ml1.appendChild(mk("span", "mono", (g.reserved_mb || 0) + " / " + (g.allocatable_mb || 0) + " MiB (" + gPct.toFixed(1) + "%) · " + (g.free_mb || 0) + " MiB free"));
      mb1.appendChild(ml1);

      var bar = mk("div", "silicon-bar");
      var legend = mk("div", "slice-legend");
      var usedSum = 0;
      sl.forEach(function(s) {
        var key = s.name || s.id;
        var col = podColor[key] || PALETTE[0];
        var segPct = g.allocatable_mb > 0 ? Math.min(100 - usedSum, ((s.mem_limit_mb || 0) * 100) / g.allocatable_mb) : 0;
        usedSum += segPct;
        var tip = key + " · " + (s.mem_limit_mb || 0) + " MiB · " + (s.compute_pct || 100) + "% SM · " + (s.policy || "binpack");
        var seg = mk("div", "silicon-seg");
        seg.style.width = segPct.toFixed(2) + "%";
        seg.style.background = col;
        seg.setAttribute("title", tip);
        bar.appendChild(seg);

        var chip = mk("span", "slice-chip");
        chip.setAttribute("title", tip);
        var dot = mk("span", "dot");
        dot.style.background = col;
        chip.appendChild(dot);
        chip.appendChild(mk("b", "", key));
        chip.appendChild(mk("span", "mono", (s.mem_limit_mb || 0) + " MiB · " + (s.compute_pct || 100) + "%"));
        legend.appendChild(chip);
      });
      var freePct = Math.max(0, 100 - usedSum);
      var freeTip = "Free Allocatable Headroom · " + (g.free_mb || 0) + " MiB";
      if (freePct > 0 || sl.length === 0) {
        var fseg = mk("div", "silicon-seg silicon-free");
        fseg.style.width = (sl.length === 0 ? 100 : freePct).toFixed(2) + "%";
        fseg.setAttribute("title", freeTip);
        bar.appendChild(fseg);
      }
      var fchip = mk("span", "slice-chip slice-chip-free");
      fchip.setAttribute("title", freeTip);
      fchip.appendChild(mk("span", "dot dot-free"));
      fchip.appendChild(document.createTextNode("Free "));
      fchip.appendChild(mk("span", "mono", (g.free_mb || 0) + " MiB"));
      legend.appendChild(fchip);

      mb1.appendChild(bar);
      mb1.appendChild(legend);
      card.appendChild(mb1);

      var smPct = Math.max(0, Math.min(100, g.compute_reserved_pct || 0));
      var mb2 = mk("div", "metric-block");
      var ml2 = mk("div", "metric-label");
      ml2.appendChild(mk("span", "", "SM Compute Reservation"));
      ml2.appendChild(mk("span", "mono", smPct + "% reserved · " + (100 - smPct) + "% headroom"));
      mb2.appendChild(ml2);
      var smBar = mk("div", "sm-bar");
      var smFill = mk("div", "sm-fill");
      smFill.style.width = smPct + "%";
      smBar.appendChild(smFill);
      mb2.appendChild(smBar);
      card.appendChild(mb2);

      grid.appendChild(card);
    });

    var tbody = document.getElementById("pods-tbody");
    tbody.textContent = "";
    if (podKeys.length === 0) {
      var trEmpty = mk("tr");
      var tdEmpty = mk("td", "empty-row", "No active fractional pods scheduled yet. Deploy a native open-vgpu, HAMi, or Run:ai Pod YAML below.");
      tdEmpty.colSpan = 7;
      trEmpty.appendChild(tdEmpty);
      tbody.appendChild(trEmpty);
    } else {
      podKeys.forEach(function(k) {
        var p = podsMap[k];
        var tr = mk("tr");
        var td1 = mk("td");
        td1.appendChild(mk("span", "pod-name mono", p.name));
        tr.appendChild(td1);
        var tdTeam = mk("td");
        tdTeam.appendChild(mk("span", "pill mono", p.team || "default"));
        tr.appendChild(tdTeam);
        tr.appendChild(mk("td", "mono", p.gpus.join(", ")));
        tr.appendChild(mk("td", "mono", p.mems.join(" + ")));
        tr.appendChild(mk("td", "mono", p.compute + "%"));
        var td5 = mk("td");
        td5.appendChild(mk("span", "pill", p.policy));
        tr.appendChild(td5);
        var td6 = mk("td");
        td6.appendChild(mk("span", "muted", "—"));
        tr.appendChild(td6);
        tbody.appendChild(tr);
      });
    }

    var st = document.getElementById("sync-status");
    if (st) st.textContent = "Synced /v1/fleet-node · " + new Date().toLocaleTimeString();
  }

  window.refreshSnapshotNow = function() {
    fetch("/v1/fleet-node", { cache: "no-store" })
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(data) { if (data) renderFleetSnapshot(data); })
      .catch(function() {});
    fetch("/v1/summary", { cache: "no-store" })
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(sum) { if (sum) renderQuotasAndAutoscale(sum.quotas, sum.autoscale); })
      .catch(function() {});
  };

  function scheduleLoop() {
    if (timerId) clearInterval(timerId);
    if (autoRefresh) {
      timerId = setInterval(window.refreshSnapshotNow, 5000);
    }
  }

  window.toggleAutoRefresh = function() {
    autoRefresh = !autoRefresh;
    var btn = document.getElementById("autorefresh-btn");
    var lbl = document.getElementById("autorefresh-label");
    btn.setAttribute("aria-pressed", autoRefresh ? "true" : "false");
    btn.className = autoRefresh ? "btn btn-active" : "btn";
    lbl.textContent = autoRefresh ? "Auto-Refresh: 5s ON" : "Auto-Refresh: PAUSED";
    scheduleLoop();
  };

  window.copyCode = function(id, btn) {
    var el = document.getElementById(id);
    if (!el || !navigator.clipboard) return;
    var prev = btn.textContent;
    navigator.clipboard.writeText(el.textContent).then(function() {
      btn.textContent = "Copied!";
      setTimeout(function() { btn.textContent = prev; }, 1600);
    });
  };

  var autoBtn = document.getElementById("autorefresh-btn");
  if (autoBtn) autoBtn.addEventListener("click", window.toggleAutoRefresh);
  var syncBtn = document.getElementById("sync-now-btn");
  if (syncBtn) syncBtn.addEventListener("click", window.refreshSnapshotNow);
  Array.prototype.forEach.call(document.querySelectorAll("[data-copy-target]"), function(btn) {
    btn.addEventListener("click", function() {
      window.copyCode(btn.getAttribute("data-copy-target"), btn);
    });
  });

  scheduleLoop();
})();
</script>
</body>
</html>`
