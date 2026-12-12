// Package plugin implements the core open-vgpu Kubernetes Device Plugin allocator.
//
// Each physical NVIDIA GPU is partitioned into deterministic virtual GPU slices advertised
// under resource name `open-vgpu.ai/gpu`. On Allocate(), Kubelet receives:
//   - Read-only bind mount of libopenvgpu.so (zero CUDA SDK header dependencies)
//   - LD_PRELOAD + VGPU_MEM_LIMIT_MB + VGPU_NAME + CUDA_VISIBLE_DEVICES
//   - Strict GPU-only device nodes (/dev/nvidia<idx>, /dev/nvidiactl, /dev/nvidia-uvm) with ZERO RDMA/IB passthrough
package plugin

import (
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
)

const (
	ResourceName             = "open-vgpu.ai/gpu"
	DefaultHostShimPath      = "/opt/open-vgpu/lib/libopenvgpu.so"
	DefaultContainerShimPath = "/opt/open-vgpu/lib/libopenvgpu.so"

	// DefaultInterposeHostPath/DefaultInterposeContainerPath locate the
	// zero-code drop-in LD_PRELOAD adoption layer (libnodus_interpose.so),
	// which layers NodusLoom same-VA VMM overcommit and NodusPulse/NodusYield
	// colocation on top of the same hard VRAM cap libopenvgpu.so already
	// enforces, with zero changes to the workload's image or command.
	DefaultInterposeHostPath      = "/opt/open-vgpu/lib/libnodus_interpose.so"
	DefaultInterposeContainerPath = "/opt/open-vgpu/lib/libnodus_interpose.so"

	// DefaultPluginsHostDir/DefaultPluginsContainerDir locate optional
	// nodus_ext_v1 extension plugin DSOs staged on the node. When present on
	// the host, the directory is bind-mounted read-only into workload pods.
	DefaultPluginsHostDir      = "/var/lib/open-vgpu/plugins"
	DefaultPluginsContainerDir = "/var/lib/open-vgpu/plugins"

	pulseSHMSize    = 128
	pulseMagic      = uint32(0x4E444350) // "NDCP"
	pulseABIVersion = uint32(2)
)

// EnsurePulseSHMFile pre-creates and initializes the 128-byte NodusPulse SHM
// file (mode 0666, valid header) on startup so single-file OCI bind mounts
// (such as /dev/shm/nodus_pulse_dra) never fail with ENOENT or EISDIR.
func EnsurePulseSHMFile(pulsePath string) error {
	if pulsePath == "" {
		return nil
	}
	filePath := pulsePath
	if strings.HasPrefix(filePath, "/") && strings.Index(filePath[1:], "/") < 0 {
		filePath = "/dev/shm" + filePath
	}
	if err := os.MkdirAll(filepath.Dir(filePath), 0o755); err != nil {
		return fmt.Errorf("create pulse SHM parent dir: %w", err)
	}
	f, err := os.OpenFile(filePath, os.O_RDWR|os.O_CREATE, 0o666)
	if err != nil {
		return fmt.Errorf("open pulse SHM file %s: %w", filePath, err)
	}
	defer f.Close()
	if err := os.Chmod(filePath, 0o666); err != nil {
		return fmt.Errorf("chmod 0666 pulse SHM file %s: %w", filePath, err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		return fmt.Errorf("flock pulse SHM file %s: %w", filePath, err)
	}
	defer func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN) }()

	info, err := f.Stat()
	if err != nil {
		return fmt.Errorf("stat pulse SHM file %s: %w", filePath, err)
	}
	needsInit := info.Size() < pulseSHMSize
	if !needsInit {
		var hdr [16]byte
		if _, err := f.ReadAt(hdr[:], 0); err != nil {
			return fmt.Errorf("read pulse SHM header %s: %w", filePath, err)
		}
		if binary.LittleEndian.Uint32(hdr[8:12]) == 0 {
			needsInit = true
		}
	}
	if needsInit {
		var rec [pulseSHMSize]byte
		binary.LittleEndian.PutUint64(rec[0:8], 2)
		binary.LittleEndian.PutUint32(rec[8:12], pulseMagic)
		binary.LittleEndian.PutUint32(rec[12:16], pulseABIVersion)
		if err := f.Truncate(pulseSHMSize); err != nil {
			return fmt.Errorf("truncate pulse SHM file %s: %w", filePath, err)
		}
		if _, err := f.WriteAt(rec[:], 0); err != nil {
			return fmt.Errorf("write pulse SHM header %s: %w", filePath, err)
		}
		if err := f.Sync(); err != nil {
			return fmt.Errorf("sync pulse SHM file %s: %w", filePath, err)
		}
	}
	return nil
}

// PhysicalGPU describes one discovered NVIDIA GPU on a Kubernetes node.
type PhysicalGPU struct {
	Index         int
	UUID          string
	Name          string
	TotalMemoryMB uint64
}

// VirtualDevice is one fractional slice advertised to Kubelet via ListAndWatch.
type VirtualDevice struct {
	ID            string
	PhysicalIndex int
	PhysicalUUID  string
	MemoryLimitMB uint64
	Healthy       bool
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

	// UseInterpose switches pod injection from the memory-only libopenvgpu.so
	// shim to the full libnodus_interpose.so zero-code drop-in adoption
	// layer (NodusLoom overcommit + NodusPulse/NodusYield colocation on top
	// of the same hard VRAM cap). InterposeHostPath overrides its host path
	// when non-empty.
	UseInterpose      bool
	InterposeHostPath string
	// WorkloadClass selects NodusYield's 2-class colocation pacing:
	// "serving" (default, protected) or "best_effort" (yields to serving).
	WorkloadClass string
	// PulseSHMDir, when non-empty, bind-mounts a shared host tmpfs directory
	// (e.g. /run/nodus-pulse) into pods and sets NODUS_PULSE_SHM to a
	// per-GPU file-backed path inside it so co-located pods share NodusPulse.
	PulseSHMDir string
	// PulseSHMPath, when non-empty, overrides PulseSHMDir with an explicit
	// NodusPulse SHM path (e.g. /dev/shm/nodus_pulse_dra to align with POSIX
	// /nodus_pulse_dra). Paths under /dev/shm/ bind-mount only that file rw.
	PulseSHMPath string
	// PluginsHostDir, when non-empty and present on the host as a directory,
	// is bind-mounted read-only at /var/lib/open-vgpu/plugins inside pods.
	PluginsHostDir string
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

	if a.cfg.UseInterpose {
		hostPath := a.cfg.InterposeHostPath
		if hostPath == "" {
			hostPath = DefaultInterposeHostPath
		}
		workloadClass := a.cfg.WorkloadClass
		if workloadClass == "" {
			workloadClass = "serving"
		}
		envMap := map[string]string{
			"LD_PRELOAD":             DefaultInterposeContainerPath,
			"NODUS_INTERPOSE_ENABLE": "1",
			"NODUS_MEM_LIMIT_MB":     strconv.FormatUint(totalMem, 10),
			"NODUS_WORKLOAD_CLASS":   workloadClass,
			"CUDA_VISIBLE_DEVICES":   strconv.Itoa(gpuIdx),
			"NVIDIA_VISIBLE_DEVICES": strconv.Itoa(gpuIdx),
		}
		mounts := []MountSpec{
			{
				HostPath:      hostPath,
				ContainerPath: DefaultInterposeContainerPath,
				ReadOnly:      true,
			},
		}
		if a.cfg.PulseSHMPath != "" {
			envMap["NODUS_PULSE_SHM"] = a.cfg.PulseSHMPath
			if strings.HasPrefix(a.cfg.PulseSHMPath, "/dev/shm/") && len(a.cfg.PulseSHMPath) > len("/dev/shm/") {
				mounts = append(mounts, MountSpec{
					HostPath:      a.cfg.PulseSHMPath,
					ContainerPath: a.cfg.PulseSHMPath,
					ReadOnly:      false,
				})
			} else if strings.HasPrefix(a.cfg.PulseSHMPath, "/") && strings.Index(a.cfg.PulseSHMPath[1:], "/") >= 0 {
				pulseDir := filepath.Dir(a.cfg.PulseSHMPath)
				mounts = append(mounts, MountSpec{
					HostPath:      pulseDir,
					ContainerPath: pulseDir,
					ReadOnly:      false,
				})
			}
		} else if a.cfg.PulseSHMDir != "" {
			envMap["NODUS_PULSE_SHM"] = fmt.Sprintf("%s/gpu%d.shm", strings.TrimRight(a.cfg.PulseSHMDir, "/"), gpuIdx)
			mounts = append(mounts, MountSpec{
				HostPath:      a.cfg.PulseSHMDir,
				ContainerPath: a.cfg.PulseSHMDir,
				ReadOnly:      false,
			})
		}
		if a.cfg.PluginsHostDir != "" {
			if info, err := os.Stat(a.cfg.PluginsHostDir); err == nil && info.IsDir() {
				mounts = append(mounts, MountSpec{
					HostPath:      a.cfg.PluginsHostDir,
					ContainerPath: DefaultPluginsContainerDir,
					ReadOnly:      true,
				})
			}
		}
		return AllocationSpec{
			Env:    envMap,
			Mounts: mounts,
			Devices: []DeviceNodeSpec{
				{HostPath: fmt.Sprintf("/dev/nvidia%d", gpuIdx), ContainerPath: fmt.Sprintf("/dev/nvidia%d", gpuIdx), Permissions: "rw"},
				{HostPath: "/dev/nvidiactl", ContainerPath: "/dev/nvidiactl", Permissions: "rw"},
				{HostPath: "/dev/nvidia-uvm", ContainerPath: "/dev/nvidia-uvm", Permissions: "rw"},
				{HostPath: "/dev/nvidia-uvm-tools", ContainerPath: "/dev/nvidia-uvm-tools", Permissions: "rw"},
			},
		}, nil
	}

	return AllocationSpec{
		Env: map[string]string{
			"LD_PRELOAD":             DefaultContainerShimPath,
			"VGPU_MEM_LIMIT_MB":      strconv.FormatUint(totalMem, 10),
			"VGPU_NAME":              strings.Join(sortedIDs, "+"),
			"CUDA_VISIBLE_DEVICES":   strconv.Itoa(gpuIdx),
			"NVIDIA_VISIBLE_DEVICES": strconv.Itoa(gpuIdx),
		},
		Mounts: []MountSpec{
			{
				HostPath:      a.cfg.HostShimPath,
				ContainerPath: DefaultContainerShimPath,
				ReadOnly:      true,
			},
		},
		Devices: []DeviceNodeSpec{
			{HostPath: fmt.Sprintf("/dev/nvidia%d", gpuIdx), ContainerPath: fmt.Sprintf("/dev/nvidia%d", gpuIdx), Permissions: "rw"},
			{HostPath: "/dev/nvidiactl", ContainerPath: "/dev/nvidiactl", Permissions: "rw"},
			{HostPath: "/dev/nvidia-uvm", ContainerPath: "/dev/nvidia-uvm", Permissions: "rw"},
			{HostPath: "/dev/nvidia-uvm-tools", ContainerPath: "/dev/nvidia-uvm-tools", Permissions: "rw"},
		},
	}, nil
}
