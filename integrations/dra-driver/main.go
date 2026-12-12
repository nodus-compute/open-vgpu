// Command nodus-dra-driver is the open-vgpu Kubernetes Dynamic Resource
// Allocation (DRA) kubelet plugin. It publishes one ResourceSlice of
// virtual GPU-memory-slice devices per physical NVIDIA GPU on the node
// (device name scheme shared with integrations/k8s-device-plugin), and on
// NodePrepareResources/NodeUnprepareResources:
//   - Admits the claim against the Apache-2.0 open-core node-local quota
//     ledger (runtime/include/nodus_dra.h, reused here via cgo).
//   - Writes a per-claim CDI spec that injects libnodus_interpose.so (the
//     zero-code drop-in LD_PRELOAD adoption layer) plus its full NodusBind
//     runtime env-var contract into the container, so unmodified PyTorch /
//     vLLM / SGLang workloads transparently get NodusLoom overcommit,
//     NodusPulse/NodusYield colocation, and a hard per-claim VRAM cap with
//     zero image or command changes.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"

	resourceapi "k8s.io/api/resource/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/dynamic-resource-allocation/kubeletplugin"
	"k8s.io/dynamic-resource-allocation/resourceslice"
	"k8s.io/klog/v2"

	"github.com/nodus-compute/open-vgpu/integrations/dra-driver/internal/cdi"
	"github.com/nodus-compute/open-vgpu/integrations/dra-driver/internal/discovery"
	"github.com/nodus-compute/open-vgpu/integrations/dra-driver/internal/nodusdra"
)

const (
	driverName    = "gpu.nodus.io"
	poolName      = "nodus-vgpu-pool"
	memAttrName   = resourceapi.QualifiedName("memoryMiB")
	indexAttrName = resourceapi.QualifiedName("gpuIndex")
)

// virtualDevice is one advertised slice plus the data needed to prepare it.
type virtualDevice struct {
	name          string
	gpuIndex      int
	memLimitBytes uint64
}

func buildVirtualDevices(gpus []discovery.PhysicalGPU, slicesPerGPU int, reserveMB uint64) ([]virtualDevice, error) {
	if slicesPerGPU < 1 || slicesPerGPU > 16 {
		return nil, fmt.Errorf("slices-per-gpu must be in [1, 16], got %d", slicesPerGPU)
	}
	if len(gpus) == 0 {
		return nil, fmt.Errorf("at least one physical GPU is required")
	}
	var out []virtualDevice
	for _, g := range gpus {
		if g.TotalMemoryMB <= reserveMB {
			return nil, fmt.Errorf("gpu %d total memory (%d MiB) must exceed reserve (%d MiB)", g.Index, g.TotalMemoryMB, reserveMB)
		}
		perSlice := (g.TotalMemoryMB - reserveMB) / uint64(slicesPerGPU)
		if perSlice < 256 {
			return nil, fmt.Errorf("gpu %d per-slice memory (%d MiB) below 256 MiB minimum", g.Index, perSlice)
		}
		for s := 0; s < slicesPerGPU; s++ {
			out = append(out, virtualDevice{
				name:          fmt.Sprintf("nodus-gpu%d-s%02d", g.Index, s),
				gpuIndex:      g.Index,
				memLimitBytes: perSlice * 1024 * 1024,
			})
		}
	}
	return out, nil
}

func buildDriverResources(nodeName string, devices []virtualDevice) resourceslice.DriverResources {
	var apiDevices []resourceapi.Device
	for _, d := range devices {
		apiDevices = append(apiDevices, resourceapi.Device{
			Name: d.name,
			Attributes: map[resourceapi.QualifiedName]resourceapi.DeviceAttribute{
				indexAttrName: {IntValue: int64Ptr(int64(d.gpuIndex))},
			},
			Capacity: map[resourceapi.QualifiedName]resourceapi.DeviceCapacity{
				memAttrName: {Value: *resource.NewQuantity(int64(d.memLimitBytes), resource.BinarySI)},
			},
		})
	}
	return resourceslice.DriverResources{
		Pools: map[string]resourceslice.Pool{
			poolName: {
				Slices: []resourceslice.Slice{{Devices: apiDevices}},
			},
		},
	}
}

func int64Ptr(v int64) *int64 { return &v }

// driver implements kubeletplugin.DRAPlugin.
type driver struct {
	mgr            *nodusdra.Manager
	cdiDir         string
	hostPath       string
	pluginsHostDir string
	byName         map[string]virtualDevice
}

func (d *driver) PrepareResourceClaims(ctx context.Context, claims []*resourceapi.ResourceClaim) (map[types.UID]kubeletplugin.PrepareResult, error) {
	logger := klog.FromContext(ctx)
	result := make(map[types.UID]kubeletplugin.PrepareResult, len(claims))

	for _, claim := range claims {
		if claim.Status.Allocation == nil {
			result[claim.UID] = kubeletplugin.PrepareResult{Err: fmt.Errorf("claim %s/%s has no allocation", claim.Namespace, claim.Name)}
			continue
		}
		var devs []kubeletplugin.Device
		var preparedKeys []string
		var prepErr error
		for _, res := range claim.Status.Allocation.Devices.Results {
			if res.Driver != driverName || res.Pool != poolName {
				continue
			}
			vd, ok := d.byName[res.Device]
			if !ok {
				prepErr = fmt.Errorf("unknown device %q in pool %q", res.Device, res.Pool)
				break
			}
			bestEffort := claim.Annotations["gpu.nodus.io/workload-class"] == "best_effort"
			claimKey := cdi.Sanitize(string(claim.UID) + "/" + res.Request)
			prepared, err := d.mgr.Prepare(claimKey, claim.Namespace, claim.Name, uint32(vd.gpuIndex), 100, vd.memLimitBytes, bestEffort)
			if err != nil {
				prepErr = fmt.Errorf("admit claim against node-local quota ledger: %w", err)
				break
			}
			cdiID, err := cdi.Write(d.cdiDir, cdi.Spec{
				ClaimUID:          claimKey,
				DeviceIndex:       vd.gpuIndex8(),
				MemLimitBytes:     prepared.MemLimitBytes,
				WorkloadClass:     workloadClassString(bestEffort),
				PulseSHMName:      prepared.PulseSHMName,
				InterposeHostPath: d.hostPath,
				PluginsHostDir:    d.pluginsHostDir,
			})
			if err != nil {
				_ = d.mgr.Unprepare(claimKey)
				prepErr = fmt.Errorf("write CDI spec: %w", err)
				break
			}
			preparedKeys = append(preparedKeys, claimKey)
			devs = append(devs, kubeletplugin.Device{
				Requests:     []string{res.Request},
				PoolName:     poolName,
				DeviceName:   res.Device,
				CDIDeviceIDs: []string{cdiID},
			})
		}
		if prepErr != nil {
			// Transactional rollback: undo all previously prepared sub-requests in this claim.
			for i := len(preparedKeys) - 1; i >= 0; i-- {
				_ = d.mgr.Unprepare(preparedKeys[i])
				_ = cdi.Remove(d.cdiDir, preparedKeys[i])
			}
			logger.Error(prepErr, "failed to prepare claim", "claim", claim.Name, "namespace", claim.Namespace)
			result[claim.UID] = kubeletplugin.PrepareResult{Err: prepErr}
			continue
		}
		result[claim.UID] = kubeletplugin.PrepareResult{Devices: devs}
	}
	return result, nil
}

func (d *driver) UnprepareResourceClaims(ctx context.Context, claims []kubeletplugin.NamespacedObject) (map[types.UID]error, error) {
	logger := klog.FromContext(ctx)
	result := make(map[types.UID]error, len(claims))
	for _, claim := range claims {
		// We do not know the exact per-request claim keys here (the kubelet
		// only gives us namespace/name/uid), so sweep every CDI file whose
		// sanitized name begins with this claim's sanitized UID prefix and
		// release the matching quota for each one found.
		prefix := cdi.Sanitize(string(claim.UID) + "/")
		entries, err := os.ReadDir(d.cdiDir)
		if err != nil && !os.IsNotExist(err) {
			result[claim.UID] = fmt.Errorf("list CDI directory: %w", err)
			continue
		}
		for _, e := range entries {
			name := e.Name()
			sanitizedKey, ok := strings.CutSuffix(name, ".json")
			if !ok || len(sanitizedKey) <= len(prefix) || sanitizedKey[:len(prefix)] != prefix {
				continue
			}
			if uerr := d.mgr.Unprepare(sanitizedKey); uerr != nil {
				logger.Error(uerr, "failed to release node-local quota", "claimKey", sanitizedKey)
			}
			if rerr := cdi.Remove(d.cdiDir, sanitizedKey); rerr != nil {
				logger.Error(rerr, "failed to remove CDI spec", "claimKey", sanitizedKey)
			}
		}
		result[claim.UID] = nil
	}
	return result, nil
}


// Rehydrate replays existing CDI specs from cdiDir into the node-local quota
// ledger at startup so driver restarts never forget active claim quotas.
func (d *driver) Rehydrate() (int, error) {
	specs, err := cdi.LoadExisting(d.cdiDir)
	if err != nil {
		return 0, err
	}
	rehydrated := 0
	for _, sp := range specs {
		bestEffort := sp.WorkloadClass == "best_effort"
		if _, err := d.mgr.Prepare(sp.ClaimUID, "rehydrated", sp.ClaimUID, sp.DeviceIndex, 100, sp.MemLimitBytes, bestEffort); err == nil {
			rehydrated++
		}
	}
	return rehydrated, nil
}

func (d *driver) HandleError(ctx context.Context, err error, msg string) {
	klog.FromContext(ctx).Error(err, msg)
}

// WatchHealthStatus never reports a device as unhealthy: the open-vgpu DRA
// driver relies on the kubelet's own node/device-plugin health signals and
// the hard VRAM cap enforced by libnodus_interpose.so and nodus_dra.h
// instead of a separate GPU health model. Blocks until ctx is canceled.
func (d *driver) WatchHealthStatus(ctx context.Context, reports chan<- kubeletplugin.DeviceHealthReport) error {
	<-ctx.Done()
	return nil
}

func (v virtualDevice) gpuIndex8() uint32 { return uint32(v.gpuIndex) }

func workloadClassString(bestEffort bool) string {
	if bestEffort {
		return "best_effort"
	}
	return "serving"
}

func main() {
	slicesPerGPU := flag.Int("slices-per-gpu", 4, "number of virtual slices advertised per physical GPU (1-16)")
	reserveMB := flag.Uint64("reserve-mb", 1024, "physical VRAM headroom reserved per GPU (MiB)")
	cdiDir := flag.String("cdi-dir", "/var/run/cdi", "directory to write per-claim CDI spec files")
	pulseSHMPath := flag.String("pulse-shm-path", "/run/nodus-pulse/nodus_pulse_dra.shm", "shared file-backed NodusPulse SHM path bind-mounted into pods (or /dev/shm/nodus_pulse_dra to align with POSIX /nodus_pulse_dra)")
	hostPath := flag.String("interpose-host-path", cdi.DefaultInterposeHostPath, "host path to libnodus_interpose.so")
	pluginsHostDir := flag.String("plugins-host-dir", cdi.DefaultPluginsHostDir, "optional host directory of nodus_ext_v1 plugins bind-mounted read-only into pods when present")
	kubeletPluginsDir := flag.String("kubelet-plugins-dir", "/var/lib/kubelet/plugins", "kubelet plugins directory")
	kubeletRegistryDir := flag.String("kubelet-registry-dir", "/var/lib/kubelet/plugins_registry", "kubelet plugin registration directory")
	flag.Parse()

	klog.InitFlags(nil)
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	logger := klog.FromContext(ctx)

	nodeName := os.Getenv("NODE_NAME")
	if nodeName == "" {
		var err error
		nodeName, err = os.Hostname()
		if err != nil {
			logger.Error(err, "failed to determine node name (set NODE_NAME)")
			os.Exit(1)
		}
	}

	gpus, err := discovery.DiscoverGPUs()
	if err != nil {
		logger.Error(err, "GPU discovery failed")
		os.Exit(1)
	}
	devices, err := buildVirtualDevices(gpus, *slicesPerGPU, *reserveMB)
	if err != nil {
		logger.Error(err, "failed to compute virtual device slices")
		os.Exit(1)
	}
	byName := make(map[string]virtualDevice, len(devices))
	for _, d := range devices {
		byName[d.name] = d
	}

	if err := cdi.EnsurePulseSHMFile(*pulseSHMPath); err != nil {
		logger.Error(err, "failed to pre-initialize NodusPulse SHM file", "path", *pulseSHMPath)
		os.Exit(1)
	}

	perDeviceCaps := make([]uint64, len(gpus))
	for i, g := range gpus {
		perDeviceCaps[i] = (g.TotalMemoryMB - *reserveMB) * 1024 * 1024
	}
	mgr, err := nodusdra.NewManagerPerDevice(perDeviceCaps, *pulseSHMPath)
	if err != nil {
		logger.Error(err, "failed to initialize node-local DRA claim manager")
		os.Exit(1)
	}
	defer mgr.Close()

	cfg, err := rest.InClusterConfig()
	if err != nil {
		logger.Error(err, "failed to load in-cluster Kubernetes config")
		os.Exit(1)
	}
	kubeClient, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		logger.Error(err, "failed to build Kubernetes client")
		os.Exit(1)
	}

	drv := &driver{mgr: mgr, cdiDir: *cdiDir, hostPath: *hostPath, pluginsHostDir: *pluginsHostDir, byName: byName}
	if n, rerr := drv.Rehydrate(); rerr != nil {
		logger.Error(rerr, "failed to rehydrate existing CDI claims")
	} else if n > 0 {
		logger.Info("rehydrated active DRA claims from CDI directory", "count", n)
	}

	resources := buildDriverResources(nodeName, devices)
	sliceCtrl, err := resourceslice.StartController(ctx, resourceslice.Options{
		DriverName: driverName,
		KubeClient: kubeClient,
		Owner: &resourceslice.Owner{
			APIVersion: "v1",
			Kind:       "Node",
			Name:       nodeName,
		},
		Resources: &resources,
	})
	if err != nil {
		logger.Error(err, "failed to start ResourceSlice capacity publisher")
		os.Exit(1)
	}
	defer sliceCtrl.Stop()

	helper, err := kubeletplugin.Start(ctx, drv,
		kubeletplugin.DriverName(driverName),
		kubeletplugin.NodeName(nodeName),
		kubeletplugin.KubeClient(kubeClient),
		kubeletplugin.RegistrarDirectoryPath(*kubeletRegistryDir),
		kubeletplugin.PluginDataDirectoryPath(*kubeletPluginsDir+"/"+driverName),
	)
	if err != nil {
		logger.Error(err, "failed to start DRA kubelet plugin")
		os.Exit(1)
	}
	defer helper.Stop()

	logger.Info("nodus-dra-driver ready", "node", nodeName, "gpus", len(gpus), "slicesPerGPU", *slicesPerGPU,
		"totalDevices", len(devices))

	<-ctx.Done()
	logger.Info("shutting down")
	_ = strconv.Itoa(0)
}
