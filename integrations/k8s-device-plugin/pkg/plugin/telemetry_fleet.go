package plugin

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const (
	// PluginVersion is the open-vgpu Kubernetes Device Plugin release version reported in fleet & telemetry payloads.
	PluginVersion = "0.4.0"

	// FleetNodeSchema is the cross-swarm node snapshot JSON schema identifier.
	FleetNodeSchema = "open_vgpu.fleet.node.v1"

	// TelemetrySchema is the anonymous opt-out heartbeat JSON schema identifier.
	TelemetrySchema = "open_vgpu.telemetry.v1"

	// DefaultHubURL is the default Nodus Compute fleet control-plane base URL.
	DefaultHubURL = "https://vgpu.nodus-compute.ai"

	// DefaultTelemetryURL is the default anonymous heartbeat ping endpoint.
	DefaultTelemetryURL = "https://vgpu.nodus-compute.ai/api/v1/telemetry/ping"

	// DefaultFleetSyncInterval is the default background push cadence when OPEN_VGPU_FLEET_TOKEN is configured.
	DefaultFleetSyncInterval = 15 * time.Second

	// DefaultTelemetryInterval is the default anonymous heartbeat cadence (every 6 hours).
	DefaultTelemetryInterval = 6 * time.Hour

	telemetryHTTPTimeout = 1500 * time.Millisecond
	fleetSyncHTTPTimeout = 5 * time.Second
)

// FleetSliceSnapshot describes one scheduled fractional Pod slice on a physical GPU
// in the cross-swarm open_vgpu.fleet.node.v1 schema.
type FleetSliceSnapshot struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Owner      string `json:"owner"`
	MemLimitMB uint64 `json:"mem_limit_mb"`
	MemUsedMB  uint64 `json:"mem_used_mb"`
	ComputePct int    `json:"compute_pct"`
	State      string `json:"state"`
	Policy     string `json:"policy"`
}

// FleetGPUSnapshot describes one physical GPU and its active fractional Pod slices
// in the cross-swarm open_vgpu.fleet.node.v1 schema.
type FleetGPUSnapshot struct {
	Index              int                  `json:"index"`
	UUID               string               `json:"uuid"`
	Name               string               `json:"name"`
	TotalMB            uint64               `json:"total_mb"`
	AllocatableMB      uint64               `json:"allocatable_mb"`
	ReservedMB         uint64               `json:"reserved_mb"`
	UsedMB             uint64               `json:"used_mb"`
	FreeMB             uint64               `json:"free_mb"`
	ComputeReservedPct int                  `json:"compute_reserved_pct"`
	UtilizationPct     int                  `json:"utilization_pct"`
	TemperatureC       int                  `json:"temperature_c"`
	PowerW             int                  `json:"power_w"`
	NUMANode           int                  `json:"numa_node"`
	Healthy            bool                 `json:"healthy"`
	Slices             []FleetSliceSnapshot `json:"slices"`
}

// FleetNodeSnapshot implements the cross-swarm open_vgpu.fleet.node.v1 JSON payload.
type FleetNodeSnapshot struct {
	Schema     string             `json:"schema"`
	NodeID     string             `json:"node_id"`
	Hostname   string             `json:"hostname"`
	Surface    string             `json:"surface"`
	Version    string             `json:"version"`
	Tier       string             `json:"tier"`
	ObservedAt int64              `json:"observed_at"`
	Denials    uint64             `json:"denials"`
	GPUs       []FleetGPUSnapshot `json:"gpus"`
}

// TelemetryPayload implements the opt-out anonymous open_vgpu.telemetry.v1 heartbeat JSON payload.
type TelemetryPayload struct {
	Schema       string   `json:"schema"`
	InstallID    string   `json:"install_id"`
	Version      string   `json:"version"`
	Surface      string   `json:"surface"`
	Command      string   `json:"command"`
	OS           string   `json:"os"`
	Arch         string   `json:"arch"`
	GPUCount     int      `json:"gpu_count"`
	GPUModels    []string `json:"gpu_models"`
	TotalVRAMMiB uint64   `json:"total_vram_mib"`
	ActiveSlices int      `json:"active_slices"`
	Tier         string   `json:"tier"`
	CI           bool     `json:"ci"`
}

func isTruthyEnv(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func isCIEnv(getenv func(string) string) bool {
	if getenv == nil {
		getenv = os.Getenv
	}
	for _, key := range []string{"CI", "GITHUB_ACTIONS", "GITLAB_CI", "BUILDKITE", "JENKINS_URL"} {
		v := strings.ToLower(strings.TrimSpace(getenv(key)))
		if v != "" && v != "0" && v != "false" && v != "no" && v != "off" {
			return true
		}
	}
	return false
}

// IsTelemetryOptedOut returns true when ANY supported opt-out environment variable
// (OPEN_VGPU_NO_ANALYTICS, OPEN_VGPU_NO_TELEMETRY, DO_NOT_TRACK, or SCARF_NO_ANALYTICS) is truthy ("1", "true", "yes", "on").
func IsTelemetryOptedOut(getenv func(string) string) bool {
	if getenv == nil {
		getenv = os.Getenv
	}
	for _, key := range []string{"OPEN_VGPU_NO_ANALYTICS", "OPEN_VGPU_NO_TELEMETRY", "DO_NOT_TRACK", "SCARF_NO_ANALYTICS"} {
		if isTruthyEnv(getenv(key)) {
			return true
		}
	}
	return false
}

func resolveNodeName(nodeName string, getenv func(string) string) string {
	if v := strings.TrimSpace(nodeName); v != "" {
		return v
	}
	if getenv == nil {
		getenv = os.Getenv
	}
	if v := strings.TrimSpace(getenv("NODE_NAME")); v != "" {
		return v
	}
	if h, err := os.Hostname(); err == nil {
		if v := strings.TrimSpace(h); v != "" {
			return v
		}
	}
	return "k8s-node"
}

func (s *Server) schedulerSummarySafe() ([]GPUStatusSummary, []PodScheduleDecision) {
	if s.sched != nil {
		return s.sched.Summary()
	}
	if s.alloc == nil {
		return nil, nil
	}
	s.mu.RLock()
	healthCopy := make(map[int]bool, len(s.health))
	for k, v := range s.health {
		healthCopy[k] = v
	}
	s.mu.RUnlock()

	cfg := s.alloc.Config()
	phys := s.alloc.PhysicalGPUs()
	out := make([]GPUStatusSummary, 0, len(phys))
	for _, g := range phys {
		healthy := true
		if h, ok := healthCopy[g.Index]; ok {
			healthy = h
		}
		allocMB := uint64(0)
		if g.TotalMemoryMB > cfg.ReserveHeadroomMB {
			allocMB = g.TotalMemoryMB - cfg.ReserveHeadroomMB
		}
		out = append(out, GPUStatusSummary{
			Index:         g.Index,
			UUID:          g.UUID,
			Name:          g.Name,
			Healthy:       healthy,
			TotalMemoryMB: g.TotalMemoryMB,
			AllocatableMB: allocMB,
			FreeMB:        allocMB,
			NUMANode:      g.NUMANode,
			NVLinkPeers:   append([]int(nil), g.NVLinkPeers...),
		})
	}
	return out, nil
}

// BuildFleetNodeSnapshot assembles a live open_vgpu.fleet.node.v1 snapshot for this Kubernetes node.
func (s *Server) BuildFleetNodeSnapshot(nodeName string) FleetNodeSnapshot {
	resolved := resolveNodeName(nodeName, os.Getenv)
	gpuSummaries, pods := s.schedulerSummarySafe()

	s.mu.RLock()
	denials := s.denials
	s.mu.RUnlock()

	slicesByGPU := make(map[int][]FleetSliceSnapshot, len(gpuSummaries))
	for _, p := range pods {
		podName := strings.TrimSpace(p.PodName)
		if podName == "" {
			podName = p.PodUID
		}
		pol := strings.TrimSpace(p.Policy)
		if pol == "" {
			pol = string(PolicyBinpack)
		}
		for pos, gpuIdx := range p.GPUIndices {
			var memLimit uint64
			if pos < len(p.MemoryMBPerGPU) {
				memLimit = p.MemoryMBPerGPU[pos]
			}
			sliceID := p.PodUID
			if len(p.GPUIndices) > 1 {
				sliceID = fmt.Sprintf("%s-gpu%d", p.PodUID, gpuIdx)
			}
			slicesByGPU[gpuIdx] = append(slicesByGPU[gpuIdx], FleetSliceSnapshot{
				ID:         sliceID,
				Name:       podName,
				Owner:      "pod/" + podName,
				MemLimitMB: memLimit,
				MemUsedMB:  memLimit,
				ComputePct: p.ComputePctPerGPU,
				State:      "running",
				Policy:     pol,
			})
		}
	}

	fleetGPUs := make([]FleetGPUSnapshot, 0, len(gpuSummaries))
	for _, g := range gpuSummaries {
		slices := slicesByGPU[g.Index]
		if slices == nil {
			slices = []FleetSliceSnapshot{}
		}
		computePct := g.ReservedCores
		if computePct < 0 {
			computePct = 0
		}
		fleetGPUs = append(fleetGPUs, FleetGPUSnapshot{
			Index:              g.Index,
			UUID:               g.UUID,
			Name:               g.Name,
			TotalMB:            g.TotalMemoryMB,
			AllocatableMB:      g.AllocatableMB,
			ReservedMB:         g.ReservedMB,
			UsedMB:             g.ReservedMB,
			FreeMB:             g.FreeMB,
			ComputeReservedPct: computePct,
			UtilizationPct:     computePct,
			TemperatureC:       0,
			PowerW:             0,
			NUMANode:           g.NUMANode,
			Healthy:            g.Healthy,
			Slices:             slices,
		})
	}

	return FleetNodeSnapshot{
		Schema:     FleetNodeSchema,
		NodeID:     resolved,
		Hostname:   resolved,
		Surface:    "k8s_plugin",
		Version:    PluginVersion,
		Tier:       "oss",
		ObservedAt: time.Now().Unix(),
		Denials:    denials,
		GPUs:       fleetGPUs,
	}
}

func denyRedirects(_ *http.Request, _ []*http.Request) error {
	return http.ErrUseLastResponse
}

func newHardenedHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout:       timeout,
		CheckRedirect: denyRedirects,
		Transport: &http.Transport{
			Proxy: nil,
			TLSClientConfig: &tls.Config{
				MinVersion: tls.VersionTLS13,
			},
		},
	}
}

func withNoRedirectClient(client *http.Client, timeout time.Duration) *http.Client {
	if client == nil {
		return newHardenedHTTPClient(timeout)
	}
	if client.CheckRedirect != nil {
		return client
	}
	cloned := *client
	cloned.CheckRedirect = denyRedirects
	return &cloned
}

func isLoopbackHost(host string) bool {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "localhost", "127.0.0.1", "::1":
		return true
	default:
		return false
	}
}

func validateOutboundEndpointURL(rawURL string) (string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", errors.New("outbound endpoint URL is empty")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid endpoint URL %q: %w", trimmed, err)
	}
	if parsed.User != nil {
		return "", errors.New("endpoint URL must not embed credentials")
	}
	host := parsed.Hostname()
	if host == "" {
		return "", fmt.Errorf("endpoint URL %q is missing a host", trimmed)
	}
	switch strings.ToLower(parsed.Scheme) {
	case "https":
		return parsed.String(), nil
	case "http":
		if isLoopbackHost(host) {
			return parsed.String(), nil
		}
		return "", fmt.Errorf("refusing cleartext http:// endpoint for non-loopback host %q", host)
	default:
		return "", fmt.Errorf("unsupported endpoint URL scheme %q", parsed.Scheme)
	}
}

func resolveFleetSyncEndpoint(endpointURL string) (string, error) {
	raw := strings.TrimSpace(endpointURL)
	if raw == "" {
		raw = strings.TrimSpace(os.Getenv("OPEN_VGPU_HUB_URL"))
	}
	if raw == "" {
		raw = DefaultHubURL
	}
	validated, err := validateOutboundEndpointURL(raw)
	if err != nil {
		return "", err
	}
	parsed, err := url.Parse(validated)
	if err != nil {
		return "", err
	}
	if parsed.Path == "" || parsed.Path == "/" {
		parsed.Path = "/api/v1/fleet/sync"
	}
	return parsed.String(), nil
}

// PushFleetSyncOnce posts a single open_vgpu.fleet.node.v1 snapshot to {hub}/api/v1/fleet/sync
// authenticated with `Authorization: Bearer <writeToken>`.
func (s *Server) PushFleetSyncOnce(ctx context.Context, endpointURL, writeToken, nodeName string, client *http.Client) error {
	tok := strings.TrimSpace(writeToken)
	if tok == "" {
		return errors.New("fleet sync write token is empty")
	}
	target, err := resolveFleetSyncEndpoint(endpointURL)
	if err != nil {
		return err
	}
	client = withNoRedirectClient(client, fleetSyncHTTPTimeout)
	snap := s.BuildFleetNodeSnapshot(nodeName)
	raw, err := json.Marshal(snap)
	if err != nil {
		return fmt.Errorf("marshal fleet snapshot: %w", err)
	}
	reqCtx, cancel := context.WithTimeout(ctx, fleetSyncHTTPTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, target, bytes.NewReader(raw))
	if err != nil {
		return fmt.Errorf("build fleet sync request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("User-Agent", "open-vgpu-k8s-plugin/"+PluginVersion)

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("post fleet sync: %w", err)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("fleet sync endpoint returned HTTP %d", resp.StatusCode)
	}
	return nil
}

// StartFleetSyncLoop runs a background goroutine pushing node snapshots every `interval` (default 15s)
// whenever `writeToken` is non-empty. Network or HTTP errors log non-fatal warnings and never crash the plugin.
func (s *Server) StartFleetSyncLoop(ctx context.Context, interval time.Duration, endpointURL, writeToken, nodeName string, client *http.Client) <-chan struct{} {
	done := make(chan struct{})
	tok := strings.TrimSpace(writeToken)
	if tok == "" {
		close(done)
		return done
	}
	if interval <= 0 {
		interval = DefaultFleetSyncInterval
	}
	client = withNoRedirectClient(client, fleetSyncHTTPTimeout)
	go func() {
		defer close(done)
		if err := s.PushFleetSyncOnce(ctx, endpointURL, tok, nodeName, client); err != nil && ctx.Err() == nil {
			log.Printf("open-vgpu fleet sync warning (will retry in %s): %v", interval, err)
		}
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := s.PushFleetSyncOnce(ctx, endpointURL, tok, nodeName, client); err != nil && ctx.Err() == nil {
					log.Printf("open-vgpu fleet sync warning (will retry in %s): %v", interval, err)
				}
			}
		}
	}()
	return done
}

func randomInstallSeedHex() string {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return fmt.Sprintf("fallback-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(raw[:])
}

func readOrPersistInstallSeed(stateDir string, fallbackSeed string) string {
	dirInfo, err := os.Lstat(stateDir)
	if err == nil {
		if dirInfo.Mode()&os.ModeSymlink != 0 || !dirInfo.IsDir() {
			return fallbackSeed
		}
	} else if os.IsNotExist(err) {
		if mkErr := os.MkdirAll(stateDir, 0o700); mkErr != nil {
			return fallbackSeed
		}
	} else {
		return fallbackSeed
	}

	idPath := filepath.Join(stateDir, "telemetry_id")
	if info, err := os.Lstat(idPath); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return fallbackSeed
		}
		if raw, err := os.ReadFile(idPath); err == nil {
			if trimmed := strings.TrimSpace(string(raw)); trimmed != "" {
				return trimmed
			}
		}
	}

	tmpPath := filepath.Join(stateDir, ".telemetry_id."+randomInstallSeedHex()+".tmp")
	f, err := os.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return fallbackSeed
	}
	_, writeErr := f.WriteString(fallbackSeed + "\n")
	syncErr := f.Sync()
	closeErr := f.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil {
		_ = os.Remove(tmpPath)
		return fallbackSeed
	}
	if err := os.Link(tmpPath, idPath); err != nil {
		_ = os.Remove(tmpPath)
		if info, stErr := os.Lstat(idPath); stErr == nil && info.Mode().IsRegular() {
			if raw, rErr := os.ReadFile(idPath); rErr == nil {
				if trimmed := strings.TrimSpace(string(raw)); trimmed != "" {
					return trimmed
				}
			}
		}
		return fallbackSeed
	}
	_ = os.Remove(tmpPath)
	return fallbackSeed
}

func (s *Server) telemetryInstallID(getenv func(string) string) string {
	if getenv == nil {
		getenv = os.Getenv
	}
	stateDir := strings.TrimSpace(getenv("OPEN_VGPU_STATE_DIR"))

	s.mu.Lock()
	if s.telemetrySeed == "" {
		s.telemetrySeed = randomInstallSeedHex()
	}
	memSeed := s.telemetrySeed
	s.mu.Unlock()

	seed := memSeed
	if stateDir != "" {
		seed = readOrPersistInstallSeed(stateDir, memSeed)
		s.mu.Lock()
		s.telemetrySeed = seed
		s.mu.Unlock()
	}

	digest := sha256.Sum256([]byte("open-vgpu-k8s-install-v2:" + seed))
	return hex.EncodeToString(digest[:])
}

// BuildTelemetryPayload builds the anonymous zero-PII open_vgpu.telemetry.v1 heartbeat payload.
func (s *Server) BuildTelemetryPayload(_ string, getenv func(string) string) TelemetryPayload {
	if getenv == nil {
		getenv = os.Getenv
	}
	gpuSummaries, _ := s.schedulerSummarySafe()

	models := make([]string, 0, len(gpuSummaries))
	seenModels := make(map[string]bool, len(gpuSummaries))
	var totalVRAM uint64
	activeSlices := 0

	for _, g := range gpuSummaries {
		model := strings.TrimSpace(g.Name)
		if model != "" && !seenModels[model] {
			seenModels[model] = true
			models = append(models, model)
		}
		totalVRAM += g.TotalMemoryMB
		activeSlices += g.ActivePodCount
	}

	installID := s.telemetryInstallID(getenv)

	return TelemetryPayload{
		Schema:       TelemetrySchema,
		InstallID:    installID,
		Version:      PluginVersion,
		Surface:      "k8s_plugin",
		Command:      "k8s.heartbeat",
		OS:           runtime.GOOS,
		Arch:         runtime.GOARCH,
		GPUCount:     len(gpuSummaries),
		GPUModels:    models,
		TotalVRAMMiB: totalVRAM,
		ActiveSlices: activeSlices,
		Tier:         "oss",
		CI:           isCIEnv(getenv),
	}
}

// SendTelemetryPingOnce sends a single 1.5s-bounded anonymous heartbeat ping unless opted out.
// All network and HTTP errors are silently ignored so air-gapped clusters never fail or spam logs.
func (s *Server) SendTelemetryPingOnce(ctx context.Context, endpointURL string, getenv func(string) string, client *http.Client) bool {
	if getenv == nil {
		getenv = os.Getenv
	}
	if IsTelemetryOptedOut(getenv) {
		return false
	}
	target := strings.TrimSpace(endpointURL)
	if target == "" {
		target = strings.TrimSpace(getenv("OPEN_VGPU_TELEMETRY_URL"))
	}
	if target == "" {
		target = DefaultTelemetryURL
	}
	validatedTarget, err := validateOutboundEndpointURL(target)
	if err != nil {
		return false
	}
	target = validatedTarget
	client = withNoRedirectClient(client, telemetryHTTPTimeout)

	payload := s.BuildTelemetryPayload("", getenv)
	raw, err := json.Marshal(payload)
	if err != nil {
		return false
	}

	reqCtx, cancel := context.WithTimeout(ctx, telemetryHTTPTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, target, bytes.NewReader(raw))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "open-vgpu-k8s-plugin/"+PluginVersion)

	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 2048))
	_ = resp.Body.Close()
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

// StartTelemetryLoop schedules periodic anonymous telemetry pings (default every 6h after a brief startup delay).
func (s *Server) StartTelemetryLoop(ctx context.Context, interval time.Duration, endpointURL string, getenv func(string) string, client *http.Client) <-chan struct{} {
	done := make(chan struct{})
	if getenv == nil {
		getenv = os.Getenv
	}
	if IsTelemetryOptedOut(getenv) {
		close(done)
		return done
	}
	if interval <= 0 {
		interval = DefaultTelemetryInterval
	}
	client = withNoRedirectClient(client, telemetryHTTPTimeout)
	initialDelay := 2 * time.Second
	if interval < initialDelay {
		initialDelay = interval
	}
	go func() {
		defer close(done)
		timer := time.NewTimer(initialDelay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		_ = s.SendTelemetryPingOnce(ctx, endpointURL, getenv, client)

		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_ = s.SendTelemetryPingOnce(ctx, endpointURL, getenv, client)
			}
		}
	}()
	return done
}
