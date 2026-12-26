package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Server exposes open-vgpu's production node runtime surface:
//   1. Atomic CDI v0.6.0 spec generation (/etc/cdi/open-vgpu.json) for containerd/Docker/K8s DRA
//   2. Per-GPU health isolation (marking a single failed GPU unhealthy without crashing the node plugin!)
//   3. Unix-domain socket HTTP/JSON API for Allocate & List (the kubelet gRPC API is KubeletPlugin)
//   4. Prometheus /metrics endpoint feeding deploy/grafana/open-vgpu-dashboard.json
type Server struct {
	mu      sync.RWMutex
	alloc   *Allocator
	sched   *Scheduler
	health  map[int]bool // physical GPU index -> healthy
	denials uint64
	node    string // this node's name, when the webhook pins the pods it places to it
	nodeInfo *NodeInfo // the node's labels and taints, nil until they have been read
	loading bool // the reservations of the running pods are not loaded yet: the webhook places nothing
	resKey     []byte // signs the reservations written on pods
	validating bool   // /validate-pods is registered: it gives the verdict on a pod that cannot run here
	keepLimits bool   // the node offers the webhook's resources: a pod's request stays in its limits
	clientCert bool   // the webhook answers only a caller with a verified client certificate
	claim      func(context.Context, string) (bool, error) // lets a reservation through /validate-pods once
	used       func(context.Context, string) (bool, error) // whether claim was called for a reservation
	nodeLookup func(context.Context, string) (NodeInfo, error)
	otherNodes map[string]cachedNode
	changed chan struct{} // closed and replaced whenever a GPU changes health
}

// NewServer wraps an Allocator with thread-safe live health, arbitrary-MB/compute scheduler, DRA & WebUI state.
func NewServer(alloc *Allocator) *Server {
	h := map[int]bool{}
	for _, d := range alloc.Devices() {
		h[d.PhysicalIndex] = true
	}
	cfg := alloc.Config()
	sched, _ := NewScheduler(alloc.PhysicalGPUs(), cfg.ReserveHeadroomMB, cfg.HostShimPath)
	return &Server{alloc: alloc, sched: sched, health: h, changed: make(chan struct{})}
}

// SetNodeName makes the webhook pin every pod it places to this node and record the reservation on
// the pod. The scheduler only knows this node's GPUs, and the pod has no node at admission.
func (s *Server) SetNodeName(node string) {
	s.mu.Lock()
	s.node = node
	s.mu.Unlock()
}

// SetReservationKey sets the key reservations are signed with. Every plugin of a cluster needs the
// same one: a pod placed by one node's plugin is checked by another's.
func (s *Server) SetReservationKey(key []byte) {
	s.mu.Lock()
	s.resKey = key
	s.mu.Unlock()
}

// SetValidating tells the webhook that /validate-pods is registered with the API server. A pod
// that cannot run on this node is then not refused by /mutate-pods but marked, so that a webhook
// called later can still add what it lacks, a toleration for one, and /validate-pods refuses it
// if nothing did. Without the registration nothing would refuse a marked pod, so this must only
// be set together with it.
func (s *Server) SetValidating(on bool) {
	s.mu.Lock()
	s.validating = on
	s.mu.Unlock()
}

// SetClaimer sets what /validate-pods records a used reservation with and what /mutate-pods asks
// whether one was used, see NewReservationClaimer. used may be nil.
func (s *Server) SetClaimer(claim, used func(ctx context.Context, id string) (bool, error)) {
	s.mu.Lock()
	s.claim, s.used = claim, used
	s.mu.Unlock()
}

// RequireClientCert makes the webhook answer only a caller whose client certificate the listener
// has verified. Without it any pod that can reach the port can make the plugin reserve memory.
func (s *Server) RequireClientCert(on bool) {
	s.mu.Lock()
	s.clientCert = on
	s.mu.Unlock()
}

// SetReservationsLoaded opens or closes the webhook. A plugin that has just started knows none of
// the reservations of the pods already running. Until they are loaded the webhook refuses the pods
// it would place, and its /healthz answers 503, so a readiness probe on it keeps this node's plugin
// out of the Service.
func (s *Server) SetReservationsLoaded(loaded bool) {
	s.mu.Lock()
	s.loading = !loaded
	s.mu.Unlock()
}

// Scheduler returns the server's topology-aware arbitrary-MB/compute-% and gang scheduler.
func (s *Server) Scheduler() *Scheduler {
	return s.sched
}

func (s *Server) bumpDenials() {
	s.mu.Lock()
	s.denials++
	s.mu.Unlock()
}

// SetGPUHealth marks a single physical GPU healthy or unhealthy without taking down sibling GPUs.
func (s *Server) SetGPUHealth(gpuIndex int, healthy bool) {
	s.mu.Lock()
	if old, exists := s.health[gpuIndex]; !exists || old != healthy {
		s.health[gpuIndex] = healthy
		close(s.changed)
		s.changed = make(chan struct{})
	}
	s.mu.Unlock()
	if s.sched != nil {
		s.sched.SetGPUHealth(gpuIndex, healthy)
	}
}

// healthChanged returns a channel that is closed on the next GPU health change.
func (s *Server) healthChanged() <-chan struct{} {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.changed
}

// SnapshotDevices returns every virtual slice with live per-GPU health applied.
func (s *Server) SnapshotDevices() []VirtualDevice {
	s.mu.RLock()
	defer s.mu.RUnlock()
	base := s.alloc.Devices()
	for i := range base {
		if ok, exists := s.health[base[i].PhysicalIndex]; exists {
			base[i].Healthy = ok
		}
	}
	return base
}

// AllocateSafe validates live per-GPU health before delegating to Allocator.Allocate.
func (s *Server) AllocateSafe(deviceIDs []string) (AllocationSpec, error) {
	s.mu.RLock()
	healthCopy := make(map[int]bool, len(s.health))
	for k, v := range s.health {
		healthCopy[k] = v
	}
	s.mu.RUnlock()

	byID := map[string]VirtualDevice{}
	for _, d := range s.alloc.Devices() {
		byID[d.ID] = d
	}
	for _, id := range deviceIDs {
		vd, ok := byID[id]
		if ok {
			if h, exists := healthCopy[vd.PhysicalIndex]; exists && !h {
				s.mu.Lock()
				s.denials++
				s.mu.Unlock()
				return AllocationSpec{}, fmt.Errorf("physical GPU %d for slice %q is unhealthy", vd.PhysicalIndex, id)
			}
		}
	}
	spec, err := s.alloc.Allocate(deviceIDs)
	if err != nil {
		s.mu.Lock()
		s.denials++
		s.mu.Unlock()
		return AllocationSpec{}, err
	}
	// Add HAMi-core global drop-in env compatibility on single-GPU allocations;
	// multi-GPU allocations already set exact per-ordinal CUDA_DEVICE_MEMORY_LIMIT_<0..k-1>.
	if singleLim := spec.Env["VGPU_MEM_LIMIT_MB"]; singleLim != "" {
		spec.Env["CUDA_DEVICE_MEMORY_LIMIT"] = singleLim + "m"
	}
	return spec, nil
}

// WriteCDISpec atomically writes a CDI v0.6.0 JSON file containing ONLY healthy GPU slices.
func (s *Server) WriteCDISpec(destPath string) error {
	devs := s.SnapshotDevices()
	type devNode struct {
		Path        string `json:"path"`
		Type        string `json:"type"`
		Permissions string `json:"permissions"`
	}
	type cdiMount struct {
		HostPath      string   `json:"hostPath"`
		ContainerPath string   `json:"containerPath"`
		Options       []string `json:"options"`
	}
	type cdiEdits struct {
		Env         []string   `json:"env"`
		DeviceNodes []devNode  `json:"deviceNodes"`
		Mounts      []cdiMount `json:"mounts"`
	}
	type cdiDev struct {
		Name           string   `json:"name"`
		ContainerEdits cdiEdits `json:"containerEdits"`
	}
	cdiDevs := make([]cdiDev, 0, len(devs))
	for _, d := range devs {
		if !d.Healthy {
			continue
		}
		spec, err := s.AllocateSafe([]string{d.ID})
		if err != nil {
			continue
		}
		envList := make([]string, 0, len(spec.Env))
		keys := make([]string, 0, len(spec.Env))
		for k := range spec.Env {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			envList = append(envList, k+"="+spec.Env[k])
		}
		nodes := make([]devNode, 0, len(spec.Devices))
		for _, dn := range spec.Devices {
			nodes = append(nodes, devNode{Path: dn.HostPath, Type: "c", Permissions: dn.Permissions})
		}
		mounts := make([]cdiMount, 0, len(spec.Mounts))
		for _, m := range spec.Mounts {
			mounts = append(mounts, cdiMount{
				HostPath:      m.HostPath,
				ContainerPath: m.ContainerPath,
				Options:       []string{"ro", "nosuid", "nodev", "bind"},
			})
		}
		cdiDevs = append(cdiDevs, cdiDev{
			Name:           d.ID,
			ContainerEdits: cdiEdits{Env: envList, DeviceNodes: nodes, Mounts: mounts},
		})
	}
	doc := map[string]any{
		"cdiVersion": "0.6.0",
		"kind":       ResourceName,
		"devices":    cdiDevs,
	}
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(destPath), 0o755); err != nil {
		return err
	}
	tmp := destPath + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, destPath)
}

// Handler serves everything: the read-only views, /v1/allocate and /mutate-pods. It is for the
// root-only Unix socket.
func (s *Server) Handler() http.Handler {
	mux := s.readOnlyMux()
	mux.HandleFunc("/v1/allocate", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			DeviceIDs []string `json:"device_ids"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "invalid request body", http.StatusBadRequest)
			return
		}
		spec, err := s.AllocateSafe(req.DeviceIDs)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(spec)
	})
	mux.HandleFunc("/mutate-pods", s.HandleMutatePod)
	mux.HandleFunc("/validate-pods", s.HandleValidatePod)
	return mux
}

// MetricsHandler serves what may be read over the network without credentials: /healthz, /metrics,
// /ui and the JSON views. It cannot allocate or admit anything.
func (s *Server) MetricsHandler() http.Handler {
	return s.readOnlyMux()
}

// WebhookHandler serves the admission webhook and nothing else.
func (s *Server) WebhookHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		s.mu.RLock()
		loading := s.loading
		s.mu.RUnlock()
		if loading {
			http.Error(w, "loading the GPU reservations of the running pods", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
	})
	mux.HandleFunc("/mutate-pods", s.HandleMutatePod)
	mux.HandleFunc("/validate-pods", s.HandleValidatePod)
	return mux
}

func (s *Server) readOnlyMux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
	})
	mux.HandleFunc("/v1/devices", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"resource": ResourceName,
			"devices":  s.SnapshotDevices(),
		})
	})
	mux.HandleFunc("/v1/dra/resource-slice", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"deviceClass":   BuildDRADeviceClass(),
			"resourceSlice": s.BuildDRAResourceSlice(r.URL.Query().Get("node")),
		})
	})
	mux.HandleFunc("/v1/summary", func(w http.ResponseWriter, _ *http.Request) {
		gpus, pods := s.sched.Summary()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"gpus": gpus,
			"pods": pods,
		})
	})
	mux.HandleFunc("/ui", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(s.RenderDashboardHTML()))
	})
	mux.HandleFunc("/metrics", func(w http.ResponseWriter, _ *http.Request) {
		devs := s.SnapshotDevices()
		s.mu.RLock()
		denials := s.denials
		s.mu.RUnlock()
		var b strings.Builder
		b.WriteString("# TYPE open_vgpu_slice_mem_limit_bytes gauge\n")
		healthyByGPU := map[int]int{}
		for _, d := range devs {
			val := uint64(0)
			if d.Healthy {
				val = d.MemoryLimitMB * 1024 * 1024
				healthyByGPU[d.PhysicalIndex]++
			}
			fmt.Fprintf(&b, "open_vgpu_slice_mem_limit_bytes{slice=%q,gpu=%q} %d\n", d.ID, strconv.Itoa(d.PhysicalIndex), val)
		}
		b.WriteString("# TYPE open_vgpu_active_slices gauge\n")
		gpuIdxs := make([]int, 0, len(healthyByGPU))
		for g := range healthyByGPU {
			gpuIdxs = append(gpuIdxs, g)
		}
		sort.Ints(gpuIdxs)
		for _, g := range gpuIdxs {
			fmt.Fprintf(&b, "open_vgpu_active_slices{gpu=%q} %d\n", strconv.Itoa(g), healthyByGPU[g])
		}
		b.WriteString("# TYPE open_vgpu_oom_denied_total counter\n")
		fmt.Fprintf(&b, "open_vgpu_oom_denied_total %d\n", denials)
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		_, _ = w.Write([]byte(b.String()))
	})
	return mux
}

// ServeUnix runs the plugin HTTP/JSON API on a root-only Unix domain socket until ctx cancels.
func (s *Server) ServeUnix(ctx context.Context, sockPath string) error {
	if err := os.MkdirAll(filepath.Dir(sockPath), 0o755); err != nil {
		return err
	}
	_ = os.Remove(sockPath)
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		return err
	}
	_ = os.Chmod(sockPath, 0o600)
	srv := &http.Server{Handler: s.Handler(), ReadHeaderTimeout: 5 * time.Second}
	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
	}()
	err = srv.Serve(ln)
	if err == http.ErrServerClosed {
		return nil
	}
	return err
}
