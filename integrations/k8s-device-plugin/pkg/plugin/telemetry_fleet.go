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
	"math"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// PluginVersion is the open-vgpu Kubernetes Device Plugin release version reported in fleet & telemetry payloads.
	PluginVersion = "0.5.0"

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

	telemetryHTTPTimeout      = 1500 * time.Millisecond
	fleetSyncHTTPTimeout      = 5 * time.Second
	liveGPUStatsProbeTimeout  = 2 * time.Second
	maxFleetSyncResponseBytes = 64 << 10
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
	Schema        string             `json:"schema"`
	NodeID        string             `json:"node_id"`
	Hostname      string             `json:"hostname"`
	Surface       string             `json:"surface"`
	Version       string             `json:"version"`
	Tier          string             `json:"tier"`
	Schedulable   string             `json:"schedulable,omitempty"`
	Label         string             `json:"label,omitempty"`
	DefaultPolicy string             `json:"default_policy,omitempty"`
	ObservedAt    int64              `json:"observed_at"`
	Denials       uint64             `json:"denials"`
	GPUs          []FleetGPUSnapshot `json:"gpus"`
}

// LiveGPUStats holds real physical GPU utilization, VRAM, thermal, and power metrics sampled via nvidia-smi.
type LiveGPUStats struct {
	Index          int
	UsedMB         uint64
	UtilizationPct int
	TemperatureC   int
	PowerW         int
	HasUsedMB      bool
	HasUtilization bool
	HasTemperature bool
	HasPower       bool
}

// LiveGPUStatsProbe queries live physical GPU metrics keyed by physical GPU index.
// Returning nil or omitting an index falls back cleanly to scheduler reservation defaults.
type LiveGPUStatsProbe func(ctx context.Context) map[int]LiveGPUStats

// FleetSyncState records the latest control-plane directives returned by POST /api/v1/fleet/sync.
type FleetSyncState struct {
	FleetID         string    `json:"fleet_id,omitempty"`
	Schedulable     string    `json:"schedulable"`
	Label           string    `json:"label,omitempty"`
	DefaultPolicy   string    `json:"default_policy,omitempty"`
	DefaultMemMB    int       `json:"default_mem_mb,omitempty"`
	DefaultSMPct    int       `json:"default_sm_pct,omitempty"`
	HeadroomMB      int       `json:"headroom_mb,omitempty"`
	MaxSlicesPerGPU int       `json:"max_slices_per_gpu,omitempty"`
	EnforceSMCap    bool      `json:"enforce_sm_cap,omitempty"`
	NodesActive     int       `json:"nodes_active,omitempty"`
	LastSyncedAt    time.Time `json:"last_synced_at,omitempty"`
}

type fleetPolicyPayload struct {
	DefaultPolicy   *string `json:"default_policy"`
	DefaultMemMB    *int    `json:"default_mem_mb"`
	DefaultSMPct    *int    `json:"default_sm_pct"`
	HeadroomMB      *int    `json:"headroom_mb"`
	MaxSlicesPerGPU *int    `json:"max_slices_per_gpu"`
	EnforceSMCap    *bool   `json:"enforce_sm_cap"`
}

type fleetSyncResponsePayload struct {
	OK            bool                `json:"ok"`
	FleetID       *string             `json:"fleet_id"`
	NodesActive   *int                `json:"nodes_active"`
	Schedulable   *string             `json:"schedulable"`
	Label         *string             `json:"label"`
	DefaultPolicy *string             `json:"default_policy"`
	Policy        *fleetPolicyPayload `json:"policy"`
}

type serverFleetRuntime struct {
	mu              sync.RWMutex
	probeConfigured bool
	statsProbe      LiveGPUStatsProbe
	syncState       FleetSyncState
}

var (
	serverFleetRegistryMu sync.RWMutex
	serverFleetRegistry   = map[*Server]*serverFleetRuntime{}
)

func (s *Server) fleetRuntime() *serverFleetRuntime {
	serverFleetRegistryMu.RLock()
	rt, ok := serverFleetRegistry[s]
	serverFleetRegistryMu.RUnlock()
	if ok {
		return rt
	}
	serverFleetRegistryMu.Lock()
	defer serverFleetRegistryMu.Unlock()
	if rt, ok = serverFleetRegistry[s]; ok {
		return rt
	}
	rt = &serverFleetRuntime{
		syncState: FleetSyncState{
			Schedulable:   "active",
			DefaultPolicy: string(PolicyBinpack),
		},
	}
	serverFleetRegistry[s] = rt
	return rt
}

// SetLiveGPUStatsProbe configures a custom live GPU stats probe on the server (or nil to disable probing).
func (s *Server) SetLiveGPUStatsProbe(probe LiveGPUStatsProbe) {
	rt := s.fleetRuntime()
	rt.mu.Lock()
	rt.probeConfigured = true
	rt.statsProbe = probe
	rt.mu.Unlock()
}

func (s *Server) liveGPUStatsProbe() LiveGPUStatsProbe {
	rt := s.fleetRuntime()
	rt.mu.RLock()
	configured := rt.probeConfigured
	probe := rt.statsProbe
	rt.mu.RUnlock()
	if configured {
		return probe
	}
	return NvidiaSMIStatsProbe("nvidia-smi")
}

// FleetSyncState returns a thread-safe snapshot of the latest control-plane sync directives for this server.
func (s *Server) FleetSyncState() FleetSyncState {
	rt := s.fleetRuntime()
	rt.mu.RLock()
	defer rt.mu.RUnlock()
	return rt.syncState
}

// FleetSchedulable reports the latest synced node scheduling state ("active", "cordoned", or "draining").
func (s *Server) FleetSchedulable() string {
	st := s.FleetSyncState()
	if strings.TrimSpace(st.Schedulable) == "" {
		return "active"
	}
	return st.Schedulable
}

// IsNodeSchedulable returns true when the control-plane scheduling state is "active".
func (s *Server) IsNodeSchedulable() bool {
	return s.FleetSchedulable() == "active"
}

func (s *Server) applyFleetSyncResponse(payload fleetSyncResponsePayload, syncedAt time.Time) {
	rt := s.fleetRuntime()
	rt.mu.Lock()
	defer rt.mu.Unlock()
	if payload.FleetID != nil {
		if v := strings.TrimSpace(*payload.FleetID); v != "" {
			rt.syncState.FleetID = v
		}
	}
	if payload.NodesActive != nil && *payload.NodesActive >= 0 {
		rt.syncState.NodesActive = *payload.NodesActive
	}
	if payload.Schedulable != nil {
		if v := strings.ToLower(strings.TrimSpace(*payload.Schedulable)); v != "" {
			rt.syncState.Schedulable = v
		}
	}
	if payload.Label != nil {
		rt.syncState.Label = strings.TrimSpace(*payload.Label)
	}
	if payload.DefaultPolicy != nil {
		if v := strings.TrimSpace(*payload.DefaultPolicy); v != "" {
			rt.syncState.DefaultPolicy = v
		}
	}
	if payload.Policy != nil {
		if payload.Policy.DefaultPolicy != nil {
			if v := strings.TrimSpace(*payload.Policy.DefaultPolicy); v != "" {
				rt.syncState.DefaultPolicy = v
			}
		}
		if payload.Policy.DefaultMemMB != nil && *payload.Policy.DefaultMemMB >= 256 {
			rt.syncState.DefaultMemMB = *payload.Policy.DefaultMemMB
		}
		if payload.Policy.DefaultSMPct != nil && *payload.Policy.DefaultSMPct >= 1 && *payload.Policy.DefaultSMPct <= 100 {
			rt.syncState.DefaultSMPct = *payload.Policy.DefaultSMPct
		}
		if payload.Policy.HeadroomMB != nil && *payload.Policy.HeadroomMB >= 0 {
			rt.syncState.HeadroomMB = *payload.Policy.HeadroomMB
		}
		if payload.Policy.MaxSlicesPerGPU != nil && *payload.Policy.MaxSlicesPerGPU >= 1 {
			rt.syncState.MaxSlicesPerGPU = *payload.Policy.MaxSlicesPerGPU
		}
		if payload.Policy.EnforceSMCap != nil {
			rt.syncState.EnforceSMCap = *payload.Policy.EnforceSMCap
		}
	}
	rt.syncState.LastSyncedAt = syncedAt
}

func parseOptionalSMIMetric(raw string) (float64, bool) {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return 0, false
	}
	switch strings.ToUpper(cleaned) {
	case "N/A", "[N/A]", "NOT SUPPORTED", "[NOT SUPPORTED]", "[GPU IS LOST]":
		return 0, false
	}
	val, err := strconv.ParseFloat(cleaned, 64)
	if err != nil || math.IsNaN(val) || math.IsInf(val, 0) || val < 0 {
		return 0, false
	}
	return val, true
}

func clampRoundedInt(val float64, low, high int) int {
	n := int(math.Round(val))
	if n < low {
		return low
	}
	if n > high {
		return high
	}
	return n
}

// ParseNvidiaSMIStats parses `nvidia-smi --query-gpu=index,memory.used,utilization.gpu,temperature.gpu,power.draw --format=csv,noheader,nounits` output.
func ParseNvidiaSMIStats(out string) map[int]LiveGPUStats {
	stats := map[int]LiveGPUStats{}
	for _, line := range strings.Split(out, "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		parts := strings.Split(line, ",")
		if len(parts) < 5 {
			continue
		}
		idx, err := strconv.Atoi(strings.TrimSpace(parts[0]))
		if err != nil || idx < 0 {
			continue
		}
		entry := LiveGPUStats{Index: idx}
		if usedVal, ok := parseOptionalSMIMetric(parts[1]); ok {
			entry.UsedMB = uint64(math.Round(usedVal))
			entry.HasUsedMB = true
		}
		if utilVal, ok := parseOptionalSMIMetric(parts[2]); ok {
			entry.UtilizationPct = clampRoundedInt(utilVal, 0, 100)
			entry.HasUtilization = true
		}
		if tempVal, ok := parseOptionalSMIMetric(parts[3]); ok {
			entry.TemperatureC = clampRoundedInt(tempVal, 0, 150)
			entry.HasTemperature = true
		}
		if powerVal, ok := parseOptionalSMIMetric(parts[4]); ok {
			entry.PowerW = clampRoundedInt(powerVal, 0, 5000)
			entry.HasPower = true
		}
		if entry.HasUsedMB || entry.HasUtilization || entry.HasTemperature || entry.HasPower {
			stats[idx] = entry
		}
	}
	return stats
}

// NvidiaSMIStatsProbe returns a 2s-bounded LiveGPUStatsProbe backed by nvidia-smi.
// When nvidia-smi is absent or fails, the probe returns nil so callers fall back cleanly.
func NvidiaSMIStatsProbe(command string) LiveGPUStatsProbe {
	bin := strings.TrimSpace(command)
	if bin == "" {
		bin = "nvidia-smi"
	}
	return func(ctx context.Context) map[int]LiveGPUStats {
		resolved := bin
		if strings.ContainsRune(bin, filepath.Separator) || strings.ContainsRune(bin, '/') {
			if info, err := os.Stat(bin); err != nil || info.IsDir() {
				return nil
			}
		} else {
			found, err := exec.LookPath(bin)
			if err != nil {
				return nil
			}
			resolved = found
		}
		if ctx == nil {
			ctx = context.Background()
		}
		probeCtx, cancel := context.WithTimeout(ctx, liveGPUStatsProbeTimeout)
		defer cancel()

		cmd := exec.CommandContext(
			probeCtx,
			resolved,
			"--query-gpu=index,memory.used,utilization.gpu,temperature.gpu,power.draw",
			"--format=csv,noheader,nounits",
		)
		cmd.WaitDelay = 500 * time.Millisecond
		out, err := cmd.Output()
		if err != nil {
			return nil
		}
		return ParseNvidiaSMIStats(string(out))
	}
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

func (s *Server) quotaReportSafe() QuotaAndChargebackReport {
	if s.sched != nil {
		return s.sched.QuotaReport()
	}
	def := DefaultQuotaPolicy()
	return QuotaAndChargebackReport{
		Mode:               def.Mode,
		RunAICompat:        def.RunAICompat,
		JainsFairnessIndex: 1.0,
		Teams:              []TeamQuotaStatus{},
	}
}

func (s *Server) autoscaleReportSafe() AutoscaleStatus {
	if s.sched != nil {
		return s.sched.AutoscaleReport()
	}
	def := DefaultQuotaPolicy()
	return AutoscaleStatus{
		Enabled:                   def.Autoscale.Enabled,
		ConsolidateUnderVRAMPct:   def.Autoscale.ConsolidateUnderPct,
		IdleScaleDownThresholdSec: def.Autoscale.IdleScaleDownSec,
		RecommendedNodeAnnotations: map[string]string{
			"karpenter.sh/do-not-disrupt":                        "true",
			"cluster-autoscaler.kubernetes.io/scale-down-disabled": "true",
			"open-vgpu.ai/autoscale-state":                       "unavailable",
		},
		Reason: "scheduler unavailable",
	}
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

	var liveByIdx map[int]LiveGPUStats
	if len(gpuSummaries) > 0 {
		if probe := s.liveGPUStatsProbe(); probe != nil {
			probeCtx, cancel := context.WithTimeout(context.Background(), liveGPUStatsProbeTimeout)
			liveByIdx = probe(probeCtx)
			cancel()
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
		usedMB := g.ReservedMB
		utilPct := computePct
		tempC := 0
		powerW := 0
		if live, ok := liveByIdx[g.Index]; ok {
			if live.HasUsedMB {
				usedMB = live.UsedMB
				if g.TotalMemoryMB > 0 && usedMB > g.TotalMemoryMB {
					usedMB = g.TotalMemoryMB
				}
			}
			if live.HasUtilization {
				utilPct = live.UtilizationPct
			}
			if live.HasTemperature {
				tempC = live.TemperatureC
			}
			if live.HasPower {
				powerW = live.PowerW
			}
		}
		fleetGPUs = append(fleetGPUs, FleetGPUSnapshot{
			Index:              g.Index,
			UUID:               g.UUID,
			Name:               g.Name,
			TotalMB:            g.TotalMemoryMB,
			AllocatableMB:      g.AllocatableMB,
			ReservedMB:         g.ReservedMB,
			UsedMB:             usedMB,
			FreeMB:             g.FreeMB,
			ComputeReservedPct: computePct,
			UtilizationPct:     utilPct,
			TemperatureC:       tempC,
			PowerW:             powerW,
			NUMANode:           g.NUMANode,
			Healthy:            g.Healthy,
			Slices:             slices,
		})
	}

	syncState := s.FleetSyncState()

	return FleetNodeSnapshot{
		Schema:        FleetNodeSchema,
		NodeID:        resolved,
		Hostname:      resolved,
		Surface:       "k8s_plugin",
		Version:       PluginVersion,
		Tier:          "oss",
		Schedulable:   syncState.Schedulable,
		Label:         syncState.Label,
		DefaultPolicy: syncState.DefaultPolicy,
		ObservedAt:    time.Now().Unix(),
		Denials:       denials,
		GPUs:          fleetGPUs,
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
	respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxFleetSyncResponseBytes))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("fleet sync endpoint returned HTTP %d", resp.StatusCode)
	}
	if readErr != nil {
		return fmt.Errorf("read fleet sync response: %w", readErr)
	}
	if trimmedBody := bytes.TrimSpace(respBody); len(trimmedBody) > 0 {
		var syncResp fleetSyncResponsePayload
		if err := json.Unmarshal(trimmedBody, &syncResp); err != nil {
			return fmt.Errorf("decode fleet sync response: %w", err)
		}
		s.applyFleetSyncResponse(syncResp, time.Now().UTC())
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
