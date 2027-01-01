package plugin

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"
)

// SchedulerMode controls whether Nodus enforces turnkey embedded team quotas and gang fairness
// directly in-cluster ("embedded", default) or defers quota caps to an existing external batch
// queue such as Kueue, Volcano, or Slurm ("external") while retaining silicon slicing and chargeback.
type SchedulerMode string

const (
	SchedulerModeEmbedded SchedulerMode = "embedded"
	SchedulerModeExternal SchedulerMode = "external"
)

// TeamPriority defines workload QoS classes for fair-share weighting, borrow preemption, and scale-down protection.
type TeamPriority string

const (
	PriorityGold        TeamPriority = "gold"
	PriorityHigh        TeamPriority = "high"
	PriorityNormal      TeamPriority = "normal"
	PriorityPreemptible TeamPriority = "batch-preemptible"
)

// GPUTier classifies physical accelerators into Nodus's two transparent flat hardware pricing classes.
type GPUTier string

const (
	// GPUTierInference48G covers <= 48 GiB inference accelerators (L4, A10G, L40S, RTX 4090 / PRO 6000) where hardware MIG is absent.
	GPUTierInference48G GPUTier = "inference_48g"
	// GPUTierFrontierHBM covers > 48 GiB HBM accelerators (A100, H100, H200, B200, GB200, AMD MI300X / MI325X).
	GPUTierFrontierHBM GPUTier = "frontier_hbm"

	DefaultInferenceTierMonthlyUSD = 100.0
	DefaultFrontierTierMonthlyUSD  = 250.0
	DefaultIdleScaleDownTTL        = 5 * time.Minute
	DefaultConsolidateUnderPct     = 35.0
	maxQuotaConfigBytes            = 1 << 20
)

// ClassifyGPUTier maps a physical GPU model name and total VRAM (MiB) to Nodus's two-tier pricing class.
func ClassifyGPUTier(modelName string, totalMemoryMB uint64) GPUTier {
	upper := strings.ToUpper(strings.TrimSpace(modelName))
	for _, frontierTok := range []string{"B200", "B300", "GB200", "H200", "H100", "A100", "H800", "A800", "MI300", "MI325", "MI350", "MI250"} {
		if strings.Contains(upper, frontierTok) {
			return GPUTierFrontierHBM
		}
	}
	for _, infTok := range []string{"L40", "A10", "L4", "T4", "4090", "5090", "A6000", "RTX PRO"} {
		if strings.Contains(upper, infTok) && totalMemoryMB <= 65536 {
			return GPUTierInference48G
		}
	}
	if totalMemoryMB > 49152 {
		return GPUTierFrontierHBM
	}
	return GPUTierInference48G
}

// NodusTierMonthlyUSD returns the list monthly flat software rate for a physical GPU tier.
func NodusTierMonthlyUSD(tier GPUTier, inferenceMonthlyUSD, frontierMonthlyUSD float64) float64 {
	inf := inferenceMonthlyUSD
	if inf <= 0 {
		inf = DefaultInferenceTierMonthlyUSD
	}
	front := frontierMonthlyUSD
	if front <= 0 {
		front = DefaultFrontierTierMonthlyUSD
	}
	if tier == GPUTierInference48G {
		return inf
	}
	return front
}

// TeamQuotaSpec defines guaranteed and burst GPU limits for one team, project, or namespace.
type TeamQuotaSpec struct {
	Team                 string       `json:"team"`
	GuaranteedMemoryMB   uint64       `json:"guaranteed_memory_mb"`
	MaxMemoryMB          uint64       `json:"max_memory_mb"`
	MaxGPUs              int          `json:"max_gpus"`
	MaxComputePct        int          `json:"max_compute_pct"`
	Weight               int          `json:"weight"`
	Priority             TeamPriority `json:"priority"`
	AllowOverQuotaBorrow *bool        `json:"allow_over_quota_borrow,omitempty"`
}

func (tq TeamQuotaSpec) borrowAllowed() bool {
	if tq.AllowOverQuotaBorrow != nil {
		return *tq.AllowOverQuotaBorrow
	}
	return true
}

func normalizePriority(raw string) TeamPriority {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "gold", "critical", "production-slo":
		return PriorityGold
	case "high":
		return PriorityHigh
	case "batch-preemptible", "preemptible", "spot", "low", "opportunistic":
		return PriorityPreemptible
	default:
		return PriorityNormal
	}
}

// AutoscalePolicy configures built-in idle GPU node scale-to-zero and underutilized node consolidation signals.
type AutoscalePolicy struct {
	Enabled             bool    `json:"enabled"`
	IdleScaleDownSec    int64   `json:"idle_scale_down_seconds"`
	ConsolidateUnderPct float64 `json:"consolidate_under_vram_pct"`
}

// ChargebackPolicy configures flat per-GPU monthly Nodus software rates for per-team showback and chargeback.
type ChargebackPolicy struct {
	InferenceGPUMonthlyUSD float64 `json:"inference_gpu_monthly_usd"`
	FrontierGPUMonthlyUSD  float64 `json:"frontier_gpu_monthly_usd"`
}

// QuotaPolicy holds the complete turnkey embedded scheduler, team quota, autoscale, and chargeback configuration.
type QuotaPolicy struct {
	Mode             SchedulerMode    `json:"mode"`
	StrictTeams      bool             `json:"strict_teams"`
	RunAICompat      bool             `json:"runai_compat"`
	DefaultTeamQuota *TeamQuotaSpec   `json:"default_team_quota,omitempty"`
	Teams            []TeamQuotaSpec  `json:"teams,omitempty"`
	Autoscale        AutoscalePolicy  `json:"autoscale"`
	Chargeback       ChargebackPolicy `json:"chargeback"`
}

// DefaultQuotaPolicy returns the zero-patchwork embedded turnkey policy enabled out of the box.
func DefaultQuotaPolicy() QuotaPolicy {
	return QuotaPolicy{
		Mode:        SchedulerModeEmbedded,
		StrictTeams: false,
		RunAICompat: true,
		Autoscale: AutoscalePolicy{
			Enabled:             true,
			IdleScaleDownSec:    int64(DefaultIdleScaleDownTTL / time.Second),
			ConsolidateUnderPct: DefaultConsolidateUnderPct,
		},
		Chargeback: ChargebackPolicy{
			InferenceGPUMonthlyUSD: DefaultInferenceTierMonthlyUSD,
			FrontierGPUMonthlyUSD:  DefaultFrontierTierMonthlyUSD,
		},
	}
}

// NormalizeQuotaPolicy validates and fills defaults on a QuotaPolicy before installing it on a Scheduler.
func NormalizeQuotaPolicy(in QuotaPolicy) (QuotaPolicy, error) {
	out := in
	switch strings.ToLower(strings.TrimSpace(string(out.Mode))) {
	case "", string(SchedulerModeEmbedded):
		out.Mode = SchedulerModeEmbedded
	case string(SchedulerModeExternal):
		out.Mode = SchedulerModeExternal
	default:
		return QuotaPolicy{}, fmt.Errorf("unsupported scheduler mode %q (expected %q or %q)", out.Mode, SchedulerModeEmbedded, SchedulerModeExternal)
	}
	if out.Autoscale.IdleScaleDownSec <= 0 {
		out.Autoscale.IdleScaleDownSec = int64(DefaultIdleScaleDownTTL / time.Second)
	}
	if out.Autoscale.ConsolidateUnderPct <= 0 || out.Autoscale.ConsolidateUnderPct > 100 {
		out.Autoscale.ConsolidateUnderPct = DefaultConsolidateUnderPct
	}
	if out.Chargeback.InferenceGPUMonthlyUSD <= 0 {
		out.Chargeback.InferenceGPUMonthlyUSD = DefaultInferenceTierMonthlyUSD
	}
	if out.Chargeback.FrontierGPUMonthlyUSD <= 0 {
		out.Chargeback.FrontierGPUMonthlyUSD = DefaultFrontierTierMonthlyUSD
	}
	seen := make(map[string]bool, len(out.Teams))
	normTeams := make([]TeamQuotaSpec, 0, len(out.Teams))
	for _, t := range out.Teams {
		name := strings.TrimSpace(t.Team)
		if name == "" {
			return QuotaPolicy{}, errors.New("team quota entry has empty team name")
		}
		key := strings.ToLower(name)
		if seen[key] {
			return QuotaPolicy{}, fmt.Errorf("duplicate team quota entry %q", name)
		}
		seen[key] = true
		if t.MaxGPUs < 0 || t.MaxComputePct < 0 {
			return QuotaPolicy{}, fmt.Errorf("team %q cannot have negative max_gpus or max_compute_pct", name)
		}
		if t.MaxMemoryMB > 0 && t.GuaranteedMemoryMB > t.MaxMemoryMB {
			return QuotaPolicy{}, fmt.Errorf("team %q guaranteed_memory_mb (%d) exceeds max_memory_mb (%d)", name, t.GuaranteedMemoryMB, t.MaxMemoryMB)
		}
		if t.Weight <= 0 {
			t.Weight = 1
		}
		t.Team = name
		t.Priority = normalizePriority(string(t.Priority))
		normTeams = append(normTeams, t)
	}
	out.Teams = normTeams
	if out.DefaultTeamQuota != nil {
		dq := *out.DefaultTeamQuota
		if dq.Weight <= 0 {
			dq.Weight = 1
		}
		dq.Priority = normalizePriority(string(dq.Priority))
		if dq.MaxMemoryMB > 0 && dq.GuaranteedMemoryMB > dq.MaxMemoryMB {
			return QuotaPolicy{}, fmt.Errorf("default_team_quota guaranteed_memory_mb (%d) exceeds max_memory_mb (%d)", dq.GuaranteedMemoryMB, dq.MaxMemoryMB)
		}
		out.DefaultTeamQuota = &dq
	}
	return out, nil
}

// LoadQuotaPolicyFile loads and validates a JSON QuotaPolicy from disk (bounded to 1 MiB, ConfigMap compatible).
func LoadQuotaPolicyFile(filePath string) (QuotaPolicy, error) {
	trimmed := strings.TrimSpace(filePath)
	if trimmed == "" {
		return DefaultQuotaPolicy(), nil
	}
	f, err := os.Open(trimmed)
	if err != nil {
		return QuotaPolicy{}, fmt.Errorf("open quota policy %q: %w", trimmed, err)
	}
	defer f.Close()

	raw, err := io.ReadAll(io.LimitReader(f, maxQuotaConfigBytes+1))
	if err != nil {
		return QuotaPolicy{}, fmt.Errorf("read quota policy %q: %w", trimmed, err)
	}
	if len(raw) > maxQuotaConfigBytes {
		return QuotaPolicy{}, fmt.Errorf("quota policy %q exceeds 1 MiB limit", trimmed)
	}
	base := DefaultQuotaPolicy()
	if err := json.Unmarshal(raw, &base); err != nil {
		return QuotaPolicy{}, fmt.Errorf("decode quota policy %q: %w", trimmed, err)
	}
	return NormalizeQuotaPolicy(base)
}

// ResolvePodTeam maps a Kubernetes Pod to its owning team/project across native Nodus/open-vgpu,
// drop-in Run:ai (run.ai/project, run.ai/department), Kueue (kueue.x-k8s.io/queue-name), and namespace defaults.
func ResolvePodTeam(namespace string, labels, annotations map[string]string) string {
	keys := []string{
		"open-vgpu.ai/team",
		"nodus.ai/team",
		"run.ai/project",
		"run.ai/department",
		"kueue.x-k8s.io/queue-name",
	}
	for _, k := range keys {
		if v := strings.TrimSpace(annotations[k]); v != "" {
			return v
		}
		if v := strings.TrimSpace(labels[k]); v != "" {
			return v
		}
	}
	if ns := strings.TrimSpace(namespace); ns != "" {
		return ns
	}
	return "default"
}

// ParseRunAIFractionPct parses Run:ai's fractional GPU annotation (e.g. "0.25", "0.5", "1.0") into 1..100%.
func ParseRunAIFractionPct(raw string) (int, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0, nil
	}
	val, err := strconv.ParseFloat(trimmed, 64)
	if err != nil || math.IsNaN(val) || math.IsInf(val, 0) || val <= 0 || val > 1.0 {
		return 0, fmt.Errorf("invalid gpu-fraction %q (must be in (0.0, 1.0])", raw)
	}
	pct := int(math.Round(val * 100.0))
	if pct < 1 {
		pct = 1
	}
	if pct > 100 {
		pct = 100
	}
	return pct, nil
}

// TeamQuotaStatus reports live quota consumption, weighted fair-share, borrowed burst, and real-time cost chargeback for one team.
type TeamQuotaStatus struct {
	Team                    string       `json:"team"`
	Priority                TeamPriority `json:"priority"`
	Weight                  int          `json:"weight"`
	FairShareTargetPct      int          `json:"fair_share_target_pct"`
	ActivePods              int          `json:"active_pods"`
	ActiveGPUSlices         int          `json:"active_gpu_slices"`
	PreemptiblePods         int          `json:"preemptible_pods"`
	GuaranteedMemoryMB      uint64       `json:"guaranteed_memory_mb"`
	MaxMemoryMB             uint64       `json:"max_memory_mb"`
	MaxGPUs                 int          `json:"max_gpus"`
	MaxComputePct           int          `json:"max_compute_pct"`
	ReservedMemoryMB        uint64       `json:"reserved_memory_mb"`
	BorrowedMemoryMB        uint64       `json:"borrowed_memory_mb"`
	ReservedComputePct      int          `json:"reserved_compute_pct"`
	ClusterVRAMSharePct     float64      `json:"cluster_vram_share_pct"`
	HourlyCloudComputeUSD   float64      `json:"hourly_cloud_compute_usd"`
	MonthlyProjectedUSD     float64      `json:"monthly_projected_cloud_usd"`
	NodusSoftwareMonthlyUSD float64      `json:"nodus_software_monthly_usd"`
}

// QuotaAndChargebackReport summarizes turnkey team quotas, fair-share fairness, and GPU FinOps chargeback on a node.
type QuotaAndChargebackReport struct {
	Mode                         SchedulerMode     `json:"mode"`
	StrictTeams                  bool              `json:"strict_teams"`
	RunAICompat                  bool              `json:"runai_compat"`
	JainsFairnessIndex           float64           `json:"jains_fairness_index"`
	NodeHourlyCloudTotalUSD      float64           `json:"node_hourly_cloud_total_usd"`
	AllocatedHourlyCloudUSD      float64           `json:"allocated_hourly_cloud_usd"`
	UnallocatedIdleHourlyUSD     float64           `json:"unallocated_idle_hourly_usd"`
	NodeNodusSoftwareMonthlyUSD  float64           `json:"node_nodus_software_monthly_usd"`
	InferenceGPUCount            int               `json:"inference_48g_gpu_count"`
	FrontierHBMGPUCount          int               `json:"frontier_hbm_gpu_count"`
	Teams                        []TeamQuotaStatus `json:"teams"`
	PreemptiblePodUIDsByPriority []string          `json:"preemptible_pod_uids,omitempty"`
}

// AutoscaleStatus reports deterministic idle scale-to-zero and consolidation readiness for Karpenter & Cluster Autoscaler.
type AutoscaleStatus struct {
	Enabled                    bool              `json:"enabled"`
	ActivePods                 int               `json:"active_pods"`
	GoldProtectedPods          int               `json:"gold_protected_pods"`
	HealthyGPUs                int               `json:"healthy_gpus"`
	TotalGPUs                  int               `json:"total_gpus"`
	ClusterVRAMUtilizationPct  float64           `json:"cluster_vram_utilization_pct"`
	ClusterComputeReservedPct  float64           `json:"cluster_compute_reserved_pct"`
	ConsolidateUnderVRAMPct    float64           `json:"consolidate_under_vram_pct"`
	IdleSeconds                int64             `json:"idle_seconds"`
	IdleScaleDownThresholdSec  int64             `json:"idle_scale_down_threshold_seconds"`
	ScaleToZeroReady           bool              `json:"scale_to_zero_ready"`
	ConsolidationCandidate     bool              `json:"consolidation_candidate"`
	PotentialHourlySavingsUSD  float64           `json:"potential_hourly_savings_usd"`
	RecommendedNodeAnnotations map[string]string `json:"recommended_node_annotations"`
	Reason                     string            `json:"reason"`
}

// hamiltonFairSharePct distributes 100 percentage points across weights without integer-truncation inversion.
func hamiltonFairSharePct(weights []int) []int {
	n := len(weights)
	if n == 0 {
		return nil
	}
	totalW := 0
	for _, w := range weights {
		if w < 1 {
			w = 1
		}
		totalW += w
	}
	out := make([]int, n)
	type remEntry struct {
		idx int
		rem float64
	}
	rems := make([]remEntry, n)
	sumFloor := 0
	for i, w := range weights {
		if w < 1 {
			w = 1
		}
		exact := (float64(w) * 100.0) / float64(totalW)
		fl := int(math.Floor(exact))
		out[i] = fl
		sumFloor += fl
		rems[i] = remEntry{idx: i, rem: exact - float64(fl)}
	}
	leftover := 100 - sumFloor
	sort.SliceStable(rems, func(i, j int) bool {
		if math.Abs(rems[i].rem-rems[j].rem) > 1e-12 {
			return rems[i].rem > rems[j].rem
		}
		return rems[i].idx < rems[j].idx
	})
	for i := 0; i < leftover && i < n; i++ {
		out[rems[i].idx]++
	}
	return out
}

func computeJainsFairness(ratios []float64) float64 {
	if len(ratios) == 0 {
		return 1.0
	}
	sum := 0.0
	sumSq := 0.0
	for _, x := range ratios {
		sum += x
		sumSq += x * x
	}
	if sumSq <= 1e-18 {
		return 1.0
	}
	return math.Round(((sum*sum)/(float64(len(ratios))*sumSq))*10000.0) / 10000.0
}

func roundUSD4(v float64) float64 {
	return math.Round(v*10000.0) / 10000.0
}

func roundUSD2(v float64) float64 {
	return math.Round(v*100.0) / 100.0
}

func priorityEvictionRank(p TeamPriority) int {
	switch p {
	case PriorityPreemptible:
		return 0
	case PriorityNormal:
		return 1
	case PriorityHigh:
		return 2
	case PriorityGold:
		return 3
	default:
		return 1
	}
}

// QuotaReport returns live per-team GPU quota usage, Hamilton weighted fair-share targets,
// Jain's fairness index, preemptible borrowed-burst pods, and real-time GPU FinOps chargeback.
func (s *Scheduler) QuotaReport() QuotaAndChargebackReport {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneExpiredLocked()

	var totalAllocMB uint64
	nodeHourlyTotal := 0.0
	nodeNodusMonthly := 0.0
	infCount := 0
	frontCount := 0

	for _, idx := range s.orderedIdxs {
		st := s.gpus[idx]
		if st.healthy {
			totalAllocMB += st.allocatableMB
		}
		nodeHourlyTotal += estimateGPUHourlyUSD(st.gpu.Name)
		tier := ClassifyGPUTier(st.gpu.Name, st.gpu.TotalMemoryMB)
		if tier == GPUTierInference48G {
			infCount++
		} else {
			frontCount++
		}
		nodeNodusMonthly += NodusTierMonthlyUSD(
			tier,
			s.quotaPolicy.Chargeback.InferenceGPUMonthlyUSD,
			s.quotaPolicy.Chargeback.FrontierGPUMonthlyUSD,
		)
	}

	type teamAcc struct {
		displayName     string
		activePods      int
		activeSlices    int
		preemptiblePods int
		reservedMB      uint64
		borrowedMB      uint64
		reservedCompute int
		hourlyCloudUSD  float64
		nodusMonthlyUSD float64
	}
	accByKey := make(map[string]*teamAcc)
	orderedKeys := make([]string, 0, len(s.quotaPolicy.Teams)+len(s.pods))
	seenKeys := make(map[string]bool)

	for _, cfgTeam := range s.quotaPolicy.Teams {
		key := strings.ToLower(cfgTeam.Team)
		if !seenKeys[key] {
			seenKeys[key] = true
			orderedKeys = append(orderedKeys, key)
			accByKey[key] = &teamAcc{displayName: cfgTeam.Team}
		}
	}

	var extraKeys []string
	type victimCand struct {
		uid        string
		prioRank   int
		borrowedMB uint64
	}
	var victims []victimCand

	for _, dec := range s.pods {
		teamName := strings.TrimSpace(dec.Team)
		if teamName == "" {
			teamName = ResolvePodTeam(dec.Namespace, nil, nil)
		}
		key := strings.ToLower(teamName)
		acc, exists := accByKey[key]
		if !exists {
			acc = &teamAcc{displayName: teamName}
			accByKey[key] = acc
			if !seenKeys[key] {
				seenKeys[key] = true
				extraKeys = append(extraKeys, key)
			}
		}
		acc.activePods++
		acc.activeSlices += len(dec.GPUIndices)
		if dec.Preemptible {
			acc.preemptiblePods++
			victims = append(victims, victimCand{
				uid:        dec.PodUID,
				prioRank:   priorityEvictionRank(normalizePriority(dec.Priority)),
				borrowedMB: dec.BorrowedMB,
			})
		}
		acc.borrowedMB += dec.BorrowedMB
		acc.reservedCompute += dec.ComputePctPerGPU * len(dec.GPUIndices)

		for pos, gIdx := range dec.GPUIndices {
			var mb uint64
			if pos < len(dec.MemoryMBPerGPU) {
				mb = dec.MemoryMBPerGPU[pos]
			}
			acc.reservedMB += mb
			if st, ok := s.gpus[gIdx]; ok && st.allocatableMB > 0 {
				frac := float64(mb) / float64(st.allocatableMB)
				if frac > 1.0 {
					frac = 1.0
				}
				acc.hourlyCloudUSD += frac * estimateGPUHourlyUSD(st.gpu.Name)
				tier := ClassifyGPUTier(st.gpu.Name, st.gpu.TotalMemoryMB)
				acc.nodusMonthlyUSD += frac * NodusTierMonthlyUSD(
					tier,
					s.quotaPolicy.Chargeback.InferenceGPUMonthlyUSD,
					s.quotaPolicy.Chargeback.FrontierGPUMonthlyUSD,
				)
			}
		}
	}

	sort.Strings(extraKeys)
	orderedKeys = append(orderedKeys, extraKeys...)

	weights := make([]int, len(orderedKeys))
	specs := make([]TeamQuotaSpec, len(orderedKeys))
	hasSpecs := make([]bool, len(orderedKeys))
	for i, key := range orderedKeys {
		acc := accByKey[key]
		sp, ok := s.lookupTeamQuotaLocked(acc.displayName)
		specs[i] = sp
		hasSpecs[i] = ok
		w := 1
		if ok && sp.Weight > 0 {
			w = sp.Weight
		}
		weights[i] = w
	}
	fairPcts := hamiltonFairSharePct(weights)

	teamsOut := make([]TeamQuotaStatus, 0, len(orderedKeys))
	var activeRatios []float64
	allocatedHourly := 0.0

	for i, key := range orderedKeys {
		acc := accByKey[key]
		sp := specs[i]
		prio := PriorityNormal
		if hasSpecs[i] && sp.Priority != "" {
			prio = sp.Priority
		}
		vramShare := 0.0
		if totalAllocMB > 0 {
			vramShare = math.Round((float64(acc.reservedMB)*10000.0)/float64(totalAllocMB)) / 100.0
		}
		hrUSD := roundUSD4(acc.hourlyCloudUSD)
		allocatedHourly += hrUSD
		if acc.activePods > 0 {
			activeRatios = append(activeRatios, float64(acc.reservedMB)/float64(weights[i]))
		}
		targetPct := 0
		if i < len(fairPcts) {
			targetPct = fairPcts[i]
		}
		teamsOut = append(teamsOut, TeamQuotaStatus{
			Team:                    acc.displayName,
			Priority:                prio,
			Weight:                  weights[i],
			FairShareTargetPct:      targetPct,
			ActivePods:              acc.activePods,
			ActiveGPUSlices:         acc.activeSlices,
			PreemptiblePods:         acc.preemptiblePods,
			GuaranteedMemoryMB:      sp.GuaranteedMemoryMB,
			MaxMemoryMB:             sp.MaxMemoryMB,
			MaxGPUs:                 sp.MaxGPUs,
			MaxComputePct:           sp.MaxComputePct,
			ReservedMemoryMB:        acc.reservedMB,
			BorrowedMemoryMB:        acc.borrowedMB,
			ReservedComputePct:      acc.reservedCompute,
			ClusterVRAMSharePct:     vramShare,
			HourlyCloudComputeUSD:   hrUSD,
			MonthlyProjectedUSD:     roundUSD2(acc.hourlyCloudUSD * 730.0),
			NodusSoftwareMonthlyUSD: roundUSD2(acc.nodusMonthlyUSD),
		})
	}

	sort.Slice(victims, func(i, j int) bool {
		if victims[i].prioRank != victims[j].prioRank {
			return victims[i].prioRank < victims[j].prioRank
		}
		if victims[i].borrowedMB != victims[j].borrowedMB {
			return victims[i].borrowedMB > victims[j].borrowedMB
		}
		return victims[i].uid < victims[j].uid
	})
	victimUIDs := make([]string, len(victims))
	for i, v := range victims {
		victimUIDs[i] = v.uid
	}

	nodeHourlyRounded := roundUSD4(nodeHourlyTotal)
	allocRounded := roundUSD4(allocatedHourly)
	unalloc := roundUSD4(math.Max(0, nodeHourlyRounded-allocRounded))

	return QuotaAndChargebackReport{
		Mode:                         s.quotaPolicy.Mode,
		StrictTeams:                  s.quotaPolicy.StrictTeams,
		RunAICompat:                  s.quotaPolicy.RunAICompat,
		JainsFairnessIndex:           computeJainsFairness(activeRatios),
		NodeHourlyCloudTotalUSD:      nodeHourlyRounded,
		AllocatedHourlyCloudUSD:      allocRounded,
		UnallocatedIdleHourlyUSD:     unalloc,
		NodeNodusSoftwareMonthlyUSD:  roundUSD2(nodeNodusMonthly),
		InferenceGPUCount:            infCount,
		FrontierHBMGPUCount:          frontCount,
		Teams:                        teamsOut,
		PreemptiblePodUIDsByPriority: victimUIDs,
	}
}

// AutoscaleReport evaluates deterministic idle GPU node scale-to-zero and underutilized consolidation signals
// for Karpenter and Kubernetes Cluster Autoscaler.
func (s *Scheduler) AutoscaleReport() AutoscaleStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneExpiredLocked()

	totalGPUs := len(s.orderedIdxs)
	healthyGPUs := 0
	var totalAllocMB, totalReservedMB uint64
	totalReservedCores := 0
	nodeHourlyUSD := 0.0

	for _, idx := range s.orderedIdxs {
		st := s.gpus[idx]
		nodeHourlyUSD += estimateGPUHourlyUSD(st.gpu.Name)
		if st.healthy {
			healthyGPUs++
			totalAllocMB += st.allocatableMB
			totalReservedMB += st.reservedMB
			totalReservedCores += st.reservedCores
		}
	}

	activePods := len(s.pods)
	goldProtected := 0
	for _, dec := range s.pods {
		if normalizePriority(dec.Priority) == PriorityGold {
			goldProtected++
		}
	}

	vramPct := 0.0
	if totalAllocMB > 0 {
		vramPct = math.Round((float64(totalReservedMB)*10000.0)/float64(totalAllocMB)) / 100.0
	}
	computePct := 0.0
	if healthyGPUs > 0 {
		computePct = math.Round((float64(totalReservedCores)*100.0)/float64(healthyGPUs)) / 100.0
	}

	var idleSec int64
	if activePods == 0 {
		if d := s.nowLocked().Sub(s.lastActiveAt); d > 0 {
			idleSec = int64(d / time.Second)
		}
	}

	enabled := s.quotaPolicy.Autoscale.Enabled
	threshold := s.quotaPolicy.Autoscale.IdleScaleDownSec
	consolidateUnder := s.quotaPolicy.Autoscale.ConsolidateUnderPct

	scaleToZero := enabled && activePods == 0 && idleSec >= threshold
	consolidate := enabled && !scaleToZero && activePods > 0 && goldProtected == 0 && vramPct < consolidateUnder

	ann := map[string]string{
		"karpenter.sh/do-not-disrupt":                        "true",
		"cluster-autoscaler.kubernetes.io/scale-down-disabled": "true",
		"open-vgpu.ai/autoscale-state":                       "active-well-utilized",
	}
	savingsHr := 0.0
	var reason string

	switch {
	case !enabled:
		ann["open-vgpu.ai/autoscale-state"] = "disabled"
		reason = "autoscaling signals disabled by policy"
	case scaleToZero:
		ann["karpenter.sh/do-not-disrupt"] = "false"
		ann["cluster-autoscaler.kubernetes.io/scale-down-disabled"] = "false"
		ann["open-vgpu.ai/autoscale-state"] = "scale-to-zero-ready"
		savingsHr = roundUSD4(nodeHourlyUSD)
		reason = fmt.Sprintf("node idle for %ds (>= %ds threshold) with 0 active pods", idleSec, threshold)
	case consolidate:
		ann["karpenter.sh/do-not-disrupt"] = "false"
		ann["cluster-autoscaler.kubernetes.io/scale-down-disabled"] = "false"
		ann["open-vgpu.ai/autoscale-state"] = "consolidate-underutilized"
		savingsHr = roundUSD4(nodeHourlyUSD * math.Max(0, 1.0-vramPct/100.0))
		reason = fmt.Sprintf("VRAM utilization %.1f%% below %.1f%% consolidation threshold with 0 gold-protected pods", vramPct, consolidateUnder)
	case goldProtected > 0:
		ann["open-vgpu.ai/autoscale-state"] = "protected-gold-slo"
		reason = fmt.Sprintf("%d gold-priority pod(s) protected from disruption", goldProtected)
	case activePods == 0:
		ann["open-vgpu.ai/autoscale-state"] = "idle-cooldown"
		reason = fmt.Sprintf("node idle for %ds (waiting for %ds scale-to-zero cooldown)", idleSec, threshold)
	default:
		reason = fmt.Sprintf("VRAM utilization %.1f%% >= %.1f%% consolidation threshold", vramPct, consolidateUnder)
	}

	return AutoscaleStatus{
		Enabled:                    enabled,
		ActivePods:                 activePods,
		GoldProtectedPods:          goldProtected,
		HealthyGPUs:                healthyGPUs,
		TotalGPUs:                  totalGPUs,
		ClusterVRAMUtilizationPct:  vramPct,
		ClusterComputeReservedPct:  computePct,
		ConsolidateUnderVRAMPct:    consolidateUnder,
		IdleSeconds:                idleSec,
		IdleScaleDownThresholdSec:  threshold,
		ScaleToZeroReady:           scaleToZero,
		ConsolidationCandidate:     consolidate,
		PotentialHourlySavingsUSD:  savingsHr,
		RecommendedNodeAnnotations: ann,
		Reason:                     reason,
	}
}
