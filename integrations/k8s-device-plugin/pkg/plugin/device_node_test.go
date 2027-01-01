package plugin

import (
	"os"
	"path/filepath"
	"testing"
)

// /dev/nvidia<N> is numbered by the driver's device minor, not by the nvidia-smi index.
func TestDeviceNodeFollowsTheDriverMinor(t *testing.T) {
	dir := t.TempDir()
	write := func(bus, body string) {
		if err := os.MkdirAll(filepath.Join(dir, bus), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, bus, "information"), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// The layout the NVIDIA driver writes, with the two GPUs' minors swapped against their bus order.
	write("0000:3b:00.0", "Model: \t\t Tesla T4\nIRQ:   \t\t 105\nGPU UUID: \t GPU-aaaa\nVideo BIOS: \t 90.04.38.00.03\nBus Type: \t PCIe\nDevice Minor: \t 1\nGPU Excluded:\t No\n")
	write("0000:af:00.0", "Model: \t\t Tesla T4\nGPU UUID: \t GPU-bbbb\nDevice Minor: \t 0\n")
	write("0000:d8:00.0", "Model: \t\t Tesla T4\nGPU UUID: \t GPU-cccc\nDevice Minor: \t ?\n") // unreadable: left out
	minors := ReadDeviceMinors(dir)
	if len(minors) != 2 || minors["GPU-aaaa"] != 1 || minors["GPU-bbbb"] != 0 {
		t.Fatalf("unexpected minors: %v", minors)
	}
	if got := ReadDeviceMinors(filepath.Join(dir, "missing")); len(got) != 0 {
		t.Fatalf("a missing directory must give no minors, got %v", got)
	}

	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-aaaa", TotalMemoryMB: 24576, DevicePath: "/dev/nvidia1"},
		{Index: 1, UUID: "GPU-bbbb", TotalMemoryMB: 24576, DevicePath: "/dev/nvidia0"},
		{Index: 2, UUID: "GPU-cccc", TotalMemoryMB: 24576}, // no minor known: the index
	}
	alloc, err := NewAllocator(gpus, Config{SlicesPerGPU: 1})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	for id, want := range map[string]string{
		"open-vgpu-gpu0-s00": "/dev/nvidia1", "open-vgpu-gpu1-s00": "/dev/nvidia0", "open-vgpu-gpu2-s00": "/dev/nvidia2",
	} {
		spec, err := alloc.Allocate([]string{id})
		if err != nil || spec.Devices[0].HostPath != want || spec.Devices[0].ContainerPath != want {
			t.Fatalf("%s: expected %s, got %+v (%v)", id, want, spec.Devices, err)
		}
	}
	sched, _ := NewScheduler(gpus, 0, DefaultHostShimPath)
	dec, err := sched.SchedulePod(PodGPURequest{PodUID: "p", Count: 1, MemoryMBPerGPU: 1024, ComputePctPerGPU: 100,
		UseGPUUUIDs: map[string]bool{"GPU-aaaa": true}})
	if err != nil || dec.Spec.Devices[0].HostPath != "/dev/nvidia1" {
		t.Fatalf("scheduler: expected /dev/nvidia1, got %+v (%v)", dec.Spec.Devices, err)
	}
}

// A pod placed on the second GPU sees only that GPU, numbered 0 by CUDA, so the
// host index 1 would select nothing.
func TestSchedulerSelectsGPUsByUUID(t *testing.T) {
	gpus := []PhysicalGPU{
		{Index: 0, UUID: "GPU-aaaa", TotalMemoryMB: 24576},
		{Index: 1, UUID: "GPU-bbbb", TotalMemoryMB: 24576},
	}
	sched, err := NewScheduler(gpus, 0, DefaultHostShimPath)
	if err != nil {
		t.Fatal(err)
	}
	dec, err := sched.SchedulePod(PodGPURequest{PodUID: "p", Count: 1, MemoryMBPerGPU: 1024, ComputePctPerGPU: 100,
		UseGPUUUIDs: map[string]bool{"GPU-bbbb": true}})
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"CUDA_VISIBLE_DEVICES", "NVIDIA_VISIBLE_DEVICES"} {
		if dec.Spec.Env[key] != "GPU-bbbb" {
			t.Fatalf("%s = %q, want GPU-bbbb", key, dec.Spec.Env[key])
		}
	}
}

// Output shape taken from a 2x Tesla T4 host whose device nodes are /dev/nvidia6 and /dev/nvidia7.
func TestParseSMIMinors(t *testing.T) {
	out := `
==============NVSMI LOG==============

Driver Version                            : 570.86.15

Attached GPUs                             : 3
GPU 00000000:F4:00.0
    Product Name                          : Tesla T4
    GPU UUID                              : GPU-4c37b321-a12d-1815-db95-6efd2358ba0c
    Minor Number                          : 6
    GPU Part Number                       : 900-2G183-0000-001
        Bus Id                            : 00000000:F4:00.0

GPU 00000000:F5:00.0
    Minor Number                          : 7
    GPU UUID                              : GPU-5ccb3bb9-207f-ed71-527e-38083b47122d

GPU 00000000:F6:00.0
    GPU UUID                              : GPU-no-minor
    Minor Number                          : N/A
`
	got := ParseSMIMinors(out)
	want := map[string]int{
		"GPU-4c37b321-a12d-1815-db95-6efd2358ba0c": 6,
		"GPU-5ccb3bb9-207f-ed71-527e-38083b47122d": 7,
	}
	if len(got) != len(want) {
		t.Fatalf("ParseSMIMinors = %v, want %v", got, want)
	}
	for uuid, minor := range want {
		if got[uuid] != minor {
			t.Errorf("minor of %s = %d, want %d", uuid, got[uuid], minor)
		}
	}
	if len(ParseSMIMinors("No devices were found\n")) != 0 {
		t.Error("output without GPUs must give no minors")
	}
}
