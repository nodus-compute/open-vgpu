package plugin

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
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

const (
	DefaultHTTPReadHeaderTimeout = 5 * time.Second
	DefaultHTTPReadTimeout       = 10 * time.Second
	DefaultHTTPWriteTimeout      = 10 * time.Second
	DefaultHTTPIdleTimeout       = 60 * time.Second
	DefaultHTTPMaxHeaderBytes    = 64 << 10
	maxAllocatePayloadBytes      = 1 << 20
)

// NewHardenedHTTPServer constructs an http.Server with explicit header, read, write, and idle bounds.
func NewHardenedHTTPServer(addr string, handler http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: DefaultHTTPReadHeaderTimeout,
		ReadTimeout:       DefaultHTTPReadTimeout,
		WriteTimeout:      DefaultHTTPWriteTimeout,
		IdleTimeout:       DefaultHTTPIdleTimeout,
		MaxHeaderBytes:    DefaultHTTPMaxHeaderBytes,
	}
}

func generateCSPNonce() string {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "ovgpu-fallback-nonce"
	}
	return base64.StdEncoding.EncodeToString(buf[:])
}

// Server exposes open-vgpu's production node runtime surface:
//   1. Atomic CDI v0.6.0 spec generation (/etc/cdi/open-vgpu.json) for containerd/Docker/K8s DRA
//   2. Per-GPU health isolation (marking a single failed GPU unhealthy without crashing the node plugin!)
//   3. Unix-domain socket HTTP/JSON API for Allocate & List (the kubelet gRPC API is KubeletPlugin)
//   4. Prometheus /metrics endpoint feeding deploy/grafana/open-vgpu-dashboard.json
type Server struct {
	mu            sync.RWMutex
	alloc         *Allocator
	sched         *Scheduler
	health        map[int]bool // physical GPU index -> healthy
	denials       uint64
	telemetrySeed string
	changed       chan struct{} // closed and replaced whenever a GPU changes health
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

// GPUHealthy reports the live health of one physical GPU.
func (s *Server) GPUHealthy(gpuIndex int) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.health[gpuIndex]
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

// PreferredSlices picks size slices out of available, always keeping mustInclude. It keeps the
// request on one GPU when it can: first the GPUs mustInclude already uses, then the GPU with the
// fewest free slices that still holds the rest, so emptier GPUs stay free for larger requests.
// When no single GPU has enough, it takes the GPUs with the most free slices first.
func (s *Server) PreferredSlices(available, mustInclude []string, size int) []string {
	gpuOf := map[string]int{}
	for _, d := range s.SnapshotDevices() {
		if d.Healthy {
			gpuOf[d.ID] = d.PhysicalIndex
		}
	}
	chosen := map[string]bool{}
	pinned := map[int]bool{} // GPUs the request is already on
	for _, id := range mustInclude {
		chosen[id] = true
		if g, ok := gpuOf[id]; ok {
			pinned[g] = true
		}
	}
	free := map[int][]string{}
	for _, id := range available {
		if g, ok := gpuOf[id]; ok && !chosen[id] {
			free[g] = append(free[g], id)
		}
	}
	gpus := make([]int, 0, len(free))
	for g := range free {
		sort.Strings(free[g])
		gpus = append(gpus, g)
	}
	need := size - len(chosen)
	fits := func(g int) bool { return len(free[g]) >= need }
	sort.Slice(gpus, func(i, j int) bool {
		a, b := gpus[i], gpus[j]
		if pinned[a] != pinned[b] {
			return pinned[a]
		}
		if fits(a) != fits(b) {
			return fits(a)
		}
		if len(free[a]) != len(free[b]) {
			if fits(a) {
				return len(free[a]) < len(free[b])
			}
			return len(free[a]) > len(free[b])
		}
		return a < b
	})
	for _, g := range gpus {
		for _, id := range free[g] {
			if need <= 0 {
				break
			}
			chosen[id] = true
			need--
		}
	}
	out := make([]string, 0, len(chosen))
	for id := range chosen {
		out = append(out, id)
	}
	sort.Strings(out)
	return out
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
	// Add HAMi-core global drop-in env compatibility on single-GPU allocations,
	// while multi-GPU allocations already set exact per-ordinal CUDA_DEVICE_MEMORY_LIMIT_<0..k-1>.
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
		r.Body = http.MaxBytesReader(w, r.Body, maxAllocatePayloadBytes)
		var req struct {
			DeviceIDs []string `json:"device_ids"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				http.Error(w, "allocate payload exceeds 1 MiB limit", http.StatusRequestEntityTooLarge)
				return
			}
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
	mux.HandleFunc("/v1/release", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
		var req struct {
			PodUID string `json:"pod_uid"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.PodUID) == "" {
			http.Error(w, "invalid request body", http.StatusBadRequest)
			return
		}
		released := false
		if s.sched != nil {
			released = s.sched.ReleasePod(strings.TrimSpace(req.PodUID))
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"released": released})
	})
	mux.HandleFunc("/v1/gang/schedule", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxAllocatePayloadBytes)
		var req struct {
			GangID    string          `json:"gang_id"`
			MinMember int             `json:"min_member"`
			Members   []PodGPURequest `json:"members"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				http.Error(w, "gang schedule payload exceeds 1 MiB limit", http.StatusRequestEntityTooLarge)
				return
			}
			http.Error(w, "invalid request body", http.StatusBadRequest)
			return
		}
		if s.sched == nil {
			http.Error(w, "scheduler unavailable", http.StatusServiceUnavailable)
			return
		}
		decs, err := s.sched.ScheduleGang(strings.TrimSpace(req.GangID), req.MinMember, req.Members)
		if err != nil {
			s.bumpDenials()
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"gang_id":   strings.TrimSpace(req.GangID),
			"decisions": decs,
		})
	})
	mux.HandleFunc("/mutate-pods", s.HandleMutatePod)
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
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok\n"))
	})
	mux.HandleFunc("/v1/gang/schedule", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxAllocatePayloadBytes)
		var req struct {
			GangID    string          `json:"gang_id"`
			MinMember int             `json:"min_member"`
			Members   []PodGPURequest `json:"members"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				http.Error(w, "gang schedule payload exceeds 1 MiB limit", http.StatusRequestEntityTooLarge)
				return
			}
			http.Error(w, "invalid request body", http.StatusBadRequest)
			return
		}
		if s.sched == nil {
			http.Error(w, "scheduler unavailable", http.StatusServiceUnavailable)
			return
		}
		decs, err := s.sched.ScheduleGang(strings.TrimSpace(req.GangID), req.MinMember, req.Members)
		if err != nil {
			s.bumpDenials()
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"gang_id":   strings.TrimSpace(req.GangID),
			"decisions": decs,
		})
	})
	mux.HandleFunc("/mutate-pods", s.HandleMutatePod)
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
		gpus, pods := s.schedulerSummarySafe()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"gpus":      gpus,
			"pods":      pods,
			"quotas":    s.quotaReportSafe(),
			"autoscale": s.autoscaleReportSafe(),
		})
	})
	mux.HandleFunc("/v1/quotas", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(s.quotaReportSafe())
	})
	mux.HandleFunc("/v1/autoscale", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(s.autoscaleReportSafe())
	})
	mux.HandleFunc("/v1/fleet-node", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(s.BuildFleetNodeSnapshot(r.URL.Query().Get("node")))
	})
	mux.HandleFunc("/ui", func(w http.ResponseWriter, _ *http.Request) {
		nonce := generateCSPNonce()
		w.Header().Set("Content-Security-Policy", fmt.Sprintf(
			"default-src 'self'; script-src 'self' 'nonce-%s'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
			nonce,
		))
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(s.RenderDashboardHTMLWithNonce(nonce)))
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
		b.WriteString("# TYPE open_vgpu_gpu_healthy gauge\n")
		for _, g := range s.alloc.PhysicalGPUs() {
			up := 0
			if s.GPUHealthy(g.Index) {
				up = 1
			}
			fmt.Fprintf(&b, "open_vgpu_gpu_healthy{gpu=%q,uuid=%q} %d\n", strconv.Itoa(g.Index), g.UUID, up)
		}
		b.WriteString("# TYPE open_vgpu_oom_denied_total counter\n")
		fmt.Fprintf(&b, "open_vgpu_oom_denied_total %d\n", denials)

		qRep := s.quotaReportSafe()
		aRep := s.autoscaleReportSafe()
		b.WriteString("# TYPE open_vgpu_team_reserved_memory_bytes gauge\n")
		for _, t := range qRep.Teams {
			fmt.Fprintf(&b, "open_vgpu_team_reserved_memory_bytes{team=%q} %d\n", t.Team, t.ReservedMemoryMB*1024*1024)
		}
		b.WriteString("# TYPE open_vgpu_team_borrowed_memory_bytes gauge\n")
		for _, t := range qRep.Teams {
			fmt.Fprintf(&b, "open_vgpu_team_borrowed_memory_bytes{team=%q} %d\n", t.Team, t.BorrowedMemoryMB*1024*1024)
		}
		b.WriteString("# TYPE open_vgpu_team_active_pods gauge\n")
		for _, t := range qRep.Teams {
			fmt.Fprintf(&b, "open_vgpu_team_active_pods{team=%q} %d\n", t.Team, t.ActivePods)
		}
		b.WriteString("# TYPE open_vgpu_team_hourly_cost_usd gauge\n")
		for _, t := range qRep.Teams {
			fmt.Fprintf(&b, "open_vgpu_team_hourly_cost_usd{team=%q} %.4f\n", t.Team, t.HourlyCloudComputeUSD)
		}
		b.WriteString("# TYPE open_vgpu_jains_fairness_index gauge\n")
		fmt.Fprintf(&b, "open_vgpu_jains_fairness_index %.4f\n", qRep.JainsFairnessIndex)
		b.WriteString("# TYPE open_vgpu_node_idle_seconds gauge\n")
		fmt.Fprintf(&b, "open_vgpu_node_idle_seconds %d\n", aRep.IdleSeconds)
		scaleReady := 0
		if aRep.ScaleToZeroReady {
			scaleReady = 1
		}
		consolidate := 0
		if aRep.ConsolidationCandidate {
			consolidate = 1
		}
		b.WriteString("# TYPE open_vgpu_node_scale_to_zero_ready gauge\n")
		fmt.Fprintf(&b, "open_vgpu_node_scale_to_zero_ready %d\n", scaleReady)
		b.WriteString("# TYPE open_vgpu_node_consolidation_candidate gauge\n")
		fmt.Fprintf(&b, "open_vgpu_node_consolidation_candidate %d\n", consolidate)
		b.WriteString("# TYPE open_vgpu_gpu_tier_monthly_usd gauge\n")
		pol := DefaultQuotaPolicy()
		if s.sched != nil {
			pol = s.sched.QuotaPolicySnapshot()
		}
		for _, g := range s.alloc.PhysicalGPUs() {
			tier := ClassifyGPUTier(g.Name, g.TotalMemoryMB)
			mo := NodusTierMonthlyUSD(tier, pol.Chargeback.InferenceGPUMonthlyUSD, pol.Chargeback.FrontierGPUMonthlyUSD)
			fmt.Fprintf(&b, "open_vgpu_gpu_tier_monthly_usd{gpu=%q,tier=%q} %.2f\n", strconv.Itoa(g.Index), string(tier), mo)
		}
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
	srv := NewHardenedHTTPServer("", s.Handler())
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
