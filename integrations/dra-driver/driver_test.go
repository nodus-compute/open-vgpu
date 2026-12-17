package main

import (
	"context"
	"os"
	"testing"

	resourceapi "k8s.io/api/resource/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/dynamic-resource-allocation/kubeletplugin"

	"github.com/nodus-compute/open-vgpu/integrations/dra-driver/internal/cdi"
	"github.com/nodus-compute/open-vgpu/integrations/dra-driver/internal/discovery"
	"github.com/nodus-compute/open-vgpu/integrations/dra-driver/internal/nodusdra"
)

func TestBuildVirtualDevicesValidation(t *testing.T) {
	gpus := []discovery.PhysicalGPU{{Index: 0, TotalMemoryMB: 8192}}
	if _, err := buildVirtualDevices(gpus, 0, 1024); err == nil {
		t.Fatal("expected slicesPerGPU=0 to return error, not divide-by-zero panic")
	}
	if _, err := buildVirtualDevices(gpus, 17, 1024); err == nil {
		t.Fatal("expected slicesPerGPU=17 to return error")
	}
	if _, err := buildVirtualDevices(nil, 2, 1024); err == nil {
		t.Fatal("expected empty GPU list to return error")
	}
}

func TestPrepareRollbackAndRestartRehydration(t *testing.T) {
	gpus := []discovery.PhysicalGPU{
		{Index: 0, UUID: "GPU-0", Name: "H100", TotalMemoryMB: 8192},
		{Index: 1, UUID: "GPU-1", Name: "L4", TotalMemoryMB: 4096},
	}
	devs, err := buildVirtualDevices(gpus, 2, 1024)
	if err != nil {
		t.Fatalf("buildVirtualDevices: %v", err)
	}
	byName := make(map[string]virtualDevice, len(devs))
	for _, d := range devs {
		byName[d.name] = d
	}

	caps := []uint64{(8192 - 1024) * 1024 * 1024, (4096 - 1024) * 1024 * 1024}
	mgr, err := nodusdra.NewManagerPerDevice(caps, "/run/nodus-pulse/dra.shm")
	if err != nil {
		t.Fatalf("NewManagerPerDevice: %v", err)
	}
	defer mgr.Close()

	cdiDir := t.TempDir()
	drv := &driver{mgr: mgr, cdiDir: cdiDir, hostPath: cdi.DefaultInterposeHostPath, byName: byName}

	// 1. Partial multi-request claim failure MUST roll back the first sub-request!
	partialClaim := &resourceapi.ResourceClaim{
		ObjectMeta: metav1.ObjectMeta{Name: "partial", Namespace: "default", UID: types.UID("uid-partial")},
		Status: resourceapi.ResourceClaimStatus{
			Allocation: &resourceapi.AllocationResult{
				Devices: resourceapi.DeviceAllocationResult{
					Results: []resourceapi.DeviceRequestAllocationResult{
						{Driver: driverName, Pool: poolName, Request: "req-ok", Device: "nodus-gpu0-s00"},
						{Driver: driverName, Pool: poolName, Request: "req-bad", Device: "nonexistent-device"},
					},
				},
			},
		},
	}
	resMap, err := drv.PrepareResourceClaims(context.Background(), []*resourceapi.ResourceClaim{partialClaim})
	if err != nil {
		t.Fatalf("PrepareResourceClaims unexpected top-level err: %v", err)
	}
	if resMap[partialClaim.UID].Err == nil {
		t.Fatal("expected partialClaim to fail")
	}
	st, _ := mgr.GetStats()
	if st.ActiveClaims != 0 || st.UsedQuotaBytes != 0 {
		t.Fatalf("partial claim leaked quota: %+v", st)
	}
	entries, _ := os.ReadDir(cdiDir)
	if len(entries) != 0 {
		t.Fatalf("partial claim leaked CDI files: %v", entries)
	}

	// 2. Valid claim prepares cleanly, then simulate driver restart & verify Rehydrate() restores quota!
	goodClaim := &resourceapi.ResourceClaim{
		ObjectMeta: metav1.ObjectMeta{Name: "good", Namespace: "default", UID: types.UID("uid-good")},
		Status: resourceapi.ResourceClaimStatus{
			Allocation: &resourceapi.AllocationResult{
				Devices: resourceapi.DeviceAllocationResult{
					Results: []resourceapi.DeviceRequestAllocationResult{
						{Driver: driverName, Pool: poolName, Request: "req-0", Device: "nodus-gpu0-s00"},
					},
				},
			},
		},
	}
	resMap2, err := drv.PrepareResourceClaims(context.Background(), []*resourceapi.ResourceClaim{goodClaim})
	if err != nil || resMap2[goodClaim.UID].Err != nil {
		t.Fatalf("goodClaim failed: err=%v res=%+v", err, resMap2[goodClaim.UID])
	}

	// Simulated restart with fresh nodusdra.Manager
	mgr2, err := nodusdra.NewManagerPerDevice(caps, "/run/nodus-pulse/dra.shm")
	if err != nil {
		t.Fatalf("NewManagerPerDevice (restart): %v", err)
	}
	defer mgr2.Close()
	drv2 := &driver{mgr: mgr2, cdiDir: cdiDir, hostPath: cdi.DefaultInterposeHostPath, byName: byName}
	rehydrated, err := drv2.Rehydrate()
	if err != nil || rehydrated != 1 {
		t.Fatalf("expected 1 rehydrated claim, got n=%d err=%v", rehydrated, err)
	}
	st2, _ := mgr2.GetStats()
	if st2.ActiveClaims != 1 || st2.UsedQuotaBytes != byName["nodus-gpu0-s00"].memLimitBytes {
		t.Fatalf("rehydrated stats mismatch: %+v", st2)
	}

	// Unprepare releases rehydrated claim & removes CDI file
	unprepMap, err := drv2.UnprepareResourceClaims(context.Background(), []kubeletplugin.NamespacedObject{
		{NamespacedName: types.NamespacedName{Namespace: "default", Name: "good"}, UID: goodClaim.UID},
	})
	if err != nil || unprepMap[goodClaim.UID] != nil {
		t.Fatalf("UnprepareResourceClaims failed: %v %+v", err, unprepMap)
	}
	st3, _ := mgr2.GetStats()
	if st3.ActiveClaims != 0 || st3.UsedQuotaBytes != 0 {
		t.Fatalf("expected 0 active claims after unprepare, got %+v", st3)
	}
}
