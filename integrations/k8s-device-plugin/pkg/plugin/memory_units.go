package plugin

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Memory-unit mode advertises each GPU's memory as many small devices of one fixed size, instead of
// a few large slices. A request in MiB then becomes a plain count of an extended resource, so the
// kube-scheduler picks a node that has the memory, the kubelet picks the units in Allocate, and both
// take them back when the pod ends. The webhook only translates and needs no state of its own.

const (
	// MemoryUnitResourceName is the resource advertised instead of ResourceName in memory-unit mode.
	MemoryUnitResourceName = "open-vgpu.ai/gpumem-units"

	minMemoryUnitMB   = 64
	maxMemoryUnitMB   = 16384
	maxUnitsPerGPU    = 4096
	maxMemoryAskUnits = 1 << 20
)

// MemoryUnits reports whether memory is advertised in fixed-size units.
func (c Config) MemoryUnits() bool { return c.MemoryUnitMB > 0 }

// ResourceName is the extended resource this configuration advertises to the kubelet.
func (c Config) ResourceName() string {
	if c.MemoryUnits() {
		return MemoryUnitResourceName
	}
	return ResourceName
}

// partition returns how many devices a GPU is split into, and the memory each one stands for.
func (c Config) partition(g PhysicalGPU) (count int, mb uint64, err error) {
	usable := g.TotalMemoryMB - c.ReserveHeadroomMB
	if !c.MemoryUnits() {
		mb = usable / uint64(c.SlicesPerGPU)
		if mb < 256 {
			return 0, 0, fmt.Errorf("gpu %d per-slice memory (%d MiB) below 256 MiB minimum", g.Index, mb)
		}
		return c.SlicesPerGPU, mb, nil
	}
	units := usable / c.MemoryUnitMB
	if units < 1 || units > maxUnitsPerGPU {
		return 0, 0, fmt.Errorf("gpu %d: %d MiB in units of %d MiB is %d units, want 1 to %d",
			g.Index, usable, c.MemoryUnitMB, units, maxUnitsPerGPU)
	}
	return int(units), c.MemoryUnitMB, nil
}

func (c Config) deviceID(gpu, n int) string {
	if c.MemoryUnits() {
		return fmt.Sprintf("open-vgpu-gpu%d-m%04d", gpu, n)
	}
	return fmt.Sprintf("open-vgpu-gpu%d-s%02d", gpu, n)
}

// unitsFor turns one container's request into a number of units, rounding the memory up.
// ok is false when the container asks for nothing the webhook has to translate.
func unitsFor(limits, annotations map[string]string, unitMB uint64) (units uint64, ok bool, err error) {
	req, matched, err := ParsePodGPURequest("", "", limits, annotations)
	if err != nil || !matched {
		return 0, matched, err
	}
	switch {
	case req.MemoryMBPerGPU == 0:
		return 0, true, errors.New("a GPU memory request needs a size in MiB (gpumem): a percentage, or no size at all, " +
			"depends on the GPU, and the node is not chosen yet")
	case req.Count > 1:
		return 0, true, fmt.Errorf("asks for %d GPUs: memory units always come from one GPU", req.Count)
	case req.UseGPUType != "" || len(req.UseGPUUUIDs) > 0 || len(req.NoUseGPUUUIDs) > 0:
		return 0, true, errors.New("GPU type and UUID annotations are not supported with memory units, select nodes with a nodeSelector instead")
	}
	units = req.MemoryMBPerGPU / unitMB
	if req.MemoryMBPerGPU%unitMB != 0 {
		units++
	}
	if units > maxMemoryAskUnits {
		return 0, true, fmt.Errorf("gpumem %d MiB is larger than any GPU", req.MemoryMBPerGPU)
	}
	return units, true, nil
}

// memoryUnitOps rewrites every container's GPU memory request into MemoryUnitResourceName.
// Pod annotations stand for the first container, and only when no container has limits of its own.
func memoryUnitOps(pod *partialPod, unitMB uint64) ([]jsonPatchOp, []string, error) {
	anyLimits := false
	for _, list := range [][]partialContainer{pod.Spec.Containers, pod.Spec.InitContainers} {
		for _, c := range list {
			anyLimits = anyLimits || asksWebhook(c.Resources.Limits)
		}
	}
	var ops []jsonPatchOp
	var warnings []string
	for _, group := range []struct {
		path       string
		containers []partialContainer
	}{{"/spec/containers", pod.Spec.Containers}, {"/spec/initContainers", pod.Spec.InitContainers}} {
		for i, c := range group.containers {
			fromAnnotations := !anyLimits && group.path == "/spec/containers" && i == 0
			if !asksWebhook(c.Resources.Limits) && !fromAnnotations {
				if strings.TrimSpace(c.Resources.Limits[ResourceName]) != "" {
					warnings = append(warnings, sliceWarning(c.Name))
				}
				continue
			}
			units, ok, err := unitsFor(c.Resources.Limits, pod.Metadata.Annotations, unitMB)
			if err != nil {
				return nil, nil, fmt.Errorf("container %q: %w", c.Name, err)
			}
			if !ok {
				if strings.TrimSpace(c.Resources.Limits[ResourceName]) != "" {
					warnings = append(warnings, sliceWarning(c.Name))
				}
				continue
			}
			for _, have := range []map[string]string{c.Resources.Limits, c.Resources.Requests} {
				if strings.TrimSpace(have[MemoryUnitResourceName]) != "" {
					return nil, nil, fmt.Errorf("container %q asks for both gpumem and %s, use one", c.Name, MemoryUnitResourceName)
				}
			}
			base := fmt.Sprintf("%s/%d/resources", group.path, i)
			ops = append(ops, resourceOps(base+"/limits", c.Resources.Limits, units)...)
			ops = append(ops, resourceOps(base+"/requests", c.Resources.Requests, units)...)
			for _, cores := range []string{"open-vgpu.ai/gpucores", "nvidia.com/gpucores"} {
				if c.Resources.Limits[cores] != "" || pod.Metadata.Annotations[cores] != "" {
					warnings = append(warnings, fmt.Sprintf("open-vgpu: container %q: %s is not reserved or enforced with memory units", c.Name, cores))
				}
			}
		}
	}
	for _, k := range []string{"open-vgpu.ai/scheduler-policy", "hami.io/node-scheduler-policy"} {
		if len(ops) > 0 && strings.EqualFold(strings.TrimSpace(pod.Metadata.Annotations[k]), string(PolicySpread)) {
			warnings = append(warnings, "open-vgpu: "+k+"=spread is ignored with memory units, pods are packed")
		}
	}
	return ops, warnings, nil
}

func sliceWarning(container string) string {
	return fmt.Sprintf("open-vgpu: container %q asks for %s, which nodes in memory-unit mode do not advertise; use open-vgpu.ai/gpumem",
		container, ResourceName)
}

// resourceOps swaps the webhook's resource names in one limits or requests map for the unit count.
func resourceOps(path string, have map[string]string, units uint64) []jsonPatchOp {
	want := strconv.FormatUint(units, 10)
	if have == nil {
		return []jsonPatchOp{{Op: "add", Path: path, Value: map[string]string{MemoryUnitResourceName: want}}}
	}
	var ops []jsonPatchOp
	for _, k := range append([]string{ResourceName}, webhookResources...) {
		if _, ok := have[k]; ok {
			ops = append(ops, jsonPatchOp{Op: "remove", Path: path + "/" + jsonPointerKey(k)})
		}
	}
	return append(ops, jsonPatchOp{Op: "add", Path: path + "/" + jsonPointerKey(MemoryUnitResourceName), Value: want})
}
