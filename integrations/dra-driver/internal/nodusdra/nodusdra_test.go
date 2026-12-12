package nodusdra

import "testing"

func TestHeterogeneousPerDeviceQuotaAndLifecycle(t *testing.T) {
	// GPU 0: 8 GiB, GPU 1: 4 GiB
	const gib = uint64(1 << 30)
	mgr, err := NewManagerPerDevice([]uint64{8 * gib, 4 * gib}, "/run/nodus-pulse/dra.shm")
	if err != nil {
		t.Fatalf("NewManagerPerDevice: %v", err)
	}
	defer mgr.Close()

	// 6 GiB fits on GPU 0 (8 GiB cap)
	c0, err := mgr.Prepare("claim-0", "default", "pod-0", 0, 100, 6*gib, false)
	if err != nil {
		t.Fatalf("Prepare GPU 0 failed: %v", err)
	}
	if c0.PulseSHMName != "/run/nodus-pulse/dra.shm" {
		t.Fatalf("unexpected PulseSHMName: %q", c0.PulseSHMName)
	}

	// 6 GiB MUST be rejected on GPU 1 (4 GiB cap — heterogeneous capacity enforced!)
	if _, err := mgr.Prepare("claim-1-over", "default", "pod-1", 1, 100, 6*gib, true); err == nil {
		t.Fatal("expected heterogeneous quota rejection on GPU 1")
	}

	// 4 GiB fits on GPU 1
	if _, err := mgr.Prepare("claim-1", "default", "pod-1", 1, 100, 4*gib, true); err != nil {
		t.Fatalf("Prepare GPU 1 4 GiB failed: %v", err)
	}

	st, err := mgr.GetStats()
	if err != nil {
		t.Fatalf("GetStats: %v", err)
	}
	if st.ActiveClaims != 2 || st.ServingClaims != 1 || st.BestEffortClaims != 1 {
		t.Fatalf("unexpected stats: %+v", st)
	}
	if st.TotalQuotaBytes != 12*gib || st.UsedQuotaBytes != 10*gib {
		t.Fatalf("unexpected quota totals: %+v", st)
	}

	if err := mgr.Unprepare("claim-0"); err != nil {
		t.Fatalf("Unprepare claim-0: %v", err)
	}
	// Idempotent unprepare
	if err := mgr.Unprepare("claim-0"); err != nil {
		t.Fatalf("second Unprepare claim-0 should be idempotent: %v", err)
	}
	st2, _ := mgr.GetStats()
	if st2.UsedQuotaBytes != 4*gib {
		t.Fatalf("expected 4 GiB used after unprepare, got %d", st2.UsedQuotaBytes)
	}
}
