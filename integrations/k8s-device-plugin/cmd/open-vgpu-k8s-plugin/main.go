// Command open-vgpu-k8s-plugin discovers NVIDIA GPUs on a Kubernetes node, syncs CDI v0.6.0
// specs (/etc/cdi/open-vgpu.json), isolates single-GPU failures without crashing the node,
// registers the slices with the kubelet as open-vgpu.ai/gpu (-kubelet-dir),
// and serves Unix-socket allocation RPCs + Prometheus /metrics for Grafana.
package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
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
	schedPolicy := flag.String("scheduler-policy", string(plugin.PolicyBinpack), "placement of webhook pods that name no policy: binpack or spread")
	nodeName := flag.String("node-name", os.Getenv("NODE_NAME"), "this node's name; with -webhook-addr the webhook pins the pods it places to it, refuses the ones that cannot run on it and releases their GPU memory when they are gone")
	keyFile := flag.String("reservation-key-file", "", "file with the secret the plugins of a cluster sign webhook reservations with, the same on every node; needed with -webhook-addr and -node-name")
	validating := flag.Bool("validating-webhook", false, "set when /validate-pods is registered as a ValidatingAdmissionWebhook: a pod that cannot run on this node is then refused there, after the webhooks that may still change it")
	advertise := flag.Bool("advertise-webhook-resources", false, "offer the webhook's resource names on this node, so that pods keep them in their limits and a ResourceQuota counts them (needs patch on nodes/status)")
	clientCA := flag.String("webhook-client-ca", "", "CA certificate file: the webhook then answers only a caller with a client certificate signed by it (the API server has to be set up to present one)")
	flag.Parse()

	if *kubeletDir != "" && *sockPath != "" &&
		filepath.Clean(*sockPath) == filepath.Join(*kubeletDir, plugin.KubeletSocketName) {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: -socket is the path used for the kubelet gRPC API, choose another one")
		os.Exit(1)
	}
	// With one of the two the webhook would be served over plain HTTP, which the API server never calls.
	if (*tlsCert == "") != (*tlsKey == "") {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: -tls-cert and -tls-key go together, only one of them is set")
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
	if err := srv.Scheduler().SetDefaultPolicy(plugin.PlacementPolicy(*schedPolicy)); err != nil {
		fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin:", err)
		os.Exit(1)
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

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if *metricsAddr != "" {
		ms := &http.Server{Addr: *metricsAddr, Handler: srv.MetricsHandler(), ReadHeaderTimeout: 5 * time.Second}
		go func() {
			<-ctx.Done()
			_ = ms.Close()
		}()
		go func() { _ = ms.ListenAndServe() }()
	}
	if *webhookAddr != "" {
		if *nodeName == "" {
			fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: no -node-name: webhook pods are not pinned to this node and their GPU memory is never released")
		} else {
			key, err := plugin.LoadReservationKey(*keyFile)
			if err != nil {
				// Unsigned, a reservation could be written on any pod by hand.
				fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: -reservation-key-file:", err)
				os.Exit(1)
			}
			srv.SetReservationKey(key)
			srv.SetValidating(*validating)
			srv.SetNodeName(*nodeName)
			api, err := plugin.InClusterAPI()
			if err != nil {
				// Without the API the reservations are never released and never found again
				// after a restart: better not to place anything.
				fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: the webhook needs the Kubernetes API:", err)
				os.Exit(1)
			}
			{
				rec := &plugin.PodReconciler{Scheduler: srv.Scheduler(), List: plugin.NewPodLister(api, *nodeName, key),
					Interval: 10 * time.Second, Grace: 30 * time.Second}
				// Pods placed before a restart hold their memory before anything new is admitted:
				// the webhook places nothing until the first listing has worked.
				srv.SetReservationsLoaded(false)
				go func() {
					for !rec.Once(ctx, time.Now()) {
						select {
						case <-ctx.Done():
							return
						case <-time.After(2 * time.Second):
						}
					}
					srv.SetReservationsLoaded(true)
					rec.Run(ctx)
				}()
				if *validating {
					srv.SetClaimer(plugin.NewReservationClaimer(api))
				}
				var offer func(context.Context, string, []string) error
				if *advertise {
					offer = plugin.NewResourceAdvertiser(api)
				}
				go srv.WatchNode(ctx, plugin.NewNodeGetter(api), offer, 10*time.Second)
			}
		}
		ws := &http.Server{Addr: *webhookAddr, Handler: srv.WebhookHandler(), ReadHeaderTimeout: 5 * time.Second}
		if *clientCA != "" {
			if *tlsCert == "" {
				fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: -webhook-client-ca needs -tls-cert and -tls-key: no certificate is presented without TLS")
				os.Exit(1)
			}
			pem, err := os.ReadFile(*clientCA)
			pool := x509.NewCertPool()
			if err != nil || !pool.AppendCertsFromPEM(pem) {
				fmt.Fprintln(os.Stderr, "open-vgpu-k8s-plugin: -webhook-client-ca holds no certificate:", err)
				os.Exit(1)
			}
			// Asked for, not required, at the handshake: the kubelet's probe of /healthz has none.
			ws.TLSConfig = &tls.Config{ClientCAs: pool, ClientAuth: tls.VerifyClientCertIfGiven, MinVersion: tls.VersionTLS12}
			srv.RequireClientCert(true)
		}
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
