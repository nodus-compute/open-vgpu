// Package cdi generates per-claim Container Device Interface (CDI) spec
// files that inject libnodus_interpose.so (the zero-code drop-in adoption
// layer) plus its full NodusBind/NodusLoom/NodusPulse/NodusYield runtime
// env-var contract into annotated or GPU-requesting pods, with zero
// modification to the pod's own image or command.
package cdi

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

const (
	// Kind is the CDI vendor/class this driver's devices are registered under.
	Kind = "gpu.nodus.io/claim"

	// DefaultInterposeHostPath is the default host location of the prebuilt
	// libnodus_interpose.so, matching the DaemonSet's hostPath mount and the
	// Helm chart's default values.
	DefaultInterposeHostPath = "/opt/open-vgpu/lib/libnodus_interpose.so"
	containerInterposePath   = "/opt/open-vgpu/lib/libnodus_interpose.so"
)

// Spec describes the NodusBind runtime configuration for one prepared claim.
type Spec struct {
	ClaimUID      string
	DeviceIndex   uint32
	MemLimitBytes uint64
	WorkloadClass string // "serving" | "best_effort"
	PulseSHMName  string
	InterposeHostPath string
}

// Write renders and atomically writes the CDI spec JSON for one claim to
// dir/<claim-uid>.json, returning the CDI device ID to hand back to the
// kubelet via kubeletplugin.Device.CDIDeviceIDs.
func Write(dir string, spec Spec) (cdiDeviceID string, err error) {
	hostPath := spec.InterposeHostPath
	if hostPath == "" {
		hostPath = DefaultInterposeHostPath
	}
	env := []string{
		"LD_PRELOAD=" + containerInterposePath,
		"NODUS_INTERPOSE_ENABLE=1",
		fmt.Sprintf("NODUS_MEM_LIMIT_MB=%d", spec.MemLimitBytes/(1024*1024)),
		"NODUS_WORKLOAD_CLASS=" + spec.WorkloadClass,
		fmt.Sprintf("CUDA_VISIBLE_DEVICES=%d", spec.DeviceIndex),
		fmt.Sprintf("NVIDIA_VISIBLE_DEVICES=%d", spec.DeviceIndex),
	}
	if spec.PulseSHMName != "" {
		env = append(env, "NODUS_PULSE_SHM="+spec.PulseSHMName)
	}

	// CDI device names and filesystem paths must not contain "/": claim keys
	// built as "<claim UID>/<request name>" are sanitized to a single safe
	// token, consistently in both the filename and the CDI device name, so
	// UnprepareResourceClaims's directory sweep can reconstruct the exact
	// key it needs to release.
	safeName := sanitize(spec.ClaimUID)

	document := map[string]any{
		"cdiVersion": "0.6.0",
		"kind":       Kind,
		"devices": []map[string]any{
			{
				"name": safeName,
				"containerEdits": map[string]any{
					"env": env,
					"deviceNodes": []map[string]any{
						{"path": fmt.Sprintf("/dev/nvidia%d", spec.DeviceIndex), "type": "c", "permissions": "rw"},
						{"path": "/dev/nvidiactl", "type": "c", "permissions": "rw"},
						{"path": "/dev/nvidia-uvm", "type": "c", "permissions": "rw"},
					},
					"mounts": []map[string]any{
						{
							"hostPath":      hostPath,
							"containerPath": containerInterposePath,
							"options":       []string{"ro", "nosuid", "nodev", "bind"},
						},
					},
				},
			},
		},
	}

	data, err := json.MarshalIndent(document, "", "  ")
	if err != nil {
		return "", fmt.Errorf("marshal CDI spec: %w", err)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("create CDI directory: %w", err)
	}
	// CDI device IDs must not be reused across claims to avoid container
	// runtime CDI spec cache false-hits; the claim UID already guarantees
	// that, and the filename matches it 1:1 for easy removal on unprepare.
	path := filepath.Join(dir, safeName+".json")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(data, '\n'), 0o644); err != nil {
		return "", fmt.Errorf("write CDI spec: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		return "", fmt.Errorf("finalize CDI spec: %w", err)
	}
	return Kind + "=" + safeName, nil
}

// Sanitize maps a claim key ("<claim UID>/<request name>") to a filesystem-
// and CDI-name-safe token. The mapping only needs to be stable and
// collision-free for keys this driver itself generates, not reversible.
// Exported so callers (main.go's UnprepareResourceClaims) can reconstruct
// the exact filename prefix for a given claim UID.
func Sanitize(claimKey string) string { return sanitize(claimKey) }

func sanitize(claimKey string) string {
	out := make([]rune, 0, len(claimKey))
	for _, r := range claimKey {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '.':
			out = append(out, r)
		default:
			out = append(out, '_')
		}
	}
	return string(out)
}

// Remove deletes the CDI spec file for a claim, if present. Not an error if
// already absent (unprepare must be idempotent).
func Remove(dir, claimUID string) error {
	path := filepath.Join(dir, claimUID+".json")
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("remove CDI spec: %w", err)
	}
	return nil
}
