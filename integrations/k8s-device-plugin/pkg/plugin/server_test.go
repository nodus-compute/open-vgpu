package plugin

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	pluginapi "k8s.io/kubelet/pkg/apis/deviceplugin/v1beta1"
)

type fakeKubeletRegistrar struct {
	pluginapi.UnimplementedRegistrationServer
	mu   sync.Mutex
	reqs []*pluginapi.RegisterRequest
	ch   chan struct{}
}

func (f *fakeKubeletRegistrar) Register(_ context.Context, req *pluginapi.RegisterRequest) (*pluginapi.Empty, error) {
	f.mu.Lock()
	f.reqs = append(f.reqs, req)
	f.mu.Unlock()
	select {
	case f.ch <- struct{}{}:
	default:
	}
	return &pluginapi.Empty{}, nil
}

func TestDevicePluginGRPCServerLifecycle(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "ovgpu-*")
	if err != nil {
		t.Fatalf("MkdirTemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	kubeletSock := filepath.Join(dir, "kubelet.sock")
	pluginSock := filepath.Join(dir, "open-vgpu.sock")

	regLis, err := net.Listen("unix", kubeletSock)
	if err != nil {
		t.Fatalf("listen kubelet mock: %v", err)
	}
	defer regLis.Close()

	regSrv := grpc.NewServer()
	fakeReg := &fakeKubeletRegistrar{ch: make(chan struct{}, 2)}
	pluginapi.RegisterRegistrationServer(regSrv, fakeReg)
	go func() { _ = regSrv.Serve(regLis) }()
	defer regSrv.Stop()

	alloc, err := NewAllocator(
		[]PhysicalGPU{{Index: 0, UUID: "GPU-test-0", Name: "NVIDIA H100", TotalMemoryMB: 81920}},
		Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024, UseInterpose: true, WorkloadClass: "serving"},
	)
	if err != nil {
		t.Fatalf("NewAllocator: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	srv := NewServer(alloc)
	errCh := make(chan error, 1)
	go func() {
		errCh <- srv.ServeAndRegister(ctx, pluginSock, kubeletSock)
	}()

	select {
	case <-fakeReg.ch:
	case err := <-errCh:
		t.Fatalf("ServeAndRegister failed early: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for plugin registration with fake kubelet")
	}

	fakeReg.mu.Lock()
	if len(fakeReg.reqs) != 1 || fakeReg.reqs[0].ResourceName != ResourceName || fakeReg.reqs[0].Endpoint != "open-vgpu.sock" {
		t.Fatalf("unexpected registration request: %+v", fakeReg.reqs)
	}
	fakeReg.mu.Unlock()

	conn, err := grpc.NewClient(
		"passthrough:///unix",
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithContextDialer(func(dctx context.Context, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(dctx, "unix", pluginSock)
		}),
	)
	if err != nil {
		t.Fatalf("dial plugin socket: %v", err)
	}
	defer conn.Close()
	client := pluginapi.NewDevicePluginClient(conn)

	opts, err := client.GetDevicePluginOptions(ctx, &pluginapi.Empty{})
	if err != nil || opts == nil {
		t.Fatalf("GetDevicePluginOptions failed: %v", err)
	}

	watchCtx, watchCancel := context.WithCancel(ctx)
	stream, err := client.ListAndWatch(watchCtx, &pluginapi.Empty{})
	if err != nil {
		t.Fatalf("ListAndWatch failed: %v", err)
	}
	listResp, err := stream.Recv()
	if err != nil {
		t.Fatalf("ListAndWatch Recv failed: %v", err)
	}
	if len(listResp.Devices) != 4 {
		t.Fatalf("expected 4 advertised virtual devices, got %d", len(listResp.Devices))
	}
	watchCancel()

	allocResp, err := client.Allocate(ctx, &pluginapi.AllocateRequest{
		ContainerRequests: []*pluginapi.ContainerAllocateRequest{
			{DevicesIDs: []string{"open-vgpu-gpu0-s00"}},
		},
	})
	if err != nil {
		t.Fatalf("Allocate failed: %v", err)
	}
	if len(allocResp.ContainerResponses) != 1 {
		t.Fatalf("expected 1 container response, got %d", len(allocResp.ContainerResponses))
	}
	cr := allocResp.ContainerResponses[0]
	if cr.Envs["LD_PRELOAD"] != DefaultInterposeContainerPath || cr.Envs["NODUS_MEM_LIMIT_MB"] != "20224" {
		t.Fatalf("unexpected container envs: %+v", cr.Envs)
	}

	// Unknown device ID must fail closed
	if _, err := client.Allocate(ctx, &pluginapi.AllocateRequest{
		ContainerRequests: []*pluginapi.ContainerAllocateRequest{{DevicesIDs: []string{"nonexistent"}}},
	}); err == nil {
		t.Fatal("expected Allocate to fail for unknown device ID")
	}

	cancel()
	select {
	case err := <-errCh:
		if err != nil {
			t.Fatalf("ServeAndRegister returned error on cancel: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("ServeAndRegister did not exit on context cancel")
	}
}

func TestStageLibrariesAtomicWithSymlinks(t *testing.T) {
	src := t.TempDir()
	dst := t.TempDir()
	if err := os.WriteFile(filepath.Join(src, "libopen_vgpu.so"), []byte("ELF-open-vgpu"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("libopen_vgpu.so", filepath.Join(src, "libopen_vgpu.so.1")); err != nil {
		t.Fatal(err)
	}
	if err := StageLibraries(src, dst); err != nil {
		t.Fatalf("StageLibraries failed: %v", err)
	}
	got, err := os.ReadFile(filepath.Join(dst, "libopen_vgpu.so"))
	if err != nil || string(got) != "ELF-open-vgpu" {
		t.Fatalf("unexpected staged file: %q err=%v", string(got), err)
	}
	linkTarget, err := os.Readlink(filepath.Join(dst, "libopen_vgpu.so.1"))
	if err != nil || linkTarget != "libopen_vgpu.so" {
		t.Fatalf("unexpected staged symlink: %q err=%v", linkTarget, err)
	}
}
