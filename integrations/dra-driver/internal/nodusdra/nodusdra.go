// Package nodusdra is a thin cgo binding onto the Apache-2.0 open-core K8s
// DRA node-local claim manager and quota ledger implemented in
// runtime/include/nodus_dra.h (genuine reuse of the exact C11 library this
// repository ships and tests, not a reimplementation).
package nodusdra

/*
#cgo CFLAGS: -I${SRCDIR}/../../../../runtime/include
// Statically linked against libopen_vgpu.a (never the .so): this binary must
// not require a separately shipped runtime shared library at deploy time.
#cgo LDFLAGS: ${SRCDIR}/../../../../runtime/build/libopen_vgpu.a -lstdc++ -pthread -ldl -lrt
#include "nodus_dra.h"
#include <string.h>
#include <stdlib.h>
#include <stdio.h>

static nodus_dra_claim_spec_t make_claim_spec(const char *claim_uid, const char *ns, const char *name,
                                              uint32_t device_index, uint32_t compute_pct,
                                              uint64_t mem_limit_bytes, int best_effort) {
    nodus_dra_claim_spec_t spec;
    memset(&spec, 0, sizeof spec);
    snprintf(spec.claim_uid, sizeof spec.claim_uid, "%s", claim_uid);
    snprintf(spec.pod_namespace, sizeof spec.pod_namespace, "%s", ns);
    snprintf(spec.pod_name, sizeof spec.pod_name, "%s", name);
    spec.device_index = device_index;
    spec.compute_pct = compute_pct;
    spec.mem_limit_bytes = mem_limit_bytes;
    spec.workload_class = best_effort ? NODUS_DRA_CLASS_BEST_EFFORT : NODUS_DRA_CLASS_SERVING;
    return spec;
}
*/
import "C"

import (
	"fmt"
	"sync"
	"unsafe"
)

// Manager wraps one process-wide nodus_dra_driver_t: the node-local claim
// admission ledger and fail-closed per-device memory quota enforcement.
type Manager struct {
	mu  sync.Mutex
	drv C.nodus_dra_driver_t
}

// PreparedClaim mirrors nodus_dra_prepared_claim_t for Go callers.
type PreparedClaim struct {
	ClaimUID         string
	PulseSHMName     string
	CDIDeviceID      string
	DeviceIndex      uint32
	GrantedComputePct uint32
	MemLimitBytes    uint64
}

// NewManager creates the node-local claim manager for numDevices physical
// GPUs, each with memPerDeviceBytes of enforceable quota.
func NewManager(numDevices uint32, memPerDeviceBytes uint64, pulseSHMName string) (*Manager, error) {
	cname := C.CString(pulseSHMName)
	defer C.free(unsafe.Pointer(cname))
	var drv C.nodus_dra_driver_t
	rc := C.nodus_dra_create(C.uint32_t(numDevices), C.uint64_t(memPerDeviceBytes), cname, &drv)
	if rc != C.NODUS_OK {
		return nil, fmt.Errorf("nodus_dra_create failed: rc=%d", int(rc))
	}
	return &Manager{drv: drv}, nil
}

// NewManagerPerDevice creates the node-local claim manager with heterogeneous
// per-GPU memory capacities.
func NewManagerPerDevice(memPerDeviceBytes []uint64, pulseSHMName string) (*Manager, error) {
	if len(memPerDeviceBytes) == 0 {
		return nil, fmt.Errorf("nodus_dra_create_per_device requires at least one device")
	}
	cname := C.CString(pulseSHMName)
	defer C.free(unsafe.Pointer(cname))
	caps := make([]C.uint64_t, len(memPerDeviceBytes))
	for i, v := range memPerDeviceBytes {
		caps[i] = C.uint64_t(v)
	}
	var drv C.nodus_dra_driver_t
	rc := C.nodus_dra_create_per_device(C.uint32_t(len(caps)), &caps[0], cname, &drv)
	if rc != C.NODUS_OK {
		return nil, fmt.Errorf("nodus_dra_create_per_device failed: rc=%d", int(rc))
	}
	return &Manager{drv: drv}, nil
}

// Close releases the node-local claim manager.
func (m *Manager) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.drv != nil {
		C.nodus_dra_destroy(m.drv)
		m.drv = nil
	}
}

// Prepare admits a new claim against the fail-closed quota ledger. Returns
// the prepared claim (bound NodusPulse channel, CDI device ID) on success.
func (m *Manager) Prepare(claimUID, namespace, podName string, deviceIndex uint32,
	computePct uint32, memLimitBytes uint64, bestEffort bool) (*PreparedClaim, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	cUID := C.CString(claimUID)
	defer C.free(unsafe.Pointer(cUID))
	cNS := C.CString(namespace)
	defer C.free(unsafe.Pointer(cNS))
	cName := C.CString(podName)
	defer C.free(unsafe.Pointer(cName))

	beInt := C.int(0)
	if bestEffort {
		beInt = C.int(1)
	}
	spec := C.make_claim_spec(cUID, cNS, cName, C.uint32_t(deviceIndex), C.uint32_t(computePct),
		C.uint64_t(memLimitBytes), beInt)

	var prepared C.nodus_dra_prepared_claim_t
	rc := C.nodus_dra_prepare_claim(m.drv, &spec, &prepared)
	if rc != C.NODUS_OK {
		return nil, fmt.Errorf("nodus_dra_prepare_claim failed (quota or invalid claim): rc=%d", int(rc))
	}
	return &PreparedClaim{
		ClaimUID:          C.GoString(&prepared.claim_uid[0]),
		PulseSHMName:      C.GoString(&prepared.pulse_shm_name[0]),
		CDIDeviceID:       C.GoString(&prepared.cdi_device_id[0]),
		DeviceIndex:       uint32(prepared.device_index),
		GrantedComputePct: uint32(prepared.granted_compute_pct),
		MemLimitBytes:     uint64(prepared.mem_limit_bytes),
	}, nil
}

// Unprepare releases a previously prepared claim's quota. Idempotent: it is
// not an error to unprepare a claim that is no longer tracked (the kubelet
// may retry after a driver restart).
func (m *Manager) Unprepare(claimUID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cUID := C.CString(claimUID)
	defer C.free(unsafe.Pointer(cUID))
	rc := C.nodus_dra_unprepare_claim(m.drv, cUID)
	if rc != C.NODUS_OK && rc != C.NODUS_ERR_NOT_FOUND {
		return fmt.Errorf("nodus_dra_unprepare_claim failed: rc=%d", int(rc))
	}
	return nil
}

// Stats mirrors nodus_dra_node_stats_t.
type Stats struct {
	ActiveClaims      uint32
	ServingClaims     uint32
	BestEffortClaims  uint32
	TotalQuotaBytes   uint64
	UsedQuotaBytes    uint64
}

// GetStats returns the current node-local claim ledger statistics.
func (m *Manager) GetStats() (Stats, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var st C.nodus_dra_node_stats_t
	rc := C.nodus_dra_get_stats(m.drv, &st)
	if rc != C.NODUS_OK {
		return Stats{}, fmt.Errorf("nodus_dra_get_stats failed: rc=%d", int(rc))
	}
	return Stats{
		ActiveClaims:     uint32(st.active_claims),
		ServingClaims:    uint32(st.serving_claims),
		BestEffortClaims: uint32(st.best_effort_claims),
		TotalQuotaBytes:  uint64(st.total_quota_bytes),
		UsedQuotaBytes:   uint64(st.used_quota_bytes),
	}, nil
}
