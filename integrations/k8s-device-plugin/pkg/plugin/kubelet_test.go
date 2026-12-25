package plugin

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	pluginapi "k8s.io/kubelet/pkg/apis/deviceplugin/v1beta1"
)

// fakeKubelet serves the Registration API on kubelet.sock, like the real kubelet does.
type fakeKubelet struct {
	gs       *grpc.Server
	requests chan *pluginapi.RegisterRequest
}

func (f *fakeKubelet) Register(_ context.Context, r *pluginapi.RegisterRequest) (*pluginapi.Empty, error) {
	f.requests <- r
	return &pluginapi.Empty{}, nil
}

func startFakeKubelet(t *testing.T, dir string) *fakeKubelet {
	t.Helper()
	ln, err := net.Listen("unix", filepath.Join(dir, "kubelet.sock"))
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	f := &fakeKubelet{gs: grpc.NewServer(), requests: make(chan *pluginapi.RegisterRequest, 8)}
	pluginapi.RegisterRegistrationServer(f.gs, f)
	go func() { _ = f.gs.Serve(ln) }()
	t.Cleanup(f.gs.Stop)
	return f
}

func (f *fakeKubelet) waitRegister(t *testing.T) *pluginapi.RegisterRequest {
	t.Helper()
	select {
	case r := <-f.requests:
		return r
	case <-time.After(10 * time.Second):
		t.Fatal("plugin did not register")
		return nil
	}
}

func startKubeletPlugin(t *testing.T, dir string) (*Server, *KubeletPlugin, func()) {
	t.Helper()
	alloc, err := NewAllocator([]PhysicalGPU{
		{Index: 0, UUID: "GPU-0", TotalMemoryMB: 81920},
		{Index: 1, UUID: "GPU-1", TotalMemoryMB: 81920},
	}, Config{SlicesPerGPU: 2, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}
	srv := NewServer(alloc)
	kp := NewKubeletPlugin(srv, dir)
	kp.poll = 20 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- kp.Run(ctx) }()
	stopped := false
	stop := func() {
		if stopped {
			return
		}
		stopped = true
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("Run: %v", err)
			}
		case <-time.After(10 * time.Second):
			t.Error("Run did not stop")
		}
	}
	t.Cleanup(stop)
	return srv, kp, stop
}

func dialPlugin(t *testing.T, sock string) pluginapi.DevicePluginClient {
	t.Helper()
	conn, err := grpc.NewClient("unix:"+sock, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return pluginapi.NewDevicePluginClient(conn)
}

func recvHealth(t *testing.T, s pluginapi.DevicePlugin_ListAndWatchClient) map[string]string {
	t.Helper()
	resp, err := s.Recv()
	if err != nil {
		t.Fatalf("ListAndWatch: %v", err)
	}
	got := map[string]string{}
	for _, d := range resp.Devices {
		got[d.ID] = d.Health
	}
	return got
}

// socketDir is a short temporary directory for unix sockets. t.TempDir() on macOS lives under
// /var/folders/..., which takes a socket path past the 104-byte sun_path limit.
func socketDir(t *testing.T) string {
	dir, err := os.MkdirTemp("/tmp", "ovg")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

func TestKubeletRegisterListAndAllocate(t *testing.T) {
	dir := socketDir(t)
	kubelet := startFakeKubelet(t, dir)
	srv, kp, stop := startKubeletPlugin(t, dir)

	r := kubelet.waitRegister(t)
	if r.Version != "v1beta1" || r.Endpoint != "open-vgpu.sock" || r.ResourceName != "open-vgpu.ai/gpu" {
		t.Fatalf("unexpected registration: %+v", r)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	client := dialPlugin(t, kp.SocketPath())
	stream, err := client.ListAndWatch(ctx, &pluginapi.Empty{})
	if err != nil {
		t.Fatalf("ListAndWatch: %v", err)
	}
	got := recvHealth(t, stream)
	if len(got) != 4 || got["open-vgpu-gpu0-s00"] != pluginapi.Healthy || got["open-vgpu-gpu1-s01"] != pluginapi.Healthy {
		t.Fatalf("unexpected first device list: %v", got)
	}

	// One response per container, with the same limits the allocator computes.
	resp, err := client.Allocate(ctx, &pluginapi.AllocateRequest{ContainerRequests: []*pluginapi.ContainerAllocateRequest{
		{DevicesIDs: []string{"open-vgpu-gpu0-s00"}},
		{DevicesIDs: []string{"open-vgpu-gpu1-s01", "open-vgpu-gpu1-s00"}},
	}})
	if err != nil {
		t.Fatalf("Allocate: %v", err)
	}
	if len(resp.ContainerResponses) != 2 {
		t.Fatalf("expected 2 container responses, got %d", len(resp.ContainerResponses))
	}
	first, second := resp.ContainerResponses[0], resp.ContainerResponses[1]
	if first.Envs["VGPU_MEM_LIMIT_MB"] != "40448" || second.Envs["VGPU_MEM_LIMIT_MB"] != "80896" {
		t.Fatalf("unexpected limits: %v / %v", first.Envs, second.Envs)
	}
	if len(first.Mounts) != 1 || !first.Mounts[0].ReadOnly || first.Mounts[0].ContainerPath != DefaultContainerShimPath {
		t.Fatalf("unexpected mounts: %v", first.Mounts)
	}
	if len(second.Devices) != 4 || second.Devices[0].HostPath != "/dev/nvidia1" || second.Devices[0].Permissions != "rw" {
		t.Fatalf("unexpected devices: %v", second.Devices)
	}

	// A failed GPU is pushed to the kubelet, its sibling stays healthy, and it is no longer allocatable.
	srv.SetGPUHealth(1, false)
	got = recvHealth(t, stream)
	if got["open-vgpu-gpu1-s00"] != pluginapi.Unhealthy || got["open-vgpu-gpu0-s00"] != pluginapi.Healthy {
		t.Fatalf("health change not streamed: %v", got)
	}
	_, err = client.Allocate(ctx, &pluginapi.AllocateRequest{ContainerRequests: []*pluginapi.ContainerAllocateRequest{
		{DevicesIDs: []string{"open-vgpu-gpu1-s00"}},
	}})
	if status.Code(err) != codes.FailedPrecondition {
		t.Fatalf("expected allocation on an unhealthy GPU to be refused, got %v", err)
	}
	srv.SetGPUHealth(1, true)
	if got = recvHealth(t, stream); got["open-vgpu-gpu1-s00"] != pluginapi.Healthy {
		t.Fatalf("recovery not streamed: %v", got)
	}

	stop() // must return with the stream still open, and clean up the socket
	if _, err := os.Stat(kp.SocketPath()); !os.IsNotExist(err) {
		t.Fatalf("socket left behind: %v", err)
	}
}

func TestKubeletPluginWaitsForKubelet(t *testing.T) {
	dir := socketDir(t)
	// A socket file left by a killed plugin must not stop the new one.
	if err := os.WriteFile(filepath.Join(dir, KubeletSocketName), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	startKubeletPlugin(t, dir)
	time.Sleep(100 * time.Millisecond)
	startFakeKubelet(t, dir).waitRegister(t)
}

func TestKubeletRestartRegistersAgain(t *testing.T) {
	dir := socketDir(t)
	first := startFakeKubelet(t, dir)
	_, kp, _ := startKubeletPlugin(t, dir)
	first.waitRegister(t)

	// On start the kubelet deletes every socket in the directory, then creates its own.
	first.gs.Stop()
	_ = os.Remove(kp.SocketPath())
	second := startFakeKubelet(t, dir)
	second.waitRegister(t)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	stream, err := dialPlugin(t, kp.SocketPath()).ListAndWatch(ctx, &pluginapi.Empty{})
	if err != nil {
		t.Fatalf("ListAndWatch: %v", err)
	}
	if got := recvHealth(t, stream); len(got) != 4 {
		t.Fatalf("expected 4 slices after the restart, got %v", got)
	}

	// kubelet.sock replaced while the plugin's own socket survives.
	second.gs.Stop()
	startFakeKubelet(t, dir).waitRegister(t)
}
