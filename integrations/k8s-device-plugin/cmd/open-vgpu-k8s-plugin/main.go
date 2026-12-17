// Command open-vgpu-k8s-plugin discovers NVIDIA GPUs on a Kubernetes node,
// runs the Kubelet Device Plugin v1beta1 gRPC daemon advertising `open-vgpu.ai/gpu`,
// optionally syncs CDI v0.6.0 specs (/etc/cdi/open-vgpu.json), isolates single-GPU
// failures without crashing the node, and optionally serves Prometheus /metrics
// and Unix-socket HTTP/JSON allocation RPCs.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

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
	pulseDir := flag.String("pulse-dir", "", "shared host directory bind-mounted for cross-pod NodusPulse SHM (e.g. /run/nodus-pulse)")
	pulseSHMPath := flag.String("pulse-shm-path", "", "optional explicit NodusPulse SHM path overriding --pulse-dir (e.g. /dev/shm/nodus_pulse_dra)")
	pluginsDir := flag.String("plugins-dir", plugin.DefaultPluginsHostDir, "optional host directory of nodus_ext_v1 plugins bind-mounted read-only into pods when present")
	socketPath := flag.String("socket", plugin.DefaultPluginSocket, "device plugin Unix domain socket path")
	kubeletSocket := flag.String("kubelet-socket", plugin.DefaultKubeletSocket, "kubelet registration Unix domain socket path")
	cdiOut := flag.String("cdi-path", "", "optional CDI v0.6.0 output path (e.g. /etc/cdi/open-vgpu.json; empty disables)")
	apiSockPath := flag.String("api-socket", "", "optional HTTP/JSON Unix socket path for /v1/allocate & /v1/devices")
	metricsAddr := flag.String("metrics-addr", "", "optional Prometheus HTTP bind address (e.g. :9402)")
	printInventory := flag.Bool("print-inventory", false, "print discovered virtual device JSON once and exit (diagnostic mode)")
	stageFrom := flag.String("stage-libs-from", "", "initContainer mode: atomically copy .so files and symlinks from this directory")
	stageTo := flag.String("stage-libs-to", "", "initContainer mode: destination host directory (e.g. /opt/open-vgpu/lib)")
	flag.Parse()

	if *stageFrom != "" || *stageTo != "" {
		if *stageFrom == "" || *stageTo == "" {
			fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: both --stage-libs-from and --stage-libs-to are required")
			os.Exit(1)
		}
		if err := plugin.StageLibraries(*stageFrom, *stageTo); err != nil {
			fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: stage libraries failed:", err)
			os.Exit(1)
		}
		return
	}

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
		PulseSHMDir:       *pulseDir,
		PulseSHMPath:      *pulseSHMPath,
		PluginsHostDir:    *pluginsDir,
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin:", err)
		os.Exit(1)
	}

	srv := plugin.NewServer(alloc)
	if *cdiOut != "" {
		if err := srv.WriteCDISpec(*cdiOut); err != nil {
			fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: write CDI:", err)
		}
	}

	if *printInventory {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(map[string]any{
			"resource": plugin.ResourceName,
			"devices":  srv.SnapshotDevices(),
		})
		return
	}

	if *useInterpose {
		if *pulseSHMPath != "" {
			if err := plugin.EnsurePulseSHMFile(*pulseSHMPath); err != nil {
				fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: pre-create pulse SHM failed:", err)
				os.Exit(1)
			}
		} else if *pulseDir != "" {
			for _, g := range gpus {
				p := fmt.Sprintf("%s/gpu%d.shm", strings.TrimRight(*pulseDir, "/"), g.Index)
				if err := plugin.EnsurePulseSHMFile(p); err != nil {
					fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: pre-create pulse SHM failed:", err)
					os.Exit(1)
				}
			}
		}
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	if *metricsAddr != "" {
		ms := &http.Server{Addr: *metricsAddr, Handler: srv.Handler(), ReadHeaderTimeout: 5 * time.Second}
		go func() {
			<-ctx.Done()
			_ = ms.Close()
		}()
		go func() { _ = ms.ListenAndServe() }()
	}
	if *apiSockPath != "" {
		go func() {
			if err := srv.ServeUnix(ctx, *apiSockPath); err != nil {
				fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: unix api:", err)
			}
		}()
	}

	fmt.Fprintf(os.Stderr, "open-vgpu-k8s-plugin: serving %s (%d virtual slices across %d GPUs) on %s\n",
		plugin.ResourceName, len(alloc.Devices()), len(gpus), *socketPath)
	if err := srv.ServeAndRegister(ctx, *socketPath, *kubeletSocket); err != nil {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin:", err)
		os.Exit(1)
	}
}
