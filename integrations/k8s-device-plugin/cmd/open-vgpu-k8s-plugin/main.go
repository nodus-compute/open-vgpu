// Command open-vgpu-k8s-plugin discovers NVIDIA GPUs on a Kubernetes node, syncs CDI v0.6.0
// specs (/etc/cdi/open-vgpu.json), isolates single-GPU failures without crashing the node,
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
	"sync/atomic"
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
	cdiOut := flag.String("cdi-path", "/etc/cdi/open-vgpu.json", "CDI v0.6.0 output path (empty disables)")
	sockPath := flag.String("socket", "", "Unix socket path to serve live allocation RPCs (empty prints inventory & exits)")
	kubeletDir := flag.String("kubelet-dir", "", "kubelet device-plugin directory to register in, normally /var/lib/kubelet/device-plugins (empty disables)")
	metricsAddr := flag.String("metrics-addr", "", "optional Prometheus & WebUI HTTP bind address (e.g. :9402)")
	webhookAddr := flag.String("webhook-addr", "", "optional MutatingAdmissionWebhook HTTPS bind address (e.g. :9443)")
	tlsCert := flag.String("tls-cert", "", "TLS certificate path for -webhook-addr")
	tlsKey := flag.String("tls-key", "", "TLS private key path for -webhook-addr")
	flag.Parse()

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

	// Stop through ctx, not os.Exit, so the kubelet socket is still removed.
	var failed atomic.Bool
	checkServe := func(name string, err error) {
		if err != http.ErrServerClosed {
			fmt.Fprintf(os.Stderr, "open-vgpu-k8s-plugin: %s listener: %v\n", name, err)
			failed.Store(true)
			stop()
		}
	}

	if *metricsAddr != "" {
		ms := &http.Server{Addr: *metricsAddr, Handler: srv.Handler(), ReadHeaderTimeout: 5 * time.Second}
		go func() {
			<-ctx.Done()
			_ = ms.Close()
		}()
		go func() { checkServe("metrics", ms.ListenAndServe()) }()
	}
	if *webhookAddr != "" {
		ws := &http.Server{Addr: *webhookAddr, Handler: srv.Handler(), ReadHeaderTimeout: 5 * time.Second}
		go func() {
			<-ctx.Done()
			_ = ws.Close()
		}()
		go func() {
			if *tlsCert != "" && *tlsKey != "" {
				checkServe("webhook", ws.ListenAndServeTLS(*tlsCert, *tlsKey))
			} else {
				checkServe("webhook", ws.ListenAndServe())
			}
		}()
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
	if failed.Load() {
		os.Exit(1)
	}
}
