// Command open-vgpu-k8s-plugin discovers NVIDIA GPUs on a Kubernetes node, syncs CDI v0.6.0
// specs (/etc/cdi/open-vgpu.json), probes each GPU and takes a failed GPU's slices out of service
// without touching its siblings (-health-interval),
// registers the slices with the kubelet as open-vgpu.ai/gpu (-kubelet-dir),
// and serves Unix-socket allocation RPCs + Prometheus /metrics for Grafana.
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
	"path/filepath"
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
	minors := plugin.ReadDeviceMinors("/proc/driver/nvidia/gpus")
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
		gpu := plugin.PhysicalGPU{
			Index:         idx,
			UUID:          strings.TrimSpace(parts[1]),
			Name:          strings.TrimSpace(parts[2]),
			TotalMemoryMB: mem,
		}
		gpus = append(gpus, gpu)
	}
	for _, gpu := range gpus {
		if _, ok := minors[gpu.UUID]; !ok {
			// The driver's /proc files are missing or incomplete: ask nvidia-smi instead.
			if q, err := exec.Command("nvidia-smi", "-q").Output(); err == nil {
				for uuid, minor := range plugin.ParseSMIMinors(string(q)) {
					if _, known := minors[uuid]; !known {
						minors[uuid] = minor
					}
				}
			}
			break
		}
	}
	for i := range gpus {
		if minor, ok := minors[gpus[i].UUID]; ok {
			gpus[i].DevicePath = fmt.Sprintf("/dev/nvidia%d", minor)
		} else {
			fmt.Fprintf(os.Stderr, "open-vgpu-k8s-plugin: GPU %d (%s): device minor not found, assuming /dev/nvidia%d\n", gpus[i].Index, gpus[i].UUID, gpus[i].Index)
		}
	}
	return gpus, nil
}

func main() {
	slicesPerGPU := flag.Int("slices-per-gpu", 4, "number of virtual slices advertised per physical GPU (1-16)")
	reserveMB := flag.Uint64("reserve-mb", 1024, "physical VRAM headroom reserved per GPU (MiB)")
	shimPath := flag.String("shim-path", plugin.DefaultHostShimPath, "host path to libopenvgpu.so")
	cdiOut := flag.String("cdi-path", "/etc/cdi/open-vgpu.json", "CDI v0.6.0 output path (empty disables)")
	sockPath := flag.String("socket", "", "Unix socket path to serve live allocation RPCs (empty prints inventory & exits)")
	kubeletDir := flag.String("kubelet-dir", "", "kubelet device-plugin directory to register in, normally /var/lib/kubelet/device-plugins (empty disables)")
	healthInterval := flag.Duration("health-interval", 10*time.Second, "how often each GPU is probed with nvidia-smi; a GPU that stops answering loses its slices until it answers again (0 disables)")
	metricsAddr := flag.String("metrics-addr", "", "optional Prometheus & WebUI HTTP bind address (e.g. :9402)")
	webhookAddr := flag.String("webhook-addr", "", "optional MutatingAdmissionWebhook HTTPS bind address (e.g. :9443)")
	tlsCert := flag.String("tls-cert", "", "TLS certificate path for -webhook-addr")
	tlsKey := flag.String("tls-key", "", "TLS private key path for -webhook-addr")
	flag.Parse()

	if *healthInterval < 0 {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: -health-interval must not be negative")
		os.Exit(1)
	}
	if *kubeletDir != "" && *sockPath != "" &&
		filepath.Clean(*sockPath) == filepath.Join(*kubeletDir, plugin.KubeletSocketName) {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: -socket is the path used for the kubelet gRPC API, choose another one")
		os.Exit(1)
	}
	// Without the shim, LD_PRELOAD is silently ignored and every container runs uncapped.
	if _, err := os.Stat(*shimPath); err != nil {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: shim not found, refusing to advertise slices:", err)
		os.Exit(1)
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

	if *sockPath == "" && *kubeletDir == "" && *metricsAddr == "" && *webhookAddr == "" {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(map[string]any{
			"resource": plugin.ResourceName,
			"devices":  srv.SnapshotDevices(),
		})
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if *metricsAddr != "" {
		ms := &http.Server{Addr: *metricsAddr, Handler: srv.Handler(), ReadHeaderTimeout: 5 * time.Second}
		go func() {
			<-ctx.Done()
			_ = ms.Close()
		}()
		go func() { _ = ms.ListenAndServe() }()
	}
	if *webhookAddr != "" {
		ws := &http.Server{Addr: *webhookAddr, Handler: srv.Handler(), ReadHeaderTimeout: 5 * time.Second}
		go func() {
			<-ctx.Done()
			_ = ws.Close()
		}()
		go func() {
			if *tlsCert != "" && *tlsKey != "" {
				_ = ws.ListenAndServeTLS(*tlsCert, *tlsKey)
			} else {
				_ = ws.ListenAndServe()
			}
		}()
	}
	if *healthInterval > 0 {
		go (&plugin.HealthMonitor{
			Server:   srv,
			Probe:    plugin.NvidiaSMIProbe("nvidia-smi"),
			Interval: *healthInterval,
			OnChange: func() { // keep the CDI spec to the healthy slices
				if *cdiOut == "" {
					return
				}
				if err := srv.WriteCDISpec(*cdiOut); err != nil {
					fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: write CDI:", err)
				}
			},
		}).Run(ctx)
	}
	kubeletDone := make(chan struct{})
	go func() {
		defer close(kubeletDone)
		if *kubeletDir != "" {
			_ = plugin.NewKubeletPlugin(srv, *kubeletDir).Run(ctx)
		}
	}()
	if *sockPath != "" {
		if err := srv.ServeUnix(ctx, *sockPath); err != nil {
			fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin:", err)
			os.Exit(1)
		}
	} else {
		<-ctx.Done()
	}
	<-kubeletDone // let it close and remove its socket
}
