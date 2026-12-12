package cdi

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestWriteAndRemoveCDISpec(t *testing.T) {
	dir := t.TempDir()
	claimKey := "claim-uid-123/req-0"
	wantSafeName := Sanitize(claimKey)
	id, err := Write(dir, Spec{
		ClaimUID:      claimKey,
		DeviceIndex:   1,
		MemLimitBytes: 8 * 1024 * 1024 * 1024,
		WorkloadClass: "serving",
		PulseSHMName:  "/nodus_pulse_dra",
	})
	if err != nil {
		t.Fatalf("Write failed: %v", err)
	}
	if id != Kind+"="+wantSafeName {
		t.Fatalf("unexpected CDI device ID: %s (want suffix %s)", id, wantSafeName)
	}

	path := filepath.Join(dir, wantSafeName+".json")
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("expected CDI file at %s: %v", path, err)
	}
	entries, _ := os.ReadDir(dir)

	raw, err := os.ReadFile(filepath.Join(dir, entries[0].Name()))
	if err != nil {
		t.Fatalf("failed to read written CDI spec: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("invalid CDI JSON: %v", err)
	}
	if doc["cdiVersion"] != "0.6.0" {
		t.Fatalf("unexpected cdiVersion: %v", doc["cdiVersion"])
	}
	if doc["kind"] != Kind {
		t.Fatalf("unexpected kind: %v", doc["kind"])
	}
	devices := doc["devices"].([]any)
	if len(devices) != 1 {
		t.Fatalf("expected exactly 1 device, got %d", len(devices))
	}
	edits := devices[0].(map[string]any)["containerEdits"].(map[string]any)
	env := edits["env"].([]any)
	found := map[string]bool{}
	for _, e := range env {
		found[e.(string)] = true
	}
	for _, want := range []string{
		"LD_PRELOAD=" + containerInterposePath,
		"NODUS_MEM_LIMIT_MB=8192",
		"NODUS_WORKLOAD_CLASS=serving",
		"NODUS_PULSE_SHM=/nodus_pulse_dra",
		"CUDA_VISIBLE_DEVICES=1",
	} {
		if !found[want] {
			t.Fatalf("expected env entry %q, got %v", want, env)
		}
	}
	mounts := edits["mounts"].([]any)
	if len(mounts) != 1 {
		t.Fatalf("expected exactly 1 mount, got %d", len(mounts))
	}
	mount := mounts[0].(map[string]any)
	if mount["hostPath"] != DefaultInterposeHostPath {
		t.Fatalf("unexpected hostPath: %v", mount["hostPath"])
	}

	deviceNodes := edits["deviceNodes"].([]any)
	for _, dn := range deviceNodes {
		p := dn.(map[string]any)["path"].(string)
		if p == "/dev/nvidia1" {
			goto foundDevNode
		}
	}
	t.Fatalf("expected /dev/nvidia1 device node, got %v", deviceNodes)
foundDevNode:

	if err := Remove(dir, wantSafeName); err != nil {
		t.Fatalf("Remove failed: %v", err)
	}
	entries2, _ := os.ReadDir(dir)
	if len(entries2) != 0 {
		t.Fatalf("expected CDI spec removed, found %v", entries2)
	}

	// Idempotent: removing again must not error.
	if err := Remove(dir, wantSafeName); err != nil {
		t.Fatalf("second Remove should be a no-op, got: %v", err)
	}
}

func TestWriteMountsPluginsDirAndDevShmPulseFile(t *testing.T) {
	dir := t.TempDir()
	pluginsDir := t.TempDir()

	_, err := Write(dir, Spec{
		ClaimUID:       "claim-plugins/req-0",
		DeviceIndex:    0,
		MemLimitBytes:  4 * 1024 * 1024 * 1024,
		WorkloadClass:  "serving",
		PulseSHMName:   "/dev/shm/nodus_pulse_dra",
		PluginsHostDir: pluginsDir,
	})
	if err != nil {
		t.Fatalf("Write failed: %v", err)
	}

	raw, err := os.ReadFile(filepath.Join(dir, Sanitize("claim-plugins/req-0")+".json"))
	if err != nil {
		t.Fatalf("read CDI spec: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("unmarshal CDI spec: %v", err)
	}
	edits := doc["devices"].([]any)[0].(map[string]any)["containerEdits"].(map[string]any)
	mounts := edits["mounts"].([]any)
	if len(mounts) != 3 {
		t.Fatalf("expected 3 mounts (interpose + /dev/shm file + plugins dir), got %d: %v", len(mounts), mounts)
	}
	var sawPulseFile, sawPlugins bool
	for _, m := range mounts {
		mm := m.(map[string]any)
		if mm["hostPath"] == "/dev/shm/nodus_pulse_dra" && mm["containerPath"] == "/dev/shm/nodus_pulse_dra" {
			sawPulseFile = true
		}
		if mm["hostPath"] == pluginsDir && mm["containerPath"] == DefaultPluginsContainerDir {
			sawPlugins = true
		}
	}
	if !sawPulseFile {
		t.Fatalf("expected /dev/shm/nodus_pulse_dra file mount, got %v", mounts)
	}
	if !sawPlugins {
		t.Fatalf("expected plugins dir read-only mount, got %v", mounts)
	}
}

func TestEnsurePulseSHMFileCreatesAndPreserves(t *testing.T) {
	dir := t.TempDir()
	shmPath := filepath.Join(dir, "nodus_pulse_dra")

	if err := EnsurePulseSHMFile(shmPath); err != nil {
		t.Fatalf("EnsurePulseSHMFile failed: %v", err)
	}
	info, err := os.Stat(shmPath)
	if err != nil {
		t.Fatalf("stat pulse SHM: %v", err)
	}
	if info.Size() != 128 {
		t.Fatalf("expected 128-byte SHM file, got %d", info.Size())
	}
	if info.Mode().Perm() != 0o666 {
		t.Fatalf("expected mode 0666, got %04o", info.Mode().Perm())
	}
	raw, err := os.ReadFile(shmPath)
	if err != nil {
		t.Fatalf("read pulse SHM: %v", err)
	}
	if raw[0] != 2 || raw[8] != 0x50 || raw[9] != 0x43 || raw[10] != 0x44 || raw[11] != 0x4E || raw[12] != 2 {
		t.Fatalf("unexpected pulse SHM header bytes: %x", raw[:16])
	}

	// Pre-existing 0-byte file must also be initialized cleanly.
	zeroPath := filepath.Join(dir, "zero.shm")
	if err := os.WriteFile(zeroPath, nil, 0o600); err != nil {
		t.Fatalf("create 0-byte file: %v", err)
	}
	if err := EnsurePulseSHMFile(zeroPath); err != nil {
		t.Fatalf("EnsurePulseSHMFile on 0-byte file failed: %v", err)
	}
	zinfo, err := os.Stat(zeroPath)
	if err != nil || zinfo.Size() != 128 || zinfo.Mode().Perm() != 0o666 {
		t.Fatalf("expected 128B 0666 after 0-byte init, got size=%d mode=%v err=%v", zinfo.Size(), zinfo.Mode().Perm(), err)
	}
}
