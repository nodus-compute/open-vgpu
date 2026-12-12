package plugin

import (
	"context"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	pluginapi "k8s.io/kubelet/pkg/apis/deviceplugin/v1beta1"
)

const (
	DefaultPluginSocket  = "/var/lib/kubelet/device-plugins/open-vgpu.sock"
	DefaultKubeletSocket = "/var/lib/kubelet/device-plugins/kubelet.sock"
)

// Server implements the Kubernetes Kubelet Device Plugin v1beta1 gRPC service.
type Server struct {
	pluginapi.UnimplementedDevicePluginServer
	allocator *Allocator
}

// NewServer constructs a Kubelet Device Plugin gRPC server backed by allocator.
func NewServer(allocator *Allocator) *Server {
	return &Server{allocator: allocator}
}

func (s *Server) GetDevicePluginOptions(ctx context.Context, _ *pluginapi.Empty) (*pluginapi.DevicePluginOptions, error) {
	return &pluginapi.DevicePluginOptions{PreStartRequired: false}, nil
}

func (s *Server) ListAndWatch(_ *pluginapi.Empty, stream pluginapi.DevicePlugin_ListAndWatchServer) error {
	devs := s.allocator.Devices()
	resp := &pluginapi.ListAndWatchResponse{
		Devices: make([]*pluginapi.Device, 0, len(devs)),
	}
	for _, d := range devs {
		health := pluginapi.Healthy
		if !d.Healthy {
			health = pluginapi.Unhealthy
		}
		resp.Devices = append(resp.Devices, &pluginapi.Device{
			ID:     d.ID,
			Health: health,
		})
	}
	if err := stream.Send(resp); err != nil {
		return err
	}
	<-stream.Context().Done()
	return nil
}

func (s *Server) Allocate(_ context.Context, req *pluginapi.AllocateRequest) (*pluginapi.AllocateResponse, error) {
	resp := &pluginapi.AllocateResponse{
		ContainerResponses: make([]*pluginapi.ContainerAllocateResponse, 0, len(req.ContainerRequests)),
	}
	for _, creq := range req.ContainerRequests {
		spec, err := s.allocator.Allocate(creq.DevicesIDs)
		if err != nil {
			return nil, err
		}
		mounts := make([]*pluginapi.Mount, 0, len(spec.Mounts))
		for _, m := range spec.Mounts {
			mounts = append(mounts, &pluginapi.Mount{
				ContainerPath: m.ContainerPath,
				HostPath:      m.HostPath,
				ReadOnly:      m.ReadOnly,
			})
		}
		devices := make([]*pluginapi.DeviceSpec, 0, len(spec.Devices))
		for _, d := range spec.Devices {
			devices = append(devices, &pluginapi.DeviceSpec{
				ContainerPath: d.ContainerPath,
				HostPath:      d.HostPath,
				Permissions:   d.Permissions,
			})
		}
		resp.ContainerResponses = append(resp.ContainerResponses, &pluginapi.ContainerAllocateResponse{
			Envs:    spec.Env,
			Mounts:  mounts,
			Devices: devices,
		})
	}
	return resp, nil
}

func (s *Server) PreStartContainer(_ context.Context, _ *pluginapi.PreStartContainerRequest) (*pluginapi.PreStartContainerResponse, error) {
	return &pluginapi.PreStartContainerResponse{}, nil
}

func (s *Server) GetPreferredAllocation(_ context.Context, _ *pluginapi.PreferredAllocationRequest) (*pluginapi.PreferredAllocationResponse, error) {
	return &pluginapi.PreferredAllocationResponse{}, nil
}

// Register announces this device plugin endpoint to kubelet.
func Register(ctx context.Context, kubeletSocketPath, endpoint string) error {
	conn, err := grpc.NewClient(
		"passthrough:///unix",
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithContextDialer(func(dctx context.Context, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(dctx, "unix", kubeletSocketPath)
		}),
	)
	if err != nil {
		return fmt.Errorf("dial kubelet socket %s: %w", kubeletSocketPath, err)
	}
	defer conn.Close()

	regCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	client := pluginapi.NewRegistrationClient(conn)
	_, err = client.Register(regCtx, &pluginapi.RegisterRequest{
		Version:      pluginapi.Version,
		Endpoint:     endpoint,
		ResourceName: ResourceName,
	})
	if err != nil {
		return fmt.Errorf("register %s with kubelet: %w", ResourceName, err)
	}
	return nil
}

// ServeAndRegister starts the Device Plugin gRPC Unix socket server, registers
// with kubelet, automatically re-registers if kubelet restarts (removing our
// socket file), and blocks until ctx is canceled.
func (s *Server) ServeAndRegister(ctx context.Context, socketPath, kubeletSocketPath string) error {
	if socketPath == "" {
		socketPath = DefaultPluginSocket
	}
	if kubeletSocketPath == "" {
		kubeletSocketPath = DefaultKubeletSocket
	}

	startInstance := func() (*grpc.Server, net.Listener, error) {
		if err := os.MkdirAll(filepath.Dir(socketPath), 0o755); err != nil {
			return nil, nil, fmt.Errorf("mkdir %s: %w", filepath.Dir(socketPath), err)
		}
		_ = os.Remove(socketPath)
		lis, err := net.Listen("unix", socketPath)
		if err != nil {
			return nil, nil, fmt.Errorf("listen unix %s: %w", socketPath, err)
		}
		grpcSrv := grpc.NewServer()
		pluginapi.RegisterDevicePluginServer(grpcSrv, s)
		go func() {
			_ = grpcSrv.Serve(lis)
		}()
		// Wait briefly for socket to accept connections before registering.
		if err := Register(ctx, kubeletSocketPath, filepath.Base(socketPath)); err != nil {
			grpcSrv.Stop()
			_ = lis.Close()
			_ = os.Remove(socketPath)
			return nil, nil, err
		}
		return grpcSrv, lis, nil
	}

	grpcSrv, lis, err := startInstance()
	if err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return err
	}
	defer func() {
		grpcSrv.Stop()
		_ = lis.Close()
		_ = os.Remove(socketPath)
	}()

	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
			// Kubelet removes plugin sockets on restart; detect and re-register cleanly.
			if _, statErr := os.Stat(socketPath); os.IsNotExist(statErr) {
				grpcSrv.Stop()
				_ = lis.Close()
				newSrv, newLis, rerr := startInstance()
				if rerr != nil {
					continue
				}
				grpcSrv, lis = newSrv, newLis
			}
		}
	}
}
