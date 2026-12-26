// Package plugin implements the core open-vgpu Kubernetes Device Plugin allocator.
//
// Each physical NVIDIA GPU is partitioned into deterministic virtual GPU slices advertised
// under resource name `open-vgpu.ai/gpu`. On Allocate(), Kubelet receives:
//   - Read-only bind mount of libopenvgpu.so (zero CUDA SDK header dependencies)
//   - LD_PRELOAD + VGPU_MEM_LIMIT_MB + VGPU_NAME + CUDA_VISIBLE_DEVICES
//   - Strict GPU-only device nodes (/dev/nvidia<idx>, /dev/nvidiactl, /dev/nvidia-uvm) with ZERO RDMA/IB passthrough
package plugin

import (
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
)

const (
	ResourceName             = "open-vgpu.ai/gpu"
	DefaultHostShimPath      = "/opt/open-vgpu/lib/libopenvgpu.so"
	DefaultContainerShimPath = "/opt/open-vgpu/lib/libopenvgpu.so"
)

// PhysicalGPU describes one discovered NVIDIA GPU on a Kubernetes node.
type PhysicalGPU struct {
	Index         int
	UUID          string
	Name          string
	TotalMemoryMB uint64
	ComputeCap    string
	NUMANode      int
	NVLinkPeers   []int
}

// VirtualDevice is one fractional slice advertised to Kubelet via ListAndWatch.
type VirtualDevice struct {
	ID             string
	PhysicalIndex  int
	PhysicalUUID   string
	MemoryLimitMB  uint64
	Healthy        bool
}

// MountSpec mirrors Kubelet Device Plugin Mount response.
type MountSpec struct {
	ContainerPath string
	HostPath      string
	ReadOnly      bool
}

// DeviceNodeSpec mirrors Kubelet Device Plugin DeviceSpec response.
type DeviceNodeSpec struct {
	ContainerPath string
	HostPath      string
	Permissions   string
}

// AllocationSpec is the container mutation returned to Kubelet for one container request.
type AllocationSpec struct {
	Env     map[string]string
	Mounts  []MountSpec
	Devices []DeviceNodeSpec
}

// Config controls how physical GPUs on a node are sliced for Kubernetes pods.
type Config struct {
	SlicesPerGPU      int
	ReserveHeadroomMB uint64
	HostShimPath      string
}

// Allocator builds virtual device inventories and computes Kubelet Allocate() responses.
type Allocator struct {
	cfg     Config
	gpus    []PhysicalGPU
	devices map[string]VirtualDevice
	ordered []VirtualDevice
}

// NewAllocator partitions discovered physical GPUs into deterministic virtual devices.
func NewAllocator(gpus []PhysicalGPU, cfg Config) (*Allocator, error) {
	if len(gpus) == 0 {
		return nil, errors.New("at least one physical GPU is required")
	}
	if cfg.SlicesPerGPU < 1 || cfg.SlicesPerGPU > 16 {
		return nil, fmt.Errorf("slices_per_gpu must be in [1, 16], got %d", cfg.SlicesPerGPU)
	}
	if cfg.HostShimPath == "" {
		cfg.HostShimPath = DefaultHostShimPath
	}

	gpusCopy := make([]PhysicalGPU, len(gpus))
	copy(gpusCopy, gpus)
	a := &Allocator{
		cfg:     cfg,
		gpus:    gpusCopy,
		devices: make(map[string]VirtualDevice, len(gpus)*cfg.SlicesPerGPU),
	}
	for _, g := range gpus {
		if g.UUID == "" {
			return nil, fmt.Errorf("gpu %d has no UUID", g.Index)
		}
		if g.TotalMemoryMB <= cfg.ReserveHeadroomMB {
			return nil, fmt.Errorf("gpu %d total memory (%d MiB) must exceed reserve (%d MiB)", g.Index, g.TotalMemoryMB, cfg.ReserveHeadroomMB)
		}
		perSlice := (g.TotalMemoryMB - cfg.ReserveHeadroomMB) / uint64(cfg.SlicesPerGPU)
		if perSlice < 256 {
			return nil, fmt.Errorf("gpu %d per-slice memory (%d MiB) below 256 MiB minimum", g.Index, perSlice)
		}
		for s := 0; s < cfg.SlicesPerGPU; s++ {
			id := fmt.Sprintf("open-vgpu-gpu%d-s%02d", g.Index, s)
			vd := VirtualDevice{
				ID:            id,
				PhysicalIndex: g.Index,
				PhysicalUUID:  g.UUID,
				MemoryLimitMB: perSlice,
				Healthy:       true,
			}
			a.devices[id] = vd
			a.ordered = append(a.ordered, vd)
		}
	}
	return a, nil
}

// PhysicalGPUs returns a copy of the node's physical GPU inventory.
func (a *Allocator) PhysicalGPUs() []PhysicalGPU {
	out := make([]PhysicalGPU, len(a.gpus))
	copy(out, a.gpus)
	return out
}

// Config returns the allocator configuration.
func (a *Allocator) Config() Config {
	return a.cfg
}

// Devices returns the deterministic virtual device list for Kubelet ListAndWatch.
func (a *Allocator) Devices() []VirtualDevice {
	out := make([]VirtualDevice, len(a.ordered))
	copy(out, a.ordered)
	return out
}

// Allocate resolves requested virtual device IDs into container env, read-only shim mount,
// and GPU-only device nodes (never exposing /dev/infiniband or /dev/rdma*).
// Supports BOTH single-GPU slice aggregation AND multi-card heterogeneous partitioning
// (emitting per-container-ordinal CUDA_DEVICE_MEMORY_LIMIT_<0..k-1>).
func (a *Allocator) Allocate(deviceIDs []string) (AllocationSpec, error) {
	if len(deviceIDs) == 0 {
		return AllocationSpec{}, errors.New("allocate requires at least one virtual device ID")
	}
	memByGPU := map[int]uint64{}
	uuidByGPU := map[int]string{}
	seen := map[string]struct{}{}
	for _, id := range deviceIDs {
		if _, dup := seen[id]; dup {
			return AllocationSpec{}, fmt.Errorf("duplicate device ID %q", id)
		}
		seen[id] = struct{}{}
		vd, ok := a.devices[id]
		if !ok {
			return AllocationSpec{}, fmt.Errorf("unknown virtual device ID %q", id)
		}
		if !vd.Healthy {
			return AllocationSpec{}, fmt.Errorf("virtual device %q is unhealthy", id)
		}
		memByGPU[vd.PhysicalIndex] += vd.MemoryLimitMB
		uuidByGPU[vd.PhysicalIndex] = vd.PhysicalUUID
	}

	gpuIdxs := make([]int, 0, len(memByGPU))
	for idx := range memByGPU {
		gpuIdxs = append(gpuIdxs, idx)
	}
	sort.Ints(gpuIdxs)

	sortedIDs := append([]string(nil), deviceIDs...)
	sort.Strings(sortedIDs)
	name := strings.Join(sortedIDs, "+")

	visParts := make([]string, len(gpuIdxs))
	devNodes := make([]DeviceNodeSpec, 0, len(gpuIdxs)+3)
	for i, gpuIdx := range gpuIdxs {
		// CUDA numbers only the GPUs the container can open, so a host index can be wrong here.
		visParts[i] = uuidByGPU[gpuIdx]
		devNodes = append(devNodes, DeviceNodeSpec{
			HostPath:      fmt.Sprintf("/dev/nvidia%d", gpuIdx),
			ContainerPath: fmt.Sprintf("/dev/nvidia%d", gpuIdx),
			Permissions:   "rw",
		})
	}
	devNodes = append(devNodes,
		DeviceNodeSpec{HostPath: "/dev/nvidiactl", ContainerPath: "/dev/nvidiactl", Permissions: "rw"},
		DeviceNodeSpec{HostPath: "/dev/nvidia-uvm", ContainerPath: "/dev/nvidia-uvm", Permissions: "rw"},
		DeviceNodeSpec{HostPath: "/dev/nvidia-uvm-tools", ContainerPath: "/dev/nvidia-uvm-tools", Permissions: "rw"},
	)

	vis := strings.Join(visParts, ",")
	env := map[string]string{
		"LD_PRELOAD":             DefaultContainerShimPath,
		"VGPU_NAME":              name,
		"VGPU_SHARED":            "/dev/shm/open-vgpu-" + sortedIDs[0] + ".shm",
		"CUDA_VISIBLE_DEVICES":   vis,
		"NVIDIA_VISIBLE_DEVICES": vis,
	}
	if len(gpuIdxs) == 1 {
		totalMem := memByGPU[gpuIdxs[0]]
		env["VGPU_MEM_LIMIT_MB"] = strconv.FormatUint(totalMem, 10)
		env["CUDA_DEVICE_MEMORY_LIMIT_0"] = strconv.FormatUint(totalMem, 10) + "m"
	} else {
		// CUDA remaps CUDA_VISIBLE_DEVICES into container ordinals 0..k-1 in order.
		for ord, physIdx := range gpuIdxs {
			env[fmt.Sprintf("CUDA_DEVICE_MEMORY_LIMIT_%d", ord)] = strconv.FormatUint(memByGPU[physIdx], 10) + "m"
		}
	}

	return AllocationSpec{
		Env: env,
		Mounts: []MountSpec{
			{
				HostPath:      a.cfg.HostShimPath,
				ContainerPath: DefaultContainerShimPath,
				ReadOnly:      true,
			},
		},
		Devices: devNodes,
	}, nil
}
