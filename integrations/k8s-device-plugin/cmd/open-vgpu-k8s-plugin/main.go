// Command open-vgpu-k8s-plugin discovers NVIDIA GPUs on a Kubernetes node, syncs CDI v0.6.0
// specs (/etc/cdi/open-vgpu.json), probes each GPU and takes a failed GPU's slices out of service
// without touching its siblings (-health-interval),
// registers the slices with the kubelet as open-vgpu.ai/gpu (-kubelet-dir),
// and serves Unix-socket allocation RPCs + Prometheus /metrics for Grafana.
package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/nodus-compute/open-vgpu/integrations/k8s-device-plugin/pkg/plugin"
)

type certReloader struct {
	certPath string
	keyPath  string

	mu      sync.RWMutex
	cert    *tls.Certificate
	certMod time.Time
	keyMod  time.Time
	certFI  os.FileInfo
	keyFI   os.FileInfo
}

func newCertReloader(certPath, keyPath string) (*certReloader, error) {
	cPath := strings.TrimSpace(certPath)
	kPath := strings.TrimSpace(keyPath)
	if cPath == "" || kPath == "" {
		return nil, errors.New("both -tls-cert and -tls-key are required when -webhook-addr is active")
	}
	r := &certReloader{certPath: cPath, keyPath: kPath}
	if _, err := r.getCertificate(nil); err != nil {
		return nil, err
	}
	return r, nil
}

func (r *certReloader) getCertificate(_ *tls.ClientHelloInfo) (*tls.Certificate, error) {
	certFI, err := os.Stat(r.certPath)
	if err != nil {
		return nil, fmt.Errorf("stat tls-cert %q: %w", r.certPath, err)
	}
	keyFI, err := os.Stat(r.keyPath)
	if err != nil {
		return nil, fmt.Errorf("stat tls-key %q: %w", r.keyPath, err)
	}

	r.mu.RLock()
	if r.cert != nil &&
		r.certFI != nil && r.keyFI != nil &&
		r.certMod.Equal(certFI.ModTime()) && r.keyMod.Equal(keyFI.ModTime()) &&
		os.SameFile(r.certFI, certFI) && os.SameFile(r.keyFI, keyFI) {
		cached := r.cert
		r.mu.RUnlock()
		return cached, nil
	}
	r.mu.RUnlock()

	r.mu.Lock()
	defer r.mu.Unlock()
	if r.cert != nil &&
		r.certFI != nil && r.keyFI != nil &&
		r.certMod.Equal(certFI.ModTime()) && r.keyMod.Equal(keyFI.ModTime()) &&
		os.SameFile(r.certFI, certFI) && os.SameFile(r.keyFI, keyFI) {
		return r.cert, nil
	}
	pair, err := tls.LoadX509KeyPair(r.certPath, r.keyPath)
	if err != nil {
		return nil, fmt.Errorf("load webhook TLS keypair: %w", err)
	}
	r.cert = &pair
	r.certMod = certFI.ModTime()
	r.keyMod = keyFI.ModTime()
	r.certFI = certFI
	r.keyFI = keyFI
	return r.cert, nil
}

func newWebhookHTTPServer(addr string, handler http.Handler, certPath, keyPath string) (*http.Server, error) {
	reloader, err := newCertReloader(certPath, keyPath)
	if err != nil {
		return nil, err
	}
	ws := plugin.NewHardenedHTTPServer(addr, handler)
	ws.TLSConfig = &tls.Config{
		MinVersion:     tls.VersionTLS13,
		GetCertificate: reloader.getCertificate,
	}
	return ws, nil
}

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
	healthInterval := flag.Duration("health-interval", 10*time.Second, "how often each GPU is probed with nvidia-smi, taking a failed GPU's slices out of service until it answers again (0 disables)")
	metricsAddr := flag.String("metrics-addr", "", "optional Prometheus & WebUI HTTP bind address (e.g. :9400)")
	webhookAddr := flag.String("webhook-addr", "", "optional MutatingAdmissionWebhook HTTPS bind address (e.g. :9443)")
	tlsCert := flag.String("tls-cert", "", "TLS certificate path for -webhook-addr")
	tlsKey := flag.String("tls-key", "", "TLS private key path for -webhook-addr")
	schedulerMode := flag.String("scheduler-mode", string(plugin.SchedulerModeEmbedded), "turnkey quota scheduler mode: embedded or external")
	quotasFile := flag.String("quotas-file", "", "optional JSON team quota, autoscale, and chargeback policy file")
	autoscaleIdleTTL := flag.Duration("autoscale-idle-ttl", plugin.DefaultIdleScaleDownTTL, "idle GPU node duration before emitting scale-to-zero readiness")
	consolidateUnderPct := flag.Float64("consolidate-under-pct", plugin.DefaultConsolidateUnderPct, "VRAM utilization % threshold for node consolidation signal")
	flag.Parse()

	explicitFlags := map[string]bool{}
	flag.Visit(func(f *flag.Flag) {
		explicitFlags[f.Name] = true
	})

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
	quotaPolicy, err := plugin.LoadQuotaPolicyFile(*quotasFile)
	if err != nil {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: quota policy:", err)
		os.Exit(1)
	}
	if explicitFlags["scheduler-mode"] || *quotasFile == "" {
		quotaPolicy.Mode = plugin.SchedulerMode(*schedulerMode)
	}
	if explicitFlags["autoscale-idle-ttl"] || *quotasFile == "" {
		quotaPolicy.Autoscale.IdleScaleDownSec = int64(*autoscaleIdleTTL / time.Second)
	}
	if explicitFlags["consolidate-under-pct"] || *quotasFile == "" {
		quotaPolicy.Autoscale.ConsolidateUnderPct = *consolidateUnderPct
	}
	if srv.Scheduler() != nil {
		if err := srv.Scheduler().SetQuotaPolicy(quotaPolicy); err != nil {
			fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: set quota policy:", err)
			os.Exit(1)
		}
	}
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

	var ws *http.Server
	if *webhookAddr != "" {
		var err error
		ws, err = newWebhookHTTPServer(*webhookAddr, srv.WebhookHandler(), *tlsCert, *tlsKey)
		if err != nil {
			fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: webhook TLS:", err)
			os.Exit(1)
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	telemetryDone := srv.StartTelemetryLoop(ctx, plugin.DefaultTelemetryInterval, os.Getenv("OPEN_VGPU_TELEMETRY_URL"), os.Getenv, nil)
	var fleetDone <-chan struct{}
	if fleetToken := strings.TrimSpace(os.Getenv("OPEN_VGPU_FLEET_TOKEN")); fleetToken != "" {
		fleetDone = srv.StartFleetSyncLoop(ctx, plugin.DefaultFleetSyncInterval, os.Getenv("OPEN_VGPU_HUB_URL"), fleetToken, os.Getenv("NODE_NAME"), nil)
	}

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
		ms := plugin.NewHardenedHTTPServer(*metricsAddr, srv.MetricsHandler())
		go func() {
			<-ctx.Done()
			_ = ms.Close()
		}()
		go func() { checkServe("metrics", ms.ListenAndServe()) }()
	}
	if ws != nil {
		go func() {
			<-ctx.Done()
			_ = ws.Close()
		}()
		go func() {
			// Empty certFile and keyFile ensure crypto/tls delegates every handshake to TLSConfig.GetCertificate.
			checkServe("webhook", ws.ListenAndServeTLS("", ""))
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
	<-telemetryDone
	if fleetDone != nil {
		<-fleetDone
	}
	if failed.Load() {
		os.Exit(1)
	}
}
