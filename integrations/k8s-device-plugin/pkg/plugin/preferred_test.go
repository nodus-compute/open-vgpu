package plugin

import (
	"context"
	"fmt"
	"strings"
	"testing"

	pluginapi "k8s.io/kubelet/pkg/apis/deviceplugin/v1beta1"
)

// The kubelet picks slices at random unless the plugin states a preference.
func TestPreferredSlicesStayOnOneGPU(t *testing.T) {
	alloc, err := NewAllocator([]PhysicalGPU{
		{Index: 0, UUID: "GPU-0", TotalMemoryMB: 81920},
		{Index: 1, UUID: "GPU-1", TotalMemoryMB: 81920},
		{Index: 2, UUID: "GPU-2", TotalMemoryMB: 81920},
	}, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	srv := NewServer(alloc)
	id := func(gpu, slice int) string { return fmt.Sprintf("open-vgpu-gpu%d-s%02d", gpu, slice) }
	all := func(gpus ...int) (ids []string) {
		for _, g := range gpus {
			for s := 0; s < 4; s++ {
				ids = append(ids, id(g, s))
			}
		}
		return ids
	}
	for name, tc := range map[string]struct {
		available, must []string
		size            int
		want            string
	}{
		"two on an empty node":          {all(0, 1, 2), nil, 2, id(0, 0) + "," + id(0, 1)},
		"packs onto the fullest GPU":    {append([]string{id(1, 2), id(1, 3)}, all(0, 2)...), nil, 2, id(1, 2) + "," + id(1, 3)},
		"skips a GPU that is too small": {append([]string{id(0, 3)}, all(1, 2)...), nil, 2, id(1, 0) + "," + id(1, 1)},
		"whole GPU":                     {append([]string{id(0, 0), id(1, 1)}, all(2)...), nil, 4, strings.Join(all(2), ",")},
		"follows what must be included": {all(0, 1, 2), []string{id(2, 3)}, 3, id(2, 0) + "," + id(2, 1) + "," + id(2, 3)},
		"larger than any GPU":           {append([]string{id(0, 0)}, all(1)...), nil, 5, id(0, 0) + "," + strings.Join(all(1), ",")},
		"unknown slices are ignored":    {[]string{"bogus", id(1, 0), id(1, 1)}, nil, 2, id(1, 0) + "," + id(1, 1)},
	} {
		if got := strings.Join(srv.PreferredSlices(tc.available, tc.must, tc.size), ","); got != tc.want {
			t.Errorf("%s: got %s, want %s", name, got, tc.want)
		}
	}
	// An unhealthy GPU is never preferred.
	srv.SetGPUHealth(0, false)
	if got := strings.Join(srv.PreferredSlices(all(0, 1), nil, 2), ","); got != id(1, 0)+","+id(1, 1) {
		t.Errorf("unhealthy GPU preferred: %s", got)
	}

	// And the kubelet is told to ask.
	kp := NewKubeletPlugin(srv, t.TempDir())
	if opts, _ := kp.GetDevicePluginOptions(context.Background(), nil); !opts.GetPreferredAllocationAvailable {
		t.Fatal("GetPreferredAllocation is not advertised, the kubelet will not call it")
	}
	resp, err := kp.GetPreferredAllocation(context.Background(), &pluginapi.PreferredAllocationRequest{
		ContainerRequests: []*pluginapi.ContainerPreferredAllocationRequest{{AvailableDeviceIDs: all(1, 2), AllocationSize: 2}},
	})
	if err != nil || strings.Join(resp.ContainerResponses[0].DeviceIDs, ",") != id(1, 0)+","+id(1, 1) {
		t.Fatalf("unexpected preferred allocation: %v %v", resp, err)
	}
}
