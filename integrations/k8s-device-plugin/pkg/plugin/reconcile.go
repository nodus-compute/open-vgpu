package plugin

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const (
	// ReservationAnnotation shows on the pod what the webhook reserved for it and where. It is for
	// people: annotations can be edited, so the plugin does not read it back.
	ReservationAnnotation = "open-vgpu.ai/reservation"
	// ReservationEnv carries the same reservation in the container's env, which nobody can change
	// once the pod exists. This is the copy the plugin releases and restores from.
	ReservationEnv = "VGPU_RESERVATION"
	// ReservedOnLabel names the node whose plugin holds the pod's reservation. It finds the pods
	// that have no node yet.
	ReservedOnLabel = "open-vgpu.ai/reserved-on"
)

// Reservation is what the webhook writes into ReservationEnv and ReservationAnnotation. It is
// enough to release the reservation when the pod is gone and to rebuild it after the plugin restarts.
type Reservation struct {
	ID      string   `json:"id"`
	Node    string   `json:"node"`
	NS      string   `json:"ns,omitempty"` // the pod's namespace: a reservation is not valid in another
	Pod     string   `json:"pod,omitempty"`
	GPUs    []string `json:"gpus"` // UUIDs
	MB      []uint64 `json:"mb"`   // per GPU
	Cores   int      `json:"cores"`
	Policy  string   `json:"policy,omitempty"`
	Indices []int    `json:"indices,omitempty"` // only used when a GPU has no UUID
	// Kept says the pod's request stayed in its container's limits. A copy of the reservation on a
	// container without them is not counted, and one with them goes through the webhook and quota.
	Kept bool   `json:"kept,omitempty"`
	At   int64  `json:"at,omitempty"` // when it was made, Unix seconds
	Sig  string `json:"sig,omitempty"`
}

// nodeLabelValue turns a node name into a label value. Node names may be longer than the 63
// characters a label value allows.
func nodeLabelValue(node string) string {
	if len(node) <= 63 {
		return node
	}
	sum := sha256.Sum256([]byte(node))
	return "sha256-" + hex.EncodeToString(sum[:])[:48]
}

// pinToNode returns the pod's affinity with "runs on node" added to it. The webhook reserved memory
// on this node's GPUs, and the pod has no node yet, so without this the scheduler could put it on
// any other node. Node affinity terms are alternatives, so the requirement goes into each of them.
func pinToNode(affinity map[string]any, node string) map[string]any {
	onNode := map[string]any{"key": "metadata.name", "operator": "In", "values": []any{node}}
	if affinity == nil {
		affinity = map[string]any{}
	}
	nodeAff, _ := affinity["nodeAffinity"].(map[string]any)
	if nodeAff == nil {
		nodeAff = map[string]any{}
		affinity["nodeAffinity"] = nodeAff
	}
	const required = "requiredDuringSchedulingIgnoredDuringExecution"
	req, _ := nodeAff[required].(map[string]any)
	if req == nil {
		req = map[string]any{}
		nodeAff[required] = req
	}
	terms, _ := req["nodeSelectorTerms"].([]any)
	if len(terms) == 0 {
		req["nodeSelectorTerms"] = []any{map[string]any{"matchFields": []any{onNode}}}
		return affinity
	}
	for i, t := range terms {
		term, _ := t.(map[string]any)
		if term == nil {
			term = map[string]any{}
		}
		fields, _ := term["matchFields"].([]any)
		term["matchFields"] = append(fields, onNode)
		terms[i] = term
	}
	return affinity
}

// Reservation describes a scheduling decision the way it is recorded on the pod.
func (d PodScheduleDecision) Reservation(node string) Reservation {
	return Reservation{ID: d.PodUID, Node: node, Pod: d.PodName, GPUs: d.GPUUUIDs, MB: d.MemoryMBPerGPU,
		Cores: d.ComputePctPerGPU, Policy: d.Policy, Indices: d.GPUIndices}
}

// Restore puts back a reservation the scheduler does not know, as after a plugin restart. It does
// not check what is free: the pod exists and holds the memory. It does check the reservation
// against the GPUs, because the pod it is read from can be written by hand: one that names a GPU
// twice, more memory than a GPU has or a compute share outside 0..100 is not one the webhook made,
// and nothing of it is restored. The bound is the GPU's whole memory, not what is allocatable now:
// the headroom may have been raised since the pod was placed. It reports whether anything was added.
func (s *Scheduler) Restore(r Reservation) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, known := s.pods[r.ID]; known || r.ID == "" || len(r.GPUs) != len(r.MB) || r.Cores < 0 || r.Cores > 100 {
		return false
	}
	byUUID := map[string]int{}
	for idx, st := range s.gpus {
		if st.gpu.UUID != "" {
			byUUID[st.gpu.UUID] = idx
		}
	}
	dec := PodScheduleDecision{PodUID: r.ID, PodName: r.Pod, ComputePctPerGPU: r.Cores, Policy: r.Policy}
	taken := map[int]bool{}
	for i, uuid := range r.GPUs {
		idx, ok := byUUID[uuid]
		if !ok && uuid == "" && i < len(r.Indices) {
			_, ok = s.gpus[r.Indices[i]]
			idx = r.Indices[i]
		}
		if !ok {
			continue // a GPU this node no longer has
		}
		if taken[idx] || r.MB[i] == 0 || r.MB[i] > s.gpus[idx].gpu.TotalMemoryMB {
			return false
		}
		taken[idx] = true
		dec.GPUIndices = append(dec.GPUIndices, idx)
		dec.GPUUUIDs = append(dec.GPUUUIDs, uuid)
		dec.MemoryMBPerGPU = append(dec.MemoryMBPerGPU, r.MB[i])
	}
	if len(dec.GPUIndices) == 0 {
		return false
	}
	for i, idx := range dec.GPUIndices {
		st := s.gpus[idx]
		st.reservedMB += dec.MemoryMBPerGPU[i]
		st.reservedCores += r.Cores
		st.activePodCount++
		if st.reservedMB > st.gpu.TotalMemoryMB {
			// Not refused: the pod exists. But somebody should hear of it.
			log.Printf("GPU %d is overcommitted: %d MiB reserved of %d after restoring the reservation of pod %s", idx, st.reservedMB, st.gpu.TotalMemoryMB, r.Pod)
		}
	}
	s.pods[r.ID] = dec
	return true
}

// ReservationIDs lists the pods the scheduler holds memory for.
func (s *Scheduler) ReservationIDs() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := make([]string, 0, len(s.pods))
	for id := range s.pods {
		ids = append(ids, id)
	}
	return ids
}

// ReservedPod is one pod carrying a reservation made on this node.
type ReservedPod struct {
	Reservation Reservation
	Finished    bool // Succeeded or Failed: it no longer uses the GPU
}

// PodReconciler keeps the scheduler's reservations equal to the pods that exist. The webhook
// reserves at admission and is never told when a pod ends, so without this every reservation
// stayed forever and the node filled up with the memory of pods long gone.
type PodReconciler struct {
	Scheduler *Scheduler
	List      func(ctx context.Context) ([]ReservedPod, error)
	Interval  time.Duration
	// Grace is how long a reservation may have no pod before it is released. Admission comes
	// before the pod is stored, so a new reservation has no pod for a moment.
	Grace time.Duration

	missing map[string]time.Time
	lastErr string
}

// Run reconciles until ctx is cancelled.
func (r *PodReconciler) Run(ctx context.Context) {
	tick := time.NewTicker(r.Interval)
	defer tick.Stop()
	for {
		r.Once(ctx, time.Now())
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// Once runs one round and reports whether the pods could be listed. A failed listing changes
// nothing: releasing on an error would hand the memory of running pods to new ones.
func (r *PodReconciler) Once(ctx context.Context, now time.Time) bool {
	pods, err := r.List(ctx)
	if err != nil {
		if ctx.Err() == nil && err.Error() != r.lastErr {
			r.lastErr = err.Error()
			log.Printf("listing pods with a GPU reservation: %v (reservations are kept until it works)", err)
		}
		return false
	}
	r.lastErr = ""
	if r.missing == nil {
		r.missing = map[string]time.Time{}
	}
	live := map[string]bool{}
	for _, p := range pods {
		if p.Finished || p.Reservation.ID == "" {
			continue
		}
		live[p.Reservation.ID] = true
		if r.Scheduler.Restore(p.Reservation) {
			log.Printf("restored the GPU reservation of pod %s (%v MiB)", p.Reservation.Pod, p.Reservation.MB)
		}
	}
	held := map[string]bool{}
	for _, id := range r.Scheduler.ReservationIDs() {
		held[id] = true
		if live[id] {
			delete(r.missing, id)
			continue
		}
		since, seen := r.missing[id]
		if !seen {
			r.missing[id] = now
			continue
		}
		if now.Sub(since) >= r.Grace {
			delete(r.missing, id)
			if r.Scheduler.ReleasePod(id) {
				log.Printf("released GPU reservation %s: its pod is gone", id)
			}
		}
	}
	for id := range r.missing {
		if !held[id] { // released some other way, such as a dry run
			delete(r.missing, id)
		}
	}
	return true
}

// NewPodLister lists the pods that hold a reservation on node. It asks twice: for the pods bound to
// the node, and for the pods carrying the node's label, which finds the ones the scheduler has not
// placed yet. The label alone would not do. It can be taken off a running pod, and the pod's memory
// would then be given to the next one while it is still in use.
//
// Only reservations signed with key count. Every pod carrying one counts: a second pod with a copy
// of a reservation is listed under an ID of its own, so the memory it uses is not handed out again.
func NewPodLister(api *APIClient, node string, key []byte) func(context.Context) ([]ReservedPod, error) {
	queries := []string{
		"fieldSelector=" + url.QueryEscape("spec.nodeName="+node),
		"labelSelector=" + url.QueryEscape(ReservedOnLabel+"="+nodeLabelValue(node)),
	}
	warned := map[string]bool{}
	return func(ctx context.Context) ([]ReservedPod, error) {
		var pods []ReservedPod
		seen := map[string]bool{}
		ids := map[string]bool{}
		for _, q := range queries {
			for next := ""; ; { // in pages: a cluster can have more pods than one answer should carry
				var list struct {
					Metadata struct {
						Continue string `json:"continue"`
					} `json:"metadata"`
					Items []struct {
						Metadata struct {
							Namespace string `json:"namespace"`
							Name      string `json:"name"`
						} `json:"metadata"`
						Spec struct {
							NodeName   string             `json:"nodeName"`
							Containers []partialContainer `json:"containers"`
						} `json:"spec"`
						Status struct {
							Phase string `json:"phase"`
						} `json:"status"`
					} `json:"items"`
				}
				page := "/api/v1/pods?limit=500&" + q
				if next != "" {
					page += "&continue=" + url.QueryEscape(next)
				}
				if err := api.get(ctx, page, &list); err != nil {
					return nil, err
				}
				for _, it := range list.Items {
					name := it.Metadata.Namespace + "/" + it.Metadata.Name
					if seen[name] || (it.Spec.NodeName != "" && it.Spec.NodeName != node) {
						continue // listed already, or bound to a node whose GPUs are not ours
					}
					seen[name] = true
					res, why := podReservation(node, it.Metadata.Namespace, key, it.Spec.Containers)
					if why != "" && !warned[name] {
						warned[name] = true
						log.Printf("pod %s: its %s is not counted: %s", name, ReservationEnv, why)
					}
					if res.ID == "" {
						continue
					}
					if ids[res.ID] {
						res.ID += " copy on " + name
					}
					ids[res.ID] = true
					res.Pod = it.Metadata.Name
					pods = append(pods, ReservedPod{Reservation: res, Finished: it.Status.Phase == "Succeeded" || it.Status.Phase == "Failed"})
				}
				if next = list.Metadata.Continue; next == "" {
					break
				}
			}
		}
		return pods, nil
	}
}

// podReservation returns the reservation a pod holds on node, or why the one it carries is not
// valid. The webhook writes one, into one container, so the first for this node is the only one read.
func podReservation(node, namespace string, key []byte, containers []partialContainer) (Reservation, string) {
	for _, c := range containers {
		for _, e := range c.Env {
			var res Reservation
			if e.Name != ReservationEnv || json.Unmarshal([]byte(e.Value), &res) != nil || res.Node != node {
				continue
			}
			if !res.Verify(key, namespace) {
				return Reservation{}, "it is not signed with this cluster's reservation key for this namespace"
			}
			if res.Kept && !asksWebhook(c.Resources.Limits) {
				return Reservation{}, "its container does not have the limits it was made for"
			}
			return res, ""
		}
	}
	return Reservation{}, ""
}

// InClusterAPI builds an APIClient from the service account the pod runs with.
func InClusterAPI() (*APIClient, error) {
	const dir = "/var/run/secrets/kubernetes.io/serviceaccount"
	host, port := os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT")
	if host == "" || port == "" {
		return nil, errors.New("not running in a cluster (KUBERNETES_SERVICE_HOST is not set)")
	}
	ca, err := os.ReadFile(dir + "/ca.crt")
	if err != nil {
		return nil, fmt.Errorf("no service account token is mounted: %w", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(ca) {
		return nil, errors.New("the service account CA holds no certificate")
	}
	client := &http.Client{
		Timeout:   15 * time.Second,
		Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}},
	}
	namespace, _ := os.ReadFile(dir + "/namespace")
	return &APIClient{BaseURL: "https://" + net.JoinHostPort(host, port), TokenFile: dir + "/token", HTTP: client,
		Namespace: strings.TrimSpace(string(namespace))}, nil
}
