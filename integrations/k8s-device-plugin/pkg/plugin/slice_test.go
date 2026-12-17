package plugin

import (
	"os"
	"strings"
	"testing"
)

func TestAllocatorSlicesAndSumsContiguousVRAMWithoutRDMA(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-h100-0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator failed: %v", err)
	}
	if len(alloc.Devices()) != 4 {
		t.Fatalf("expected 4 virtual devices, got %d", len(alloc.Devices()))
	}

	// Pod requesting 2 slices on GPU 0 gets 2 * 20224 = 40448 MiB cleanly!
	spec, err := alloc.Allocate([]string{"open-vgpu-gpu0-s00", "open-vgpu-gpu0-s01"})
	if err != nil {
		t.Fatalf("Allocate failed: %v", err)
	}
	if spec.Env["VGPU_MEM_LIMIT_MB"] != "40448" {
		t.Fatalf("expected summed 40448 MiB, got %q", spec.Env["VGPU_MEM_LIMIT_MB"])
	}
	if spec.Env["LD_PRELOAD"] != DefaultContainerShimPath {
		t.Fatalf("missing LD_PRELOAD shim injection: %+v", spec.Env)
	}
	if len(spec.Mounts) != 1 || !spec.Mounts[0].ReadOnly {
		t.Fatalf("expected single read-only shim mount, got %+v", spec.Mounts)
	}
	for _, d := range spec.Devices {
		if strings.Contains(d.HostPath, "infiniband") || strings.Contains(d.HostPath, "rdma") {
			t.Fatalf("RDMA device leaked into allocation: %+v", d)
		}
	}

	// Duplicate or unknown IDs must fail closed
	if _, err := alloc.Allocate([]string{"open-vgpu-gpu0-s00", "open-vgpu-gpu0-s00"}); err == nil {
		t.Fatal("expected duplicate device ID to fail")
	}
	if _, err := alloc.Allocate([]string{"open-vgpu-gpu9-s00"}); err == nil {
		t.Fatal("expected unknown device ID to fail")
	}
}

func TestAllocatorInjectsInterposeWhenConfigured(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-h100-0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
	}
	alloc, err := NewAllocator(gpus, Config{
		SlicesPerGPU: 4, ReserveHeadroomMB: 1024,
		UseInterpose: true, WorkloadClass: "best_effort",
	})
	if err != nil {
		t.Fatalf("NewAllocator failed: %v", err)
	}
	spec, err := alloc.Allocate([]string{"open-vgpu-gpu0-s00"})
	if err != nil {
		t.Fatalf("Allocate failed: %v", err)
	}
	if spec.Env["LD_PRELOAD"] != DefaultInterposeContainerPath {
		t.Fatalf("expected interpose LD_PRELOAD injection, got: %+v", spec.Env)
	}
	if spec.Env["NODUS_WORKLOAD_CLASS"] != "best_effort" {
		t.Fatalf("expected NODUS_WORKLOAD_CLASS=best_effort, got: %+v", spec.Env)
	}
	if spec.Env["NODUS_MEM_LIMIT_MB"] != "20224" {
		t.Fatalf("expected NODUS_MEM_LIMIT_MB=20224, got: %+v", spec.Env)
	}
	if len(spec.Mounts) != 1 || spec.Mounts[0].ContainerPath != DefaultInterposeContainerPath || !spec.Mounts[0].ReadOnly {
		t.Fatalf("expected single read-only libnodus_interpose.so mount, got: %+v", spec.Mounts)
	}
	for _, d := range spec.Devices {
		if strings.Contains(d.HostPath, "infiniband") || strings.Contains(d.HostPath, "rdma") {
			t.Fatalf("RDMA device leaked into interpose allocation: %+v", d)
		}
	}
}

func TestAllocatorMountsPluginsDirAndDevShmPulsePath(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-h100-0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
	}
	pluginsDir := t.TempDir()
	alloc, err := NewAllocator(gpus, Config{
		SlicesPerGPU:      4,
		ReserveHeadroomMB: 1024,
		UseInterpose:      true,
		PulseSHMPath:      "/dev/shm/nodus_pulse_dra",
		PluginsHostDir:    pluginsDir,
	})
	if err != nil {
		t.Fatalf("NewAllocator failed: %v", err)
	}
	spec, err := alloc.Allocate([]string{"open-vgpu-gpu0-s00"})
	if err != nil {
		t.Fatalf("Allocate failed: %v", err)
	}
	if spec.Env["NODUS_PULSE_SHM"] != "/dev/shm/nodus_pulse_dra" {
		t.Fatalf("expected NODUS_PULSE_SHM=/dev/shm/nodus_pulse_dra, got %+v", spec.Env)
	}
	if len(spec.Mounts) != 3 {
		t.Fatalf("expected 3 mounts (interpose + /dev/shm file + plugins dir), got %+v", spec.Mounts)
	}
	var sawPulse, sawPlugins bool
	for _, m := range spec.Mounts {
		if m.HostPath == "/dev/shm/nodus_pulse_dra" && m.ContainerPath == "/dev/shm/nodus_pulse_dra" && !m.ReadOnly {
			sawPulse = true
		}
		if m.HostPath == pluginsDir && m.ContainerPath == DefaultPluginsContainerDir && m.ReadOnly {
			sawPlugins = true
		}
	}
	if !sawPulse || !sawPlugins {
		t.Fatalf("expected pulse file and read-only plugins mounts, got %+v", spec.Mounts)
	}
}

func TestEnsurePulseSHMFileCreatesAndInitializes(t *testing.T) {
	dir := t.TempDir()
	p := dir + "/nodus_pulse_dra"
	if err := EnsurePulseSHMFile(p); err != nil {
		t.Fatalf("EnsurePulseSHMFile failed: %v", err)
	}
	info, err := os.Stat(p)
	if err != nil {
		t.Fatalf("stat pulse SHM: %v", err)
	}
	if info.Size() != 128 || info.Mode().Perm() != 0o666 {
		t.Fatalf("expected 128B 0666 SHM file, got size=%d mode=%04o", info.Size(), info.Mode().Perm())
	}
}
