package main

import (
	"testing"

	"github.com/nodus-compute/open-vgpu/integrations/dra-driver/internal/discovery"
)

func TestBuildVirtualDevicesSlicesAndRejectsUndersizedGPU(t *testing.T) {
	gpus := []discovery.PhysicalGPU{{Index: 0, UUID: "GPU-h100-0", Name: "NVIDIA H100 80GB HBM3", TotalMemoryMB: 81920}}
	devs, err := buildVirtualDevices(gpus, 4, 1024)
	if err != nil {
		t.Fatalf("buildVirtualDevices failed: %v", err)
	}
	if len(devs) != 4 {
		t.Fatalf("expected 4 virtual devices, got %d", len(devs))
	}
	wantPerSlice := uint64((81920 - 1024) / 4) * 1024 * 1024
	if devs[0].memLimitBytes != wantPerSlice {
		t.Fatalf("expected %d bytes per slice, got %d", wantPerSlice, devs[0].memLimitBytes)
	}
	if devs[0].name != "nodus-gpu0-s00" {
		t.Fatalf("unexpected device name: %s", devs[0].name)
	}

	if _, err := buildVirtualDevices(gpus, 1000, 1024); err == nil {
		t.Fatal("expected error for a per-slice size below the 256 MiB minimum")
	}
	if _, err := buildVirtualDevices([]discovery.PhysicalGPU{{Index: 0, TotalMemoryMB: 512}}, 1, 1024); err == nil {
		t.Fatal("expected error when reserve exceeds total GPU memory")
	}
}
