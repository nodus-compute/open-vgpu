// Command open-vgpu-k8s-plugin discovers NVIDIA GPUs on a Kubernetes node and outputs
// CDI / Kubelet Device Plugin virtual GPU slice inventory for `open-vgpu.ai/gpu`.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"

	"github.com/nodus-compute/open-vgpu/integrations/k8s-device-plugin/pkg/plugin"
)

func discoverGPUs() ([]plugin.PhysicalGPU, error) {
	out, err := exec.Command(
		"nvidia-smi",
		"--query-gpu=index,uuid,name,memory.total",
		"--format=csv,noheader,nounits",
	).Output()
	if err != nil {
		return nil, fmt.Errorf("nvidia-smi discovery failed: %w", err)
	}
	var gpus []plugin.PhysicalGPU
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
		gpus = append(gpus, plugin.PhysicalGPU{
			Index:         idx,
			UUID:          strings.TrimSpace(parts[1]),
			Name:          strings.TrimSpace(parts[2]),
			TotalMemoryMB: mem,
		})
	}
	return gpus, nil
}

func main() {
	slicesPerGPU := flag.Int("slices-per-gpu", 4, "number of virtual slices advertised per physical GPU (1-16)")
	reserveMB := flag.Uint64("reserve-mb", 1024, "physical VRAM headroom reserved per GPU (MiB)")
	shimPath := flag.String("shim-path", plugin.DefaultHostShimPath, "host path to libopenvgpu.so")
	useInterpose := flag.Bool("use-interpose", false, "inject libnodus_interpose.so (NodusLoom overcommit + NodusPulse/NodusYield colocation) instead of the memory-only libopenvgpu.so shim")
	interposePath := flag.String("interpose-path", plugin.DefaultInterposeHostPath, "host path to libnodus_interpose.so (used when --use-interpose is set)")
	workloadClass := flag.String("workload-class", "serving", "NodusYield workload class injected into pods: serving or best_effort")
	flag.Parse()

	gpus, err := discoverGPUs()
	if err != nil {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin:", err)
		os.Exit(1)
	}
	alloc, err := plugin.NewAllocator(gpus, plugin.Config{
		SlicesPerGPU:      *slicesPerGPU,
		ReserveHeadroomMB: *reserveMB,
		HostShimPath:      *shimPath,
		UseInterpose:      *useInterpose,
		InterposeHostPath: *interposePath,
		WorkloadClass:     *workloadClass,
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin:", err)
		os.Exit(1)
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(map[string]any{
		"resource": plugin.ResourceName,
		"devices":  alloc.Devices(),
	})
}
