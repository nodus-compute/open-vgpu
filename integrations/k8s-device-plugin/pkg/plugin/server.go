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

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	pluginapi "k8s.io/kubelet/pkg/apis/deviceplugin/v1beta1"
)

const (
	DefaultPluginSocket  = "/var/lib/kubelet/device-plugins/open-vgpu.sock"
	DefaultKubeletSocket = "/var/lib/kubelet/device-plugins/kubelet.sock"
)

// Server implements the Kubernetes Kubelet Device Plugin v1beta1 gRPC service
// alongside open-vgpu's production node runtime surface:
//   1. Kubelet Device Plugin v1beta1 gRPC registration & allocation
//   2. Atomic CDI v0.6.0 spec generation (/etc/cdi/open-vgpu.json)
//   3. Per-GPU health isolation (marking a single failed GPU unhealthy without taking down sibling GPUs)
//   4. Optional Unix-domain HTTP/JSON API + Prometheus /metrics endpoint
type Server struct {
	pluginapi.UnimplementedDevicePluginServer
	mu        sync.RWMutex
	allocator *Allocator
	health    map[int]bool // physical GPU index -> healthy
	denials   uint64
}

// NewServer constructs a Kubelet Device Plugin server backed by allocator with
// thread-safe per-GPU health and telemetry state.
func NewServer(allocator *Allocator) *Server {
	h := map[int]bool{}
	for _, d := range allocator.Devices() {
		h[d.PhysicalIndex] = true
	}
	return &Server{allocator: allocator, health: h}
}

// SetGPUHealth marks a single physical GPU healthy or unhealthy without taking down sibling GPUs.
func (s *Server) SetGPUHealth(gpuIndex int, healthy bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.health[gpuIndex] = healthy
}

// SnapshotDevices returns every virtual slice with live per-GPU health applied.
func (s *Server) SnapshotDevices() []VirtualDevice {
	s.mu.RLock()
	defer s.mu.RUnlock()
	base := s.allocator.Devices()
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
	for _, d := range s.allocator.Devices() {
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
	spec, err := s.allocator.Allocate(deviceIDs)
	if err != nil {
		s.mu.Lock()
		s.denials++
		s.mu.Unlock()
		return AllocationSpec{}, err
	}
	// Add HAMi-core drop-in env compatibility alongside native VGPU_* vars.
	if v, ok := spec.Env["VGPU_MEM_LIMIT_MB"]; ok && v != "" {
		spec.Env["CUDA_DEVICE_MEMORY_LIMIT"] = v + "m"
	}
	return spec, nil
}

func (s *Server) GetDevicePluginOptions(ctx context.Context, _ *pluginapi.Empty) (*pluginapi.DevicePluginOptions, error) {
	return &pluginapi.DevicePluginOptions{PreStartRequired: false}, nil
}

func (s *Server) ListAndWatch(_ *pluginapi.Empty, stream pluginapi.DevicePlugin_ListAndWatchServer) error {
	devs := s.SnapshotDevices()
	resp := &pluginapi.ListAndWatchResponse{
		Devices: make([]*pluginapi.Device, 0, len(devs)),
	}
	for _, d := range devs {
		health := pluginapi.Healthy
		if !d.Healthy {
			health = pluginapi.Unhealthy
		}
		resp.Devices = append(resp.Devices, &pluginapi.Device{
			ID:     d.ID,
			Health: health,
		})
	}
	if err := stream.Send(resp); err != nil {
		return err
	}
	<-stream.Context().Done()
	return nil
}

func (s *Server) Allocate(_ context.Context, req *pluginapi.AllocateRequest) (*pluginapi.AllocateResponse, error) {
	resp := &pluginapi.AllocateResponse{
		ContainerResponses: make([]*pluginapi.ContainerAllocateResponse, 0, len(req.ContainerRequests)),
	}
	for _, creq := range req.ContainerRequests {
		spec, err := s.AllocateSafe(creq.DevicesIDs)
		if err != nil {
			return nil, err
		}
		mounts := make([]*pluginapi.Mount, 0, len(spec.Mounts))
		for _, m := range spec.Mounts {
			mounts = append(mounts, &pluginapi.Mount{
				ContainerPath: m.ContainerPath,
				HostPath:      m.HostPath,
				ReadOnly:      m.ReadOnly,
			})
		}
		devices := make([]*pluginapi.DeviceSpec, 0, len(spec.Devices))
		for _, d := range spec.Devices {
			devices = append(devices, &pluginapi.DeviceSpec{
				ContainerPath: d.ContainerPath,
				HostPath:      d.HostPath,
				Permissions:   d.Permissions,
			})
		}
		resp.ContainerResponses = append(resp.ContainerResponses, &pluginapi.ContainerAllocateResponse{
			Envs:    spec.Env,
			Mounts:  mounts,
			Devices: devices,
		})
	}
	return resp, nil
}

func (s *Server) PreStartContainer(_ context.Context, _ *pluginapi.PreStartContainerRequest) (*pluginapi.PreStartContainerResponse, error) {
	return &pluginapi.PreStartContainerResponse{}, nil
}

func (s *Server) GetPreferredAllocation(_ context.Context, _ *pluginapi.PreferredAllocationRequest) (*pluginapi.PreferredAllocationResponse, error) {
	return &pluginapi.PreferredAllocationResponse{}, nil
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
			opts := []string{"ro", "nosuid", "nodev", "bind"}
			if !m.ReadOnly {
				opts = []string{"rw", "nosuid", "nodev", "bind"}
			}
			mounts = append(mounts, cdiMount{
				HostPath:      m.HostPath,
				ContainerPath: m.ContainerPath,
				Options:       opts,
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

// Handler serves /v1/devices, /v1/allocate, /healthz, and Prometheus /metrics.
func (s *Server) Handler() http.Handler {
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

// Register announces this device plugin endpoint to kubelet.
func Register(ctx context.Context, kubeletSocketPath, endpoint string) error {
	conn, err := grpc.NewClient(
		"passthrough:///unix",
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithContextDialer(func(dctx context.Context, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(dctx, "unix", kubeletSocketPath)
		}),
	)
	if err != nil {
		return fmt.Errorf("dial kubelet socket %s: %w", kubeletSocketPath, err)
	}
	defer conn.Close()

	regCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	client := pluginapi.NewRegistrationClient(conn)
	_, err = client.Register(regCtx, &pluginapi.RegisterRequest{
		Version:      pluginapi.Version,
		Endpoint:     endpoint,
		ResourceName: ResourceName,
	})
	if err != nil {
		return fmt.Errorf("register %s with kubelet: %w", ResourceName, err)
	}
	return nil
}

// ServeAndRegister starts the Device Plugin gRPC Unix socket server, registers
// with kubelet, automatically re-registers if kubelet restarts (removing our
// socket file), and blocks until ctx is canceled.
func (s *Server) ServeAndRegister(ctx context.Context, socketPath, kubeletSocketPath string) error {
	if socketPath == "" {
		socketPath = DefaultPluginSocket
	}
	if kubeletSocketPath == "" {
		kubeletSocketPath = DefaultKubeletSocket
	}

	startInstance := func() (*grpc.Server, net.Listener, error) {
		if err := os.MkdirAll(filepath.Dir(socketPath), 0o755); err != nil {
			return nil, nil, fmt.Errorf("mkdir %s: %w", filepath.Dir(socketPath), err)
		}
		_ = os.Remove(socketPath)
		lis, err := net.Listen("unix", socketPath)
		if err != nil {
			return nil, nil, fmt.Errorf("listen unix %s: %w", socketPath, err)
		}
		grpcSrv := grpc.NewServer()
		pluginapi.RegisterDevicePluginServer(grpcSrv, s)
		go func() {
			_ = grpcSrv.Serve(lis)
		}()
		// Wait briefly for socket to accept connections before registering.
		if err := Register(ctx, kubeletSocketPath, filepath.Base(socketPath)); err != nil {
			grpcSrv.Stop()
			_ = lis.Close()
			_ = os.Remove(socketPath)
			return nil, nil, err
		}
		return grpcSrv, lis, nil
	}

	grpcSrv, lis, err := startInstance()
	if err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return err
	}
	defer func() {
		grpcSrv.Stop()
		_ = lis.Close()
		_ = os.Remove(socketPath)
	}()

	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
			// Kubelet removes plugin sockets on restart; detect and re-register cleanly.
			if _, statErr := os.Stat(socketPath); os.IsNotExist(statErr) {
				grpcSrv.Stop()
				_ = lis.Close()
				newSrv, newLis, rerr := startInstance()
				if rerr != nil {
					continue
				}
				grpcSrv, lis = newSrv, newLis
			}
		}
	}
}
