// Package discovery finds physical NVIDIA GPUs on the node, identically to
// integrations/k8s-device-plugin/cmd/open-vgpu-k8s-plugin's own nvidia-smi
// based discovery, so both the classic Device Plugin and this DRA driver
// agree on the same physical inventory.
package discovery

import (
	"fmt"
	"os/exec"
	"strconv"
	"strings"
)

// PhysicalGPU describes one discovered NVIDIA GPU on a Kubernetes node.
type PhysicalGPU struct {
	Index         int
	UUID          string
	Name          string
	TotalMemoryMB uint64
}

// DiscoverGPUs shells out to nvidia-smi for physical GPU inventory.
func DiscoverGPUs() ([]PhysicalGPU, error) {
	out, err := exec.Command(
		"nvidia-smi",
		"--query-gpu=index,uuid,name,memory.total",
		"--format=csv,noheader,nounits",
	).Output()
	if err != nil {
		return nil, fmt.Errorf("nvidia-smi discovery failed: %w", err)
	}
	var gpus []PhysicalGPU
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		parts := strings.Split(line, ",")
		if len(parts) < 4 {
			continue
		}
		idx, err := strconv.Atoi(strings.TrimSpace(parts[0]))
		if err != nil {
			continue
		}
		mem, err := strconv.ParseUint(strings.TrimSpace(parts[3]), 10, 64)
		if err != nil {
			continue
		}
		gpus = append(gpus, PhysicalGPU{
			Index:         idx,
			UUID:          strings.TrimSpace(parts[1]),
			Name:          strings.TrimSpace(parts[2]),
			TotalMemoryMB: mem,
		})
	}
	return gpus, nil
}
