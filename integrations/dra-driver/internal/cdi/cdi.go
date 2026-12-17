// Package cdi generates per-claim Container Device Interface (CDI) spec
// files that inject libnodus_interpose.so (the zero-code drop-in adoption
// layer) plus its full NodusBind/NodusLoom/NodusPulse/NodusYield runtime
// env-var contract into annotated or GPU-requesting pods, with zero
// modification to the pod's own image or command.
package cdi

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

const (
	// Kind is the CDI vendor/class this driver's devices are registered under.
	Kind = "gpu.nodus.io/claim"

	// DefaultInterposeHostPath is the default host location of the prebuilt
	// libnodus_interpose.so, matching the DaemonSet's hostPath mount and the
	// Helm chart's default values.
	DefaultInterposeHostPath = "/opt/open-vgpu/lib/libnodus_interpose.so"
	containerInterposePath   = "/opt/open-vgpu/lib/libnodus_interpose.so"

	// DefaultPluginsHostDir/DefaultPluginsContainerDir locate optional
	// nodus_ext_v1 extension plugin DSOs staged on the node. When present on
	// the host, the directory is bind-mounted read-only into workload pods.
	DefaultPluginsHostDir      = "/var/lib/open-vgpu/plugins"
	DefaultPluginsContainerDir = "/var/lib/open-vgpu/plugins"

	pulseSHMSize    = 128
	pulseMagic      = uint32(0x4E444350) // "NDCP"
	pulseABIVersion = uint32(2)
)

// EnsurePulseSHMFile pre-creates and initializes the 128-byte NodusPulse SHM
// file (mode 0666, valid header) on startup so single-file OCI/CDI bind mounts
// (such as /dev/shm/nodus_pulse_dra) never fail with ENOENT or EISDIR.
// Existing live SHM files with valid magic are preserved without clobbering.
func EnsurePulseSHMFile(pulsePath string) error {
	if pulsePath == "" {
		return nil
	}
	filePath := pulsePath
	if strings.HasPrefix(filePath, "/") && strings.Index(filePath[1:], "/") < 0 {
		// Single-segment POSIX shm_open name (e.g. "/nodus_pulse_dra") -> /dev/shm/<name>
		filePath = "/dev/shm" + filePath
	}
	if err := os.MkdirAll(filepath.Dir(filePath), 0o755); err != nil {
		return fmt.Errorf("create pulse SHM parent dir: %w", err)
	}
	f, err := os.OpenFile(filePath, os.O_RDWR|os.O_CREATE, 0o666)
	if err != nil {
		return fmt.Errorf("open pulse SHM file %s: %w", filePath, err)
	}
	defer f.Close()
	if err := os.Chmod(filePath, 0o666); err != nil {
		return fmt.Errorf("chmod 0666 pulse SHM file %s: %w", filePath, err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		return fmt.Errorf("flock pulse SHM file %s: %w", filePath, err)
	}
	defer func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN) }()

	info, err := f.Stat()
	if err != nil {
		return fmt.Errorf("stat pulse SHM file %s: %w", filePath, err)
	}
	needsInit := info.Size() < pulseSHMSize
	if !needsInit {
		var hdr [16]byte
		if _, err := f.ReadAt(hdr[:], 0); err != nil {
			return fmt.Errorf("read pulse SHM header %s: %w", filePath, err)
		}
		magic := binary.LittleEndian.Uint32(hdr[8:12])
		if magic == 0 {
			needsInit = true
		}
	}
	if needsInit {
		var rec [pulseSHMSize]byte
		binary.LittleEndian.PutUint64(rec[0:8], 2)               // seq = 2 (even, initialized)
		binary.LittleEndian.PutUint32(rec[8:12], pulseMagic)     // magic = "NDCP"
		binary.LittleEndian.PutUint32(rec[12:16], pulseABIVersion) // version = 2
		if err := f.Truncate(pulseSHMSize); err != nil {
			return fmt.Errorf("truncate pulse SHM file %s: %w", filePath, err)
		}
		if _, err := f.WriteAt(rec[:], 0); err != nil {
			return fmt.Errorf("write pulse SHM header %s: %w", filePath, err)
		}
		if err := f.Sync(); err != nil {
			return fmt.Errorf("sync pulse SHM file %s: %w", filePath, err)
		}
	}
	return nil
}

// Spec describes the NodusBind runtime configuration for one prepared claim.
type Spec struct {
	ClaimUID          string
	DeviceIndex       uint32
	MemLimitBytes     uint64
	WorkloadClass     string // "serving" | "best_effort"
	PulseSHMName      string
	InterposeHostPath string
	PluginsHostDir    string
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
					"mounts": buildMounts(hostPath, spec.PulseSHMName, spec.PluginsHostDir),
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

func buildMounts(hostPath, pulseSHMName, pluginsHostDir string) []map[string]any {
	mounts := []map[string]any{
		{
			"hostPath":      hostPath,
			"containerPath": containerInterposePath,
			"options":       []string{"ro", "nosuid", "nodev", "bind"},
		},
	}
	// NodusPulse SHM alignment:
	//   - POSIX name "/nodus_pulse_dra" resolves to /dev/shm/nodus_pulse_dra on Linux.
	//   - Explicit "/dev/shm/<name>" bind-mounts ONLY that file rw (never all of /dev/shm).
	//   - Any other multi-segment path (e.g. /run/nodus-pulse/nodus_pulse_dra.shm)
	//     bind-mounts its parent directory rw for cross-pod IPC sharing.
	if strings.HasPrefix(pulseSHMName, "/dev/shm/") && len(pulseSHMName) > len("/dev/shm/") {
		mounts = append(mounts, map[string]any{
			"hostPath":      pulseSHMName,
			"containerPath": pulseSHMName,
			"options":       []string{"rw", "nosuid", "nodev", "bind"},
		})
	} else if strings.HasPrefix(pulseSHMName, "/") && strings.Index(pulseSHMName[1:], "/") >= 0 {
		pulseDir := filepath.Dir(pulseSHMName)
		mounts = append(mounts, map[string]any{
			"hostPath":      pulseDir,
			"containerPath": pulseDir,
			"options":       []string{"rw", "nosuid", "nodev", "bind"},
		})
	}
	// Optionally bind-mount host extension plugins directory read-only when present.
	if pluginsHostDir != "" {
		if info, err := os.Stat(pluginsHostDir); err == nil && info.IsDir() {
			mounts = append(mounts, map[string]any{
				"hostPath":      pluginsHostDir,
				"containerPath": DefaultPluginsContainerDir,
				"options":       []string{"ro", "nosuid", "nodev", "bind"},
			})
		}
	}
	return mounts
}

// LoadExisting reads previously written CDI spec files from dir so the DRA
// driver can rehydrate active claim quotas into nodus_dra on restart.
func LoadExisting(dir string) ([]Spec, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read CDI dir %s: %w", dir, err)
	}
	var specs []Spec
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		var doc struct {
			Kind    string `json:"kind"`
			Devices []struct {
				Name           string `json:"name"`
				ContainerEdits struct {
					Env []string `json:"env"`
				} `json:"containerEdits"`
			} `json:"devices"`
		}
		if err := json.Unmarshal(raw, &doc); err != nil || doc.Kind != Kind {
			continue
		}
		for _, dev := range doc.Devices {
			sp := Spec{ClaimUID: dev.Name, WorkloadClass: "serving"}
			for _, kv := range dev.ContainerEdits.Env {
				k, v, ok := strings.Cut(kv, "=")
				if !ok {
					continue
				}
				switch k {
				case "NODUS_MEM_LIMIT_MB":
					if mb, err := strconv.ParseUint(v, 10, 64); err == nil {
						sp.MemLimitBytes = mb * 1024 * 1024
					}
				case "CUDA_VISIBLE_DEVICES":
					if idx, err := strconv.ParseUint(v, 10, 32); err == nil {
						sp.DeviceIndex = uint32(idx)
					}
				case "NODUS_WORKLOAD_CLASS":
					sp.WorkloadClass = v
				case "NODUS_PULSE_SHM":
					sp.PulseSHMName = v
				}
			}
			if sp.ClaimUID != "" && sp.MemLimitBytes > 0 {
				specs = append(specs, sp)
			}
		}
	}
	return specs, nil
}
