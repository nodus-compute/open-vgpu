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
	// PulseBPFMapPath optionally mounts a kernel-owned read-only NodusPulse BPF map
	// (e.g. /sys/fs/bpf/nodus/pulse_map) into the container and sets NODUS_PULSE_SHM.
	PulseBPFMapPath   string
	// WorkloadClass optionally labels the container workload class ("serving" or "best_effort").
	WorkloadClass     string
}

// Allocator builds virtual device inventories and computes Kubelet Allocate() responses.
type Allocator struct {
	cfg     Config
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

	a := &Allocator{
		cfg:     cfg,
		devices: make(map[string]VirtualDevice, len(gpus)*cfg.SlicesPerGPU),
	}
	for _, g := range gpus {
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

// Devices returns the deterministic virtual device list for Kubelet ListAndWatch.
func (a *Allocator) Devices() []VirtualDevice {
	out := make([]VirtualDevice, len(a.ordered))
	copy(out, a.ordered)
	return out
}

// Allocate resolves requested virtual device IDs into container env, read-only shim mount,
// and GPU-only device nodes (never exposing /dev/infiniband or /dev/rdma).
// Multiple slices on the same physical GPU are summed into one larger VRAM budget cleanly!
func (a *Allocator) Allocate(deviceIDs []string) (AllocationSpec, error) {
	if len(deviceIDs) == 0 {
		return AllocationSpec{}, errors.New("allocate requires at least one virtual device ID")
	}
	var totalMem uint64
	gpuSet := map[int]struct{}{}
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
		totalMem += vd.MemoryLimitMB
		gpuSet[vd.PhysicalIndex] = struct{}{}
	}
	if len(gpuSet) > 1 {
		return AllocationSpec{}, errors.New("single container slice allocation cannot span multiple physical GPUs with heterogeneous VRAM caps")
	}

	var gpuIdx int
	for idx := range gpuSet {
		gpuIdx = idx
	}
	sortedIDs := append([]string(nil), deviceIDs...)
	sort.Strings(sortedIDs)

	env := map[string]string{
		"LD_PRELOAD":             DefaultContainerShimPath,
		"VGPU_MEM_LIMIT_MB":      strconv.FormatUint(totalMem, 10),
		"VGPU_NAME":              strings.Join(sortedIDs, "+"),
		"CUDA_VISIBLE_DEVICES":   strconv.Itoa(gpuIdx),
		"NVIDIA_VISIBLE_DEVICES": strconv.Itoa(gpuIdx),
	}
	mounts := []MountSpec{
		{
			HostPath:      a.cfg.HostShimPath,
			ContainerPath: DefaultContainerShimPath,
			ReadOnly:      true,
		},
	}
	if a.cfg.PulseBPFMapPath != "" {
		env["NODUS_PULSE_SHM"] = a.cfg.PulseBPFMapPath
		mounts = append(mounts, MountSpec{
			HostPath:      a.cfg.PulseBPFMapPath,
			ContainerPath: a.cfg.PulseBPFMapPath,
			ReadOnly:      true,
		})
	}
	if a.cfg.WorkloadClass != "" {
		env["NODUS_WORKLOAD_CLASS"] = a.cfg.WorkloadClass
	}

	return AllocationSpec{
		Env:    env,
		Mounts: mounts,
		Devices: []DeviceNodeSpec{
			{HostPath: fmt.Sprintf("/dev/nvidia%d", gpuIdx), ContainerPath: fmt.Sprintf("/dev/nvidia%d", gpuIdx), Permissions: "rw"},
			{HostPath: "/dev/nvidiactl", ContainerPath: "/dev/nvidiactl", Permissions: "rw"},
			{HostPath: "/dev/nvidia-uvm", ContainerPath: "/dev/nvidia-uvm", Permissions: "rw"},
			{HostPath: "/dev/nvidia-uvm-tools", ContainerPath: "/dev/nvidia-uvm-tools", Permissions: "rw"},
		},
	}, nil
}
