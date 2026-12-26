package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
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
	UID       string          `json:"uid"`
	Namespace string          `json:"namespace"`
	Operation string          `json:"operation,omitempty"`
	Object    json.RawMessage `json:"object"`
	OldObject json.RawMessage `json:"oldObject,omitempty"`
	DryRun    bool            `json:"dryRun,omitempty"`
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

type partialContainer struct {
	Name string `json:"name"`
	Env  []struct {
		Name  string `json:"name"`
		Value string `json:"value"`
	} `json:"env"`
	EnvFrom      []json.RawMessage `json:"envFrom"`
	VolumeMounts []map[string]any  `json:"volumeMounts"`
	Resources    struct {
		Limits   map[string]string `json:"limits"`
		Requests map[string]string `json:"requests"`
	} `json:"resources"`
}

type partialPod struct {
	Metadata struct {
		UID          string            `json:"uid"`
		Name         string            `json:"name"`
		GenerateName string            `json:"generateName"`
		Annotations  map[string]string `json:"annotations"`
		Labels       map[string]string `json:"labels"`
	} `json:"metadata"`
	Spec struct {
		NodeName       string             `json:"nodeName"`
		NodeSelector   map[string]string  `json:"nodeSelector"`
		Tolerations    []podToleration    `json:"tolerations"`
		Affinity       map[string]any     `json:"affinity"`
		Volumes        []map[string]any   `json:"volumes"`
		Containers     []partialContainer `json:"containers"`
		InitContainers []partialContainer `json:"initContainers"`
	} `json:"spec"`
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

// shimControlEnv reports whether a variable decides what the shim enforces. One set in the pod spec
// wins over the one the kubelet or the webhook sets, so a pod could lift its own limit with it.
func shimControlEnv(name string) bool {
	switch name {
	case "LD_PRELOAD", "LD_AUDIT", "CUDA_INJECTION64_PATH", "CUDA_VISIBLE_DEVICES", "NVIDIA_VISIBLE_DEVICES", "CUDA_DEVICE_SM_LIMIT":
		return true
	}
	return strings.HasPrefix(name, "VGPU_") || strings.HasPrefix(name, "CUDA_DEVICE_MEMORY_LIMIT")
}

// dropEnv removes ReservationEnv from a container's own env, and with shim set every variable of
// the shim. Last entry first, so the indices stay valid.
func dropEnv(c partialContainer, path string, shim bool) []jsonPatchOp {
	var ops []jsonPatchOp
	for i := len(c.Env) - 1; i >= 0; i-- {
		if c.Env[i].Name == ReservationEnv || (shim && shimControlEnv(c.Env[i].Name)) {
			ops = append(ops, jsonPatchOp{Op: "remove", Path: fmt.Sprintf("%s/env/%d", path, i)})
		}
	}
	return ops
}

func jsonPointerKey(k string) string {
	return strings.NewReplacer("~", "~0", "/", "~1").Replace(k)
}

// maxAdmissionBody bounds what the webhook reads. A pod is at most a few MiB.
const maxAdmissionBody = 8 << 20

type jsonPatchOp struct {
	Op    string `json:"op"`
	Path  string `json:"path"`
	Value any    `json:"value,omitempty"`
}

// UnplacedAnnotation is written by /mutate-pods on a pod that asks for a GPU share and cannot run
// on the node whose plugin took the request. /validate-pods refuses a pod that still carries it.
const UnplacedAnnotation = "open-vgpu.ai/unplaced"

// annotationRequests are the requests a pod may make with an annotation in place of a limit, each
// under its two names.
var annotationRequests = [][2]string{
	{"open-vgpu.ai/gpumem", "nvidia.com/gpumem"},
	{"open-vgpu.ai/gpumem-percentage", "nvidia.com/gpumem-percentage"},
	{"open-vgpu.ai/gpucores", "nvidia.com/gpucores"},
}

// shimEnvForEnvFrom lists every variable the shim or the loader acts on that the webhook does not
// always set. A container with envFrom gets them all, empty where unused: an explicit entry wins
// over a ConfigMap or Secret, whose content the webhook cannot see and anyone may change later.
func shimEnvForEnvFrom() []string {
	names := []string{"LD_AUDIT", "VGPU_MEM_LIMIT_MB", "VGPU_MEM_LIMIT", "VGPU_RESERVE", "CUDA_DEVICE_MEMORY_LIMIT", "CUDA_DEVICE_MEMORY_SHARED_CACHE"}
	for d := 0; d < 16; d++ { // MAXDEV in shim/openvgpu.c
		names = append(names, fmt.Sprintf("CUDA_DEVICE_MEMORY_LIMIT_%d", d))
	}
	return names
}

type webhookState struct {
	node       string
	nodeInfo   *NodeInfo
	key        []byte
	loading    bool
	validating bool
	keepLimits bool
}

// admission reads one AdmissionReview and returns it with the function that answers it. ok is
// false when the request was answered already.
func (s *Server) admission(w http.ResponseWriter, r *http.Request) (review AdmissionReviewV1, st webhookState, reply func(AdmissionRespV1), ok bool) {
	s.mu.RLock()
	st = webhookState{node: s.node, nodeInfo: s.nodeInfo, key: s.resKey, loading: s.loading, validating: s.validating, keepLimits: s.keepLimits}
	clientCert := s.clientCert
	s.mu.RUnlock()
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if clientCert && (r.TLS == nil || len(r.TLS.VerifiedChains) == 0) {
		http.Error(w, "a client certificate is required", http.StatusForbidden)
		return
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAdmissionBody)).Decode(&review); err != nil || review.Request == nil {
		http.Error(w, "invalid AdmissionReview payload", http.StatusBadRequest)
		return
	}
	uid := review.Request.UID
	reply = func(resp AdmissionRespV1) {
		resp.UID = uid
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(AdmissionReviewV1{APIVersion: "admission.k8s.io/v1", Kind: "AdmissionReview", Response: &resp})
	}
	return review, st, reply, true
}

// reservations returns every ReservationEnv a pod carries, init containers included.
func (pod *partialPod) reservations() (found []Reservation, raw int) {
	for _, list := range [][]partialContainer{pod.Spec.Containers, pod.Spec.InitContainers} {
		for _, c := range list {
			for _, e := range c.Env {
				if e.Name != ReservationEnv {
					continue
				}
				raw++
				var res Reservation
				if json.Unmarshal([]byte(e.Value), &res) == nil {
					found = append(found, res)
				}
			}
		}
	}
	return found, raw
}

// asksForShare reports whether a pod asks the webhook for anything, by limit or by annotation.
func (pod *partialPod) asksForShare() bool {
	for _, list := range [][]partialContainer{pod.Spec.Containers, pod.Spec.InitContainers} {
		for _, c := range list {
			if asksWebhook(c.Resources.Limits) {
				return true
			}
		}
	}
	for _, pair := range annotationRequests {
		if strings.TrimSpace(pod.Metadata.Annotations[pair[0]]) != "" || strings.TrimSpace(pod.Metadata.Annotations[pair[1]]) != "" {
			return true
		}
	}
	return false
}

// HandleMutatePod handles Kubernetes MutatingAdmissionWebhook POST /mutate-pods requests,
// supporting both native open-vgpu.ai/* and drop-in HAMi nvidia.com/gpumem & gpucores requests.
func (s *Server) HandleMutatePod(w http.ResponseWriter, r *http.Request) {
	review, st, reply, ok := s.admission(w, r)
	if !ok {
		return
	}
	node, namespace := st.node, review.Request.Namespace

	var pod partialPod
	if err := json.Unmarshal(review.Request.Object, &pod); err != nil || len(pod.Spec.Containers) == 0 {
		reply(AdmissionRespV1{Allowed: true})
		return
	}

	// Called again for a pod that was placed a moment ago, by this plugin or another node's: a
	// later webhook changed the pod and the API server asks once more. It is placed already.
	// /validate-pods looks at what it has become.
	if found, raw := pod.reservations(); raw == 1 && len(found) == 1 && found[0].Verify(st.key, namespace) && found[0].fresh(time.Now()) {
		// Unless a pod was created with it already: then this is a copy, of a pod read back from
		// the cluster and applied under another name say, and it is placed like any new pod.
		s.mu.RLock()
		used := s.used
		s.mu.RUnlock()
		copied := false
		if used != nil && !review.Request.DryRun {
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			copied, _ = used(ctx, found[0].ID) // not known: /validate-pods decides
			cancel()
		}
		if !copied {
			reply(AdmissionRespV1{Allowed: true})
			return
		}
	}

	// The reservation is keyed by the admission request, which the API server numbers. The pod has
	// no UID of its own yet, and one written into the manifest would let two pods share a reservation.
	podUID := review.Request.UID
	podName := pod.Metadata.Name
	if podName == "" {
		podName = pod.Metadata.GenerateName + podUID
	}

	denyInvalid := func(msg string) {
		s.bumpDenials()
		reply(AdmissionRespV1{Allowed: false, Status: &AdmissionError{Code: http.StatusUnprocessableEntity, Message: msg}})
	}

	// The container the request is for: the one whose limits name a webhook resource, or the first
	// one when the request is made with pod annotations alone.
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
	if targetIdx < 0 {
		targetIdx = 0
	}
	// Nothing takes a webhook resource out of an init container's limits, and it would never hold
	// the GPU share the pod is given.
	for _, c := range pod.Spec.InitContainers {
		if asksWebhook(c.Resources.Limits) {
			denyInvalid(fmt.Sprintf("init container %q asks for a GPU share, only a regular container can", c.Name))
			return
		}
	}
	gpuReq, matched, err := ParsePodGPURequest(podUID, podName, pod.Spec.Containers[targetIdx].Resources.Limits, pod.Metadata.Annotations)
	if err != nil {
		denyInvalid(err.Error())
		return
	}

	// Containers that hold device-plugin slices get their limit from the kubelet. All that is left
	// to do for them is to keep the pod's own env from overriding it. And no container may carry a
	// ReservationEnv of its own making.
	var ops []jsonPatchOp
	for idx, c := range pod.Spec.Containers {
		if matched && idx == targetIdx {
			continue
		}
		ops = append(ops, dropEnv(c, fmt.Sprintf("/spec/containers/%d", idx), c.Resources.Limits[ResourceName] != "")...)
	}
	for idx, c := range pod.Spec.InitContainers {
		ops = append(ops, dropEnv(c, fmt.Sprintf("/spec/initContainers/%d", idx), c.Resources.Limits[ResourceName] != "")...)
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
		replyPatched()
		return
	}
	annotate := func(key, value string) {
		if pod.Metadata.Annotations == nil {
			pod.Metadata.Annotations = map[string]string{}
			ops = append(ops, jsonPatchOp{Op: "add", Path: "/metadata/annotations", Value: map[string]string{}})
		}
		pod.Metadata.Annotations[key] = value
		ops = append(ops, jsonPatchOp{Op: "add", Path: "/metadata/annotations/" + jsonPointerKey(key), Value: value})
	}

	// The three refusals that mean "not on this node" (its reservations are still loading, the pod
	// cannot run on it, its GPUs are full) also close the connection. The API server keeps one
	// open to the webhook's Service and would send the retry down it to the same plugin. A new
	// connection is balanced again.
	if st.loading {
		// Placing a pod now could hand it memory that a running pod holds.
		w.Header().Set("Connection", "close")
		reply(AdmissionRespV1{Allowed: false, Status: &AdmissionError{Code: http.StatusServiceUnavailable,
			Message: "the open-vgpu plugin of node " + strconv.Quote(node) + " has not loaded the GPU reservations of its running pods yet, create the pod again"}})
		return
	}
	if node != "" {
		if why := whyPodCannotRunOn(&pod, node, st.nodeInfo); why != "" {
			msg := fmt.Sprintf("the open-vgpu plugin of node %q took this request and places pods on its own node only, and the pod cannot run there: %s. Creating it again may reach a node it can run on", node, why)
			w.Header().Set("Connection", "close")
			if st.validating {
				// A webhook called after this one may still add what the pod lacks. The API server
				// then calls this one again, and /validate-pods refuses the pod if it is still marked.
				annotate(UnplacedAnnotation, msg)
				replyPatched()
				return
			}
			reply(AdmissionRespV1{Allowed: false, Status: &AdmissionError{Code: http.StatusConflict, Message: msg}})
			return
		}
	}

	if review.Request.DryRun {
		// Nothing is created, so nothing may stay reserved. The key keeps a real pod's reservation safe.
		gpuReq.PodUID = "dry-run/" + review.Request.UID
		defer s.sched.ReleasePod(gpuReq.PodUID)
	}
	dec, err := s.sched.SchedulePod(gpuReq)
	if err != nil {
		w.Header().Set("Connection", "close")
		s.bumpDenials()
		reply(AdmissionRespV1{
			Allowed: false,
			Status:  &AdmissionError{Code: http.StatusConflict, Message: err.Error()},
		})
		return
	}

	// Build RFC 6902 JSONPatch operations for annotations, volumes, env, and volumeMounts.
	if _, marked := pod.Metadata.Annotations[UnplacedAnnotation]; marked { // from the first call
		ops = append(ops, jsonPatchOp{Op: "remove", Path: "/metadata/annotations/" + jsonPointerKey(UnplacedAnnotation)})
	}
	annotate("open-vgpu.ai/assigned-gpus", strings.Join(dec.GPUUUIDs, ","))
	annotate("open-vgpu.ai/scheduler-policy", dec.Policy)

	c := pod.Spec.Containers[targetIdx]
	env := make(map[string]string, len(dec.Spec.Env)+1)
	if len(c.EnvFrom) > 0 {
		for _, name := range shimEnvForEnvFrom() {
			env[name] = ""
		}
	}
	for k, v := range dec.Spec.Env {
		env[k] = v
	}
	if node != "" {
		res := dec.Reservation(node)
		res.NS, res.Kept, res.At = namespace, st.keepLimits, time.Now().Unix()
		if !review.Request.DryRun {
			// A dry run shows the pod it would make to whoever asked. Signed, its reservation
			// could be put on a real pod, and nothing is reserved for it.
			res = res.Signed(st.key)
		}
		signed, _ := json.Marshal(res)
		env[ReservationEnv] = string(signed)
		annotate(ReservationAnnotation, string(signed))
		if pod.Metadata.Labels == nil {
			ops = append(ops, jsonPatchOp{Op: "add", Path: "/metadata/labels", Value: map[string]string{ReservedOnLabel: nodeLabelValue(node)}})
		} else {
			ops = append(ops, jsonPatchOp{Op: "add", Path: "/metadata/labels/" + jsonPointerKey(ReservedOnLabel), Value: nodeLabelValue(node)})
		}
		ops = append(ops, jsonPatchOp{Op: "add", Path: "/spec/affinity", Value: pinToNode(pod.Spec.Affinity, node)})
	}

	shimVol := map[string]any{
		"name": "open-vgpu-shim",
		"hostPath": map[string]any{
			"path": s.alloc.Config().HostShimPath,
			"type": "File",
		},
	}
	// A pod read back from the cluster and created again has the volume and the mount already.
	shimVolAt := -1
	for i, v := range pod.Spec.Volumes {
		if v["name"] == "open-vgpu-shim" {
			shimVolAt = i
		}
	}
	switch {
	case pod.Spec.Volumes == nil:
		ops = append(ops, jsonPatchOp{Op: "add", Path: "/spec/volumes", Value: []any{shimVol}})
	case shimVolAt >= 0:
		ops = append(ops, jsonPatchOp{Op: "replace", Path: fmt.Sprintf("/spec/volumes/%d", shimVolAt), Value: shimVol})
	default:
		ops = append(ops, jsonPatchOp{Op: "add", Path: "/spec/volumes/-", Value: shimVol})
	}

	envKeys := make([]string, 0, len(env))
	for k := range env {
		envKeys = append(envKeys, k)
	}
	sort.Strings(envKeys)

	// Patch single entries instead of rewriting the list: an entry is more than name and value, and
	// rewriting it would empty every variable that comes from a secret, a config map or a field.
	envPath := fmt.Sprintf("/spec/containers/%d/env", targetIdx)
	added := make([]map[string]string, 0, len(envKeys))
	for _, k := range envKeys {
		added = append(added, map[string]string{"name": k, "value": env[k]})
	}
	if c.Env == nil {
		ops = append(ops, jsonPatchOp{Op: "add", Path: envPath, Value: added})
	} else {
		for i := len(c.Env) - 1; i >= 0; i-- { // from the end, so the indices stay valid
			name := c.Env[i].Name
			if _, overridden := env[name]; overridden || shimControlEnv(name) {
				ops = append(ops, jsonPatchOp{Op: "remove", Path: fmt.Sprintf("%s/%d", envPath, i)})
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
		for i := len(c.VolumeMounts) - 1; i >= 0; i-- { // from the end, so the indices stay valid
			if m := c.VolumeMounts[i]; m["name"] == "open-vgpu-shim" || m["mountPath"] == DefaultContainerShimPath {
				ops = append(ops, jsonPatchOp{Op: "remove", Path: fmt.Sprintf("/spec/containers/%d/volumeMounts/%d", targetIdx, i)})
			}
		}
		ops = append(ops, jsonPatchOp{
			Op:    "add",
			Path:  fmt.Sprintf("/spec/containers/%d/volumeMounts/-", targetIdx),
			Value: shimMount,
		})
	}

	resPath := fmt.Sprintf("/spec/containers/%d/resources/", targetIdx)
	if st.keepLimits && node != "" {
		// The node offers the webhook's resources, so the request stays where a ResourceQuota
		// counts it. One made by annotation is written into the limits for the same reason. Only
		// the slice count has to go: the kubelet would hand out slices of a GPU of its choosing.
		for _, kind := range []string{"limits", "requests"} {
			have := c.Resources.Limits
			if kind == "requests" {
				have = c.Resources.Requests
			}
			if _, ok := have[ResourceName]; ok {
				ops = append(ops, jsonPatchOp{Op: "remove", Path: resPath + kind + "/" + jsonPointerKey(ResourceName)})
			}
			add := map[string]string{}
			// "4Gi" is 4096 MiB to the webhook and 4294967296 to a quota. The limit is rewritten
			// to the number the webhook reserved, so both count the same.
			for _, name := range annotationRequests[0] {
				raw, ok := have[name]
				if mb, err := parseMiBString(raw); ok && err == nil && !plainQuantityIs(raw, mb) {
					add[name] = strconv.FormatUint(mb, 10)
				}
			}
			for _, pair := range annotationRequests {
				if c.Resources.Limits[pair[0]] != "" || c.Resources.Limits[pair[1]] != "" {
					continue
				}
				for _, name := range pair {
					raw := strings.TrimSpace(pod.Metadata.Annotations[name])
					if raw == "" {
						continue
					}
					if mb, err := parseMiBString(raw); err == nil && pair == annotationRequests[0] {
						raw = strconv.FormatUint(mb, 10)
					}
					add[name] = raw
					break
				}
			}
			if have == nil && len(add) > 0 {
				ops = append(ops, jsonPatchOp{Op: "add", Path: resPath + kind, Value: add})
				continue
			}
			for _, name := range sortedKeys(add) {
				ops = append(ops, jsonPatchOp{Op: "add", Path: resPath + kind + "/" + jsonPointerKey(name), Value: add[name]})
			}
		}
	} else {
		// No node offers the webhook's resources, and a pod that kept them would never be
		// scheduled. A slice count left in would make the kubelet hand out slices on top.
		for _, kind := range []string{"limits", "requests"} {
			have := c.Resources.Limits
			if kind == "requests" {
				have = c.Resources.Requests
			}
			for _, k := range append([]string{ResourceName}, webhookResources...) {
				if _, ok := have[k]; ok {
					ops = append(ops, jsonPatchOp{Op: "remove", Path: resPath + kind + "/" + jsonPointerKey(k)})
				}
			}
		}
	}
	replyPatched()
}

// plainQuantityIs reports whether a Kubernetes quantity, read as a plain number, is n. "3k" is 3000.
func plainQuantityIs(raw string, n uint64) bool {
	raw = strings.TrimSpace(raw)
	mult := uint64(1)
	if strings.HasSuffix(raw, "k") {
		raw, mult = strings.TrimSuffix(raw, "k"), 1000
	}
	v, err := strconv.ParseUint(raw, 10, 64)
	return err == nil && v*mult == n
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// notAsPlaced says what a pod that carries res lacks of what /mutate-pods writes with it: the pin
// to the reservation's node, and the shim and its limit in the container that has the reservation.
func (pod *partialPod) notAsPlaced(res Reservation) string {
	if pod.Metadata.Labels[ReservedOnLabel] != nodeLabelValue(res.Node) {
		return "the pod does not have the label " + ReservedOnLabel + " the reservation is found by"
	}
	if pod.Spec.NodeName != res.Node {
		nodeAff, _ := pod.Spec.Affinity["nodeAffinity"].(map[string]any)
		req, _ := nodeAff["requiredDuringSchedulingIgnoredDuringExecution"].(map[string]any)
		terms, _ := req["nodeSelectorTerms"].([]any)
		for _, t := range terms {
			term, _ := t.(map[string]any)
			fields, _ := term["matchFields"].([]any)
			pinned := false
			for _, f := range fields {
				field, _ := f.(map[string]any)
				values, _ := field["values"].([]any)
				pinned = pinned || (field["key"] == "metadata.name" && field["operator"] == "In" && len(values) == 1 && values[0] == res.Node)
			}
			if !pinned {
				terms = nil
				break
			}
		}
		if len(terms) == 0 {
			return fmt.Sprintf("the pod is not held to node %q, where the memory is reserved", res.Node)
		}
	}
	for _, c := range pod.Spec.Containers {
		env := map[string]string{}
		for _, e := range c.Env {
			env[e.Name] = e.Value
		}
		if _, here := env[ReservationEnv]; !here {
			continue
		}
		limited := env["LD_PRELOAD"] == DefaultContainerShimPath
		for i, mb := range res.MB { // as the scheduler writes them, see schedulePodLocked
			limited = limited && env[fmt.Sprintf("CUDA_DEVICE_MEMORY_LIMIT_%d", i)] == strconv.FormatUint(mb, 10)+"m"
		}
		if len(res.MB) == 1 {
			limited = limited && env["VGPU_MEM_LIMIT_MB"] == strconv.FormatUint(res.MB[0], 10)
		}
		mounted := false
		for _, m := range c.VolumeMounts {
			mounted = mounted || (m["name"] == "open-vgpu-shim" && m["mountPath"] == DefaultContainerShimPath)
		}
		if !limited || !mounted {
			return fmt.Sprintf("container %q does not run under the limit the reservation stands for", c.Name)
		}
		if res.Kept && !asksWebhook(c.Resources.Limits) {
			return fmt.Sprintf("container %q does not have the limits the reservation was made for", c.Name)
		}
	}
	return ""
}

// HandleValidatePod handles POST /validate-pods, the ValidatingAdmissionWebhook. It sees the pod
// as it will be stored, after every mutating webhook, and may reach any node's plugin. It refuses
// a pod that
//   - carries a ReservationEnv no plugin of this cluster signed for this request, or more than one;
//   - /mutate-pods marked as unable to run on the node that took it, and nothing changed since;
//   - is pinned to a node it cannot run on after all: a later webhook may have added a nodeSelector;
//   - asks for a GPU share and was not placed, as when /mutate-pods was not called for it.
func (s *Server) HandleValidatePod(w http.ResponseWriter, r *http.Request) {
	review, st, reply, ok := s.admission(w, r)
	if !ok {
		return
	}
	var pod partialPod
	if err := json.Unmarshal(review.Request.Object, &pod); err != nil {
		reply(AdmissionRespV1{Allowed: true})
		return
	}
	if len(st.key) == 0 || st.node == "" {
		reply(AdmissionRespV1{Allowed: true}) // the webhook places and signs nothing, there is nothing to check
		return
	}
	deny := func(code int, msg string) {
		reply(AdmissionRespV1{Allowed: false, Status: &AdmissionError{Code: code, Message: msg}})
	}
	if review.Request.Operation == "UPDATE" {
		// A pod that waits for a node is found by this label alone. Without it the reservation
		// would be released, the memory given to another pod, and this one still start there.
		var old partialPod
		_ = json.Unmarshal(review.Request.OldObject, &old)
		if was, set := old.Metadata.Labels[ReservedOnLabel]; set && pod.Metadata.Labels[ReservedOnLabel] != was {
			deny(http.StatusForbidden, "the label "+ReservedOnLabel+" is how the open-vgpu plugin finds the pod's GPU reservation, it cannot be changed or removed")
			return
		}
		reply(AdmissionRespV1{Allowed: true})
		return
	}
	// Marked by /mutate-pods and not placed since, whatever else the pod carries.
	if why, marked := pod.Metadata.Annotations[UnplacedAnnotation]; marked {
		w.Header().Set("Connection", "close")
		deny(http.StatusConflict, why)
		return
	}
	// A reservation on a pod that is being created was made for this request, moments ago. An
	// older one is a copy of another pod's, and so is one in an init container, where the webhook
	// never writes it. A dry run carries one that is not signed and may not be used for real.
	notOurs := ReservationEnv + " is written by the open-vgpu webhook and cannot be set in a pod's own env"
	found, raw := pod.reservations()
	inInit := false
	for _, c := range pod.Spec.InitContainers {
		for _, e := range c.Env {
			inInit = inInit || e.Name == ReservationEnv
		}
	}
	dryRun := review.Request.DryRun && raw == 1 && len(found) == 1 && strings.HasPrefix(found[0].ID, "dry-run/")
	if inInit || raw > 1 || len(found) != raw ||
		(raw == 1 && !dryRun && !(found[0].Verify(st.key, review.Request.Namespace) && found[0].fresh(time.Now()))) {
		deny(http.StatusUnprocessableEntity, notOurs)
		return
	}
	s.mu.RLock()
	claim := s.claim
	s.mu.RUnlock()
	claimed := false
	if raw == 1 && !review.Request.DryRun && claim != nil {
		// Once: a second pod created with a copy of it would have no memory reserved.
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		first, err := claim(ctx, found[0].ID)
		cancel()
		if err != nil {
			deny(http.StatusServiceUnavailable, "the open-vgpu webhook could not record the pod's GPU reservation as used, create the pod again: "+err.Error())
			return
		}
		if !first {
			deny(http.StatusUnprocessableEntity, notOurs+": this one belongs to another pod")
			return
		}
		claimed = true
	}
	if raw == 0 {
		if pod.asksForShare() {
			deny(http.StatusConflict, "the pod asks for a GPU share and the open-vgpu webhook has not placed it")
		} else {
			reply(AdmissionRespV1{Allowed: true})
		}
		return
	}
	res := found[0]
	// The pod is refused and no other can use its reservation: the memory need not wait for the
	// reconciler when it is this node's.
	giveBack := func() {
		if claimed && res.Node == st.node && s.sched != nil {
			s.sched.ReleasePod(res.ID)
		}
	}
	// The signature says a plugin made the reservation, not that this pod is the one it made it
	// for: the webhook's port answers whoever reaches it. So the pod has to look like one the
	// webhook wrote, held to the node and to the limit the reservation stands for.
	if why := pod.notAsPlaced(res); why != "" {
		giveBack()
		deny(http.StatusUnprocessableEntity, notOurs+": "+why)
		return
	}
	if why := whyPodCannotRunOn(&pod, res.Node, s.nodeFor(r.Context(), res.Node)); why != "" {
		giveBack()
		w.Header().Set("Connection", "close")
		deny(http.StatusConflict, fmt.Sprintf("the open-vgpu plugin of node %q placed the pod on its node, and the pod cannot run there: %s. Creating it again may reach a node it can run on", res.Node, why))
		return
	}
	reply(AdmissionRespV1{Allowed: true})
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
