package plugin

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	pluginapi "k8s.io/kubelet/pkg/apis/deviceplugin/v1beta1"
)

// KubeletSocketName is the endpoint the plugin creates inside the kubelet device-plugin directory.
const KubeletSocketName = "open-vgpu.sock"

const (
	defaultKubeletPoll  = time.Second
	kubeletRegisterWait = 5 * time.Second
)

// KubeletPlugin serves the kubelet v1beta1 DevicePlugin gRPC API on top of a Server, and keeps the
// plugin registered across kubelet restarts.
type KubeletPlugin struct {
	srv  *Server
	dir  string
	poll time.Duration
	// splitWait delays the refusal of units on several GPUs, see defaultSplitWait.
	splitWait time.Duration
}

var _ pluginapi.DevicePluginServer = (*KubeletPlugin)(nil)

// NewKubeletPlugin binds srv to a kubelet device-plugin directory (normally
// /var/lib/kubelet/device-plugins/).
func NewKubeletPlugin(srv *Server, dir string) *KubeletPlugin {
	return &KubeletPlugin{srv: srv, dir: dir, poll: defaultKubeletPoll, splitWait: defaultSplitWait}
}

// SocketPath is the Unix socket the kubelet calls back on.
func (k *KubeletPlugin) SocketPath() string {
	return filepath.Join(k.dir, KubeletSocketName)
}

func (k *KubeletPlugin) kubeletSocket() string {
	return filepath.Join(k.dir, filepath.Base(pluginapi.KubeletSocket))
}

// Run serves and registers the plugin until ctx is cancelled. Failures are retried, because the
// kubelet may start after the plugin or be restarted at any time.
func (k *KubeletPlugin) Run(ctx context.Context) error {
	lastErr := ""
	for {
		err := k.serve(ctx)
		if ctx.Err() != nil {
			return nil
		}
		if err == nil {
			lastErr = ""
			log.Printf("kubelet restarted, registering %s again", k.srv.ResourceName())
			continue
		}
		if err.Error() != lastErr { // a stopped kubelet would otherwise log on every poll
			lastErr = err.Error()
			log.Printf("kubelet device plugin: %v (retrying)", err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(k.poll):
		}
	}
}

// serve runs one registration. It returns nil when the kubelet was restarted or ctx was cancelled.
func (k *KubeletPlugin) serve(ctx context.Context) error {
	sock := k.SocketPath()
	if err := os.Remove(sock); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	ln, err := net.Listen("unix", sock)
	if err != nil {
		return err
	}
	gs := grpc.NewServer()
	defer gs.Stop() // also ends open ListAndWatch streams and removes the socket
	pluginapi.RegisterDevicePluginServer(gs, k)
	served := make(chan error, 1)
	go func() { served <- gs.Serve(ln) }()

	if err := os.Chmod(sock, 0o600); err != nil {
		return err
	}
	own, err := os.Stat(sock)
	if err != nil {
		return err
	}
	// Stat before registering: a kubelet that restarts in between is then seen as a change.
	kubelet, err := os.Stat(k.kubeletSocket())
	if err != nil {
		return err
	}
	if err := k.register(ctx); err != nil {
		return err
	}
	log.Printf("registered %s with the kubelet (%d devices)", k.srv.ResourceName(), len(k.srv.SnapshotDevices()))

	tick := time.NewTicker(k.poll)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case err := <-served:
			return fmt.Errorf("gRPC server stopped: %w", err)
		case <-tick.C:
			// A starting kubelet empties this directory and creates a new kubelet.sock.
			if !sameSocket(sock, own) || !sameSocket(k.kubeletSocket(), kubelet) {
				return nil
			}
		}
	}
}

// sameSocket also compares the modification time, because inode numbers are reused.
func sameSocket(path string, want os.FileInfo) bool {
	got, err := os.Stat(path)
	return err == nil && os.SameFile(got, want) && got.ModTime().Equal(want.ModTime())
}

func (k *KubeletPlugin) register(ctx context.Context) error {
	conn, err := grpc.NewClient("unix:"+k.kubeletSocket(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		return err
	}
	defer conn.Close()
	ctx, cancel := context.WithTimeout(ctx, kubeletRegisterWait)
	defer cancel()
	_, err = pluginapi.NewRegistrationClient(conn).Register(ctx, &pluginapi.RegisterRequest{
		Version:      pluginapi.Version,
		Endpoint:     KubeletSocketName,
		ResourceName: k.srv.ResourceName(),
		Options:      kubeletOptions(),
	})
	if err != nil {
		return fmt.Errorf("register with kubelet: %w", err)
	}
	return nil
}

// kubeletOptions asks the kubelet to call GetPreferredAllocation. Without it the kubelet picks
// slices at random, and a container asking for several gets them spread over several GPUs.
func kubeletOptions() *pluginapi.DevicePluginOptions {
	return &pluginapi.DevicePluginOptions{GetPreferredAllocationAvailable: true}
}

// GetDevicePluginOptions reports the optional calls the plugin serves.
func (k *KubeletPlugin) GetDevicePluginOptions(context.Context, *pluginapi.Empty) (*pluginapi.DevicePluginOptions, error) {
	return kubeletOptions(), nil
}

// ListAndWatch sends the full slice list, then sends it again whenever a GPU changes health or units are
// withheld. The kubelet has no other word for a device it must not hand out than unhealthy.
func (k *KubeletPlugin) ListAndWatch(_ *pluginapi.Empty, stream pluginapi.DevicePlugin_ListAndWatchServer) error {
	for {
		changed := k.srv.devicesChanged() // taken before the snapshot so no change is missed
		devs := k.srv.SnapshotDevices()
		withheld := k.srv.withheldUnits()
		resp := &pluginapi.ListAndWatchResponse{Devices: make([]*pluginapi.Device, 0, len(devs))}
		for _, d := range devs {
			health := pluginapi.Healthy
			if !d.Healthy || withheld[d.ID] {
				health = pluginapi.Unhealthy
			}
			resp.Devices = append(resp.Devices, &pluginapi.Device{ID: d.ID, Health: health})
		}
		if err := stream.Send(resp); err != nil {
			return err
		}
		select {
		case <-stream.Context().Done():
			return nil
		case <-changed:
		}
	}
}

// Allocate returns the env, shim mount and device nodes for each container in the request.
func (k *KubeletPlugin) Allocate(ctx context.Context, req *pluginapi.AllocateRequest) (*pluginapi.AllocateResponse, error) {
	resp := &pluginapi.AllocateResponse{}
	for _, c := range req.ContainerRequests {
		spec, err := k.srv.AllocateSafe(c.DevicesIDs)
		if errors.Is(err, errSplitUnits) {
			k.srv.unitsRefused(c.DevicesIDs)
			select {
			case <-ctx.Done():
			case <-time.After(k.splitWait):
			}
		}
		if err != nil {
			return nil, status.Error(codes.FailedPrecondition, err.Error())
		}
		k.srv.unitsGranted(c.DevicesIDs)
		out := &pluginapi.ContainerAllocateResponse{Envs: spec.Env}
		for _, m := range spec.Mounts {
			out.Mounts = append(out.Mounts, &pluginapi.Mount{
				ContainerPath: m.ContainerPath,
				HostPath:      m.HostPath,
				ReadOnly:      m.ReadOnly,
			})
		}
		for _, d := range spec.Devices {
			out.Devices = append(out.Devices, &pluginapi.DeviceSpec{
				ContainerPath: d.ContainerPath,
				HostPath:      d.HostPath,
				Permissions:   d.Permissions,
			})
		}
		resp.ContainerResponses = append(resp.ContainerResponses, out)
	}
	return resp, nil
}

// GetPreferredAllocation tells the kubelet which of the free slices to give a container, so that
// a request for several slices lands on one GPU whenever one GPU has enough of them.
func (k *KubeletPlugin) GetPreferredAllocation(_ context.Context, req *pluginapi.PreferredAllocationRequest) (*pluginapi.PreferredAllocationResponse, error) {
	resp := &pluginapi.PreferredAllocationResponse{}
	for _, c := range req.ContainerRequests {
		k.srv.noteFreeUnits(c.AvailableDeviceIDs)
		resp.ContainerResponses = append(resp.ContainerResponses, &pluginapi.ContainerPreferredAllocationResponse{
			DeviceIDs: k.srv.PreferredSlices(c.AvailableDeviceIDs, c.MustIncludeDeviceIDs, int(c.AllocationSize)),
		})
	}
	return resp, nil
}

// PreStartContainer is not advertised in the options, so the kubelet does not call it.
func (k *KubeletPlugin) PreStartContainer(context.Context, *pluginapi.PreStartContainerRequest) (*pluginapi.PreStartContainerResponse, error) {
	return &pluginapi.PreStartContainerResponse{}, nil
}
