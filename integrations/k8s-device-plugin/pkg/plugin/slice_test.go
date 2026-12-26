package plugin

import (
	"fmt"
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
	if spec.Env["VGPU_SHARED"] != "/dev/shm/open-vgpu-open-vgpu-gpu0-s00.shm" {
		t.Fatalf("processes in one container must share one cap, got VGPU_SHARED=%q", spec.Env["VGPU_SHARED"])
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

// UUIDs sort in the opposite order to the indexes, so sorting by UUID would fail these tests.
var uuidTestGPUs = []PhysicalGPU{
	{Index: 0, UUID: "GPU-c", TotalMemoryMB: 41984},
	{Index: 1, UUID: "GPU-b", TotalMemoryMB: 41984},
	{Index: 2, UUID: "GPU-a", TotalMemoryMB: 82944},
}

func checkVisibleGPUs(t *testing.T, spec AllocationSpec, uuids string, caps []string, nodes []string) {
	t.Helper()
	if spec.Env["CUDA_VISIBLE_DEVICES"] != uuids || spec.Env["NVIDIA_VISIBLE_DEVICES"] != uuids {
		t.Errorf("expected visible devices %q, got %+v", uuids, spec.Env)
	}
	for ord, want := range caps {
		if got := spec.Env[fmt.Sprintf("CUDA_DEVICE_MEMORY_LIMIT_%d", ord)]; got != want {
			t.Errorf("ordinal %d: expected cap %q, got %q", ord, want, got)
		}
	}
	if len(spec.Devices) != len(nodes)+3 {
		t.Fatalf("unexpected device nodes: %+v", spec.Devices)
	}
	for i, want := range nodes {
		if spec.Devices[i].HostPath != want {
			t.Errorf("expected device node %q, got %+v", want, spec.Devices[i])
		}
	}
}

func TestAllocateSelectsGPUsByUUID(t *testing.T) {
	alloc, err := NewAllocator(uuidTestGPUs, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	spec, err := alloc.Allocate([]string{"open-vgpu-gpu1-s00"})
	if err != nil {
		t.Fatalf("Allocate: %v", err)
	}
	checkVisibleGPUs(t, spec, "GPU-b", []string{"10240m"}, []string{"/dev/nvidia1"})

	spec, err = alloc.Allocate([]string{"open-vgpu-gpu2-s00", "open-vgpu-gpu1-s01", "open-vgpu-gpu1-s00", "open-vgpu-gpu1-s02"})
	if err != nil {
		t.Fatalf("Allocate: %v", err)
	}
	checkVisibleGPUs(t, spec, "GPU-b,GPU-a", []string{"30720m", "20480m"}, []string{"/dev/nvidia1", "/dev/nvidia2"})
}

func TestGPUWithoutUUIDIsRefused(t *testing.T) {
	gpus := []PhysicalGPU{{Index: 0, TotalMemoryMB: 81920}}
	if _, err := NewAllocator(gpus, Config{SlicesPerGPU: 4}); err == nil {
		t.Error("expected NewAllocator to refuse a GPU without a UUID")
	}
}
