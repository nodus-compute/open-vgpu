package plugin

import (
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

func TestAllocatorInjectsReadOnlyKernelPulseBPFBridge(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-h100-0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920},
	}
	const bpfPulsePath = "/sys/fs/bpf/nodus/pulse_map"
	alloc, err := NewAllocator(gpus, Config{
		SlicesPerGPU:      4,
		ReserveHeadroomMB: 1024,
		PulseBPFMapPath:   bpfPulsePath,
		WorkloadClass:     "serving",
	})
	if err != nil {
		t.Fatalf("NewAllocator failed: %v", err)
	}

	spec, err := alloc.Allocate([]string{"open-vgpu-gpu0-s00"})
	if err != nil {
		t.Fatalf("Allocate failed: %v", err)
	}
	if spec.Env["NODUS_PULSE_SHM"] != bpfPulsePath {
		t.Fatalf("expected NODUS_PULSE_SHM=%q, got %q", bpfPulsePath, spec.Env["NODUS_PULSE_SHM"])
	}
	if spec.Env["NODUS_WORKLOAD_CLASS"] != "serving" {
		t.Fatalf("expected NODUS_WORKLOAD_CLASS=serving, got %q", spec.Env["NODUS_WORKLOAD_CLASS"])
	}
	foundBPFMount := false
	for _, m := range spec.Mounts {
		if m.HostPath == bpfPulsePath && m.ContainerPath == bpfPulsePath {
			if !m.ReadOnly {
				t.Fatalf("kernel BPF pulse map mount must be ReadOnly: %+v", m)
			}
			foundBPFMount = true
		}
	}
	if !foundBPFMount {
		t.Fatalf("expected read-only BPF pulse map mount in %+v", spec.Mounts)
	}
}
