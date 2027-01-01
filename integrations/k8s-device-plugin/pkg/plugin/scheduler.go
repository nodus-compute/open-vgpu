package plugin

import (
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// DefaultAdmissionTTL bounds how long an unconfirmed webhook reservation can hold GPU capacity
// before automatic eviction reclaims stale or unscheduled pod entries.
const DefaultAdmissionTTL = 30 * time.Minute

// PlacementPolicy selects how fractional pods are placed across GPUs on a node.
type PlacementPolicy string

const (
	// PolicyBinpack packs pods onto the most-utilized GPU that still fits, keeping sibling GPUs free for whole-GPU jobs.
	PolicyBinpack PlacementPolicy = "binpack"
	// PolicySpread balances pods onto the GPU with the most free VRAM / lowest compute reservation.
	PolicySpread PlacementPolicy = "spread"
)

// PodGPURequest represents an arbitrary per-Pod MB / Compute-% GPU request
// across native open-vgpu, drop-in HAMi, and drop-in Run:ai pod annotations.
type PodGPURequest struct {
	PodUID           string
	PodName          string
	Namespace        string
	Team             string
	Priority         TeamPriority
	RunAIMigrated    bool
	Count            int
	MemoryMBPerGPU   uint64 // explicit MiB per GPU (0 when MemoryPctPerGPU > 0)
	MemoryPctPerGPU  int    // 1..100 (% of allocatable GPU VRAM)
	ComputePctPerGPU int    // 1..100, or 0 to reserve no compute share
	Policy           PlacementPolicy
	UseGPUType       string
	UseGPUUUIDs      map[string]bool
	NoUseGPUUUIDs    map[string]bool
	GangGroup        string // Volcano PodGroup, Run:ai workload group, or Kueue Workload
	QueueName        string // Kueue LocalQueue or Run:ai project queue
}

// PodScheduleDecision records the chosen physical GPU(s), team quota attribution, and container AllocationSpec for a Pod.
type PodScheduleDecision struct {
	PodUID           string         `json:"pod_uid"`
	PodName          string         `json:"pod_name"`
	Namespace        string         `json:"namespace,omitempty"`
	Team             string         `json:"team,omitempty"`
	Priority         string         `json:"priority,omitempty"`
	BorrowedMB       uint64         `json:"borrowed_mb,omitempty"`
	Preemptible      bool           `json:"preemptible,omitempty"`
	GPUIndices       []int          `json:"gpu_indices"`
	GPUUUIDs         []string       `json:"gpu_uuids"`
	MemoryMBPerGPU   []uint64       `json:"memory_mb_per_gpu"`
	ComputePctPerGPU int            `json:"compute_pct_per_gpu"`
	Policy           string         `json:"policy"`
	GangGroup        string         `json:"gang_group,omitempty"`
	Spec             AllocationSpec `json:"spec"`
}

type gpuReservationState struct {
	gpu            PhysicalGPU
	allocatableMB  uint64
	reservedMB     uint64
	reservedCores  int // sum of ComputePct when sub-100% quotas are enforced
	activePodCount int
	healthy        bool
}

// Scheduler performs arbitrary-MB / Compute-% card selection (binpack, spread, NVLink/NUMA topology),
// turnkey embedded team/department quota enforcement, weighted fair-share chargeback, idle node scale-to-zero,
// and atomic all-or-nothing gang scheduling.
type Scheduler struct {
	mu             sync.RWMutex
	gpus           map[int]*gpuReservationState
	orderedIdxs    []int
	hostShimPath   string
	pods           map[string]PodScheduleDecision
	reservedAt     map[string]time.Time
	reservationTTL time.Duration
	nowFn          func() time.Time
	quotaPolicy    QuotaPolicy
	teamSpecs      map[string]TeamQuotaSpec
	lastActiveAt   time.Time
}

// NewScheduler initializes a node/cluster GPU scheduler from discovered physical GPUs.
func NewScheduler(gpus []PhysicalGPU, reserveHeadroomMB uint64, hostShimPath string) (*Scheduler, error) {
	if len(gpus) == 0 {
		return nil, errors.New("scheduler requires at least one physical GPU")
	}
	if hostShimPath == "" {
		hostShimPath = DefaultHostShimPath
	}
	now := time.Now()
	s := &Scheduler{
		gpus:           make(map[int]*gpuReservationState, len(gpus)),
		hostShimPath:   hostShimPath,
		pods:           map[string]PodScheduleDecision{},
		reservedAt:     map[string]time.Time{},
		reservationTTL: DefaultAdmissionTTL,
		nowFn:          time.Now,
		quotaPolicy:    DefaultQuotaPolicy(),
		teamSpecs:      map[string]TeamQuotaSpec{},
		lastActiveAt:   now,
	}
	for _, g := range gpus {
		if g.TotalMemoryMB <= reserveHeadroomMB {
			return nil, fmt.Errorf("gpu %d total memory (%d MiB) <= reserve (%d MiB)", g.Index, g.TotalMemoryMB, reserveHeadroomMB)
		}
		s.gpus[g.Index] = &gpuReservationState{
			gpu:           g,
			allocatableMB: g.TotalMemoryMB - reserveHeadroomMB,
			healthy:       true,
		}
		s.orderedIdxs = append(s.orderedIdxs, g.Index)
	}
	sort.Ints(s.orderedIdxs)
	return s, nil
}

// SetQuotaPolicy installs a validated turnkey QuotaPolicy (embedded team quotas, Run:ai compat, autoscale, chargeback).
func (s *Scheduler) SetQuotaPolicy(policy QuotaPolicy) error {
	norm, err := NormalizeQuotaPolicy(policy)
	if err != nil {
		return err
	}
	idx := make(map[string]TeamQuotaSpec, len(norm.Teams))
	for _, t := range norm.Teams {
		idx[strings.ToLower(t.Team)] = t
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.quotaPolicy = norm
	s.teamSpecs = idx
	return nil
}

// QuotaPolicySnapshot returns a copy of the active QuotaPolicy.
func (s *Scheduler) QuotaPolicySnapshot() QuotaPolicy {
	s.mu.RLock()
	defer s.mu.RUnlock()
	cp := s.quotaPolicy
	if len(s.quotaPolicy.Teams) > 0 {
		cp.Teams = append([]TeamQuotaSpec(nil), s.quotaPolicy.Teams...)
	}
	if s.quotaPolicy.DefaultTeamQuota != nil {
		dq := *s.quotaPolicy.DefaultTeamQuota
		cp.DefaultTeamQuota = &dq
	}
	return cp
}

func (s *Scheduler) lookupTeamQuotaLocked(team string) (TeamQuotaSpec, bool) {
	if sp, ok := s.teamSpecs[strings.ToLower(strings.TrimSpace(team))]; ok {
		return sp, true
	}
	if s.quotaPolicy.DefaultTeamQuota != nil {
		dq := *s.quotaPolicy.DefaultTeamQuota
		dq.Team = team
		return dq, true
	}
	return TeamQuotaSpec{}, false
}

// SetGPUHealth updates live health for a single GPU without affecting sibling GPUs.
func (s *Scheduler) SetGPUHealth(gpuIndex int, healthy bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st, ok := s.gpus[gpuIndex]; ok {
		st.healthy = healthy
	}
}

// SetReservationTTL configures how long webhook reservations persist before automatic eviction (0 disables TTL pruning).
func (s *Scheduler) SetReservationTTL(ttl time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reservationTTL = ttl
}

// SetClock overrides the scheduler clock for deterministic reservation TTL and idle scale-to-zero tests.
func (s *Scheduler) SetClock(nowFn func() time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if nowFn == nil {
		s.nowFn = time.Now
	} else {
		s.nowFn = nowFn
	}
	if len(s.pods) == 0 {
		s.lastActiveAt = s.nowLocked()
	}
}

func (s *Scheduler) nowLocked() time.Time {
	if s.nowFn != nil {
		return s.nowFn()
	}
	return time.Now()
}

func (s *Scheduler) pruneExpiredLocked() int {
	if s.reservationTTL <= 0 || len(s.reservedAt) == 0 {
		return 0
	}
	cutoff := s.nowLocked().Add(-s.reservationTTL)
	var expired []string
	for uid, ts := range s.reservedAt {
		if !ts.After(cutoff) {
			expired = append(expired, uid)
		}
	}
	for _, uid := range expired {
		s.releasePodLocked(uid)
	}
	return len(expired)
}

// ReconcileActivePods releases any reserved pod UIDs not present in activeUIDs and returns the count evicted.
func (s *Scheduler) ReconcileActivePods(activeUIDs map[string]bool) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	var stale []string
	for uid := range s.pods {
		if !activeUIDs[uid] {
			stale = append(stale, uid)
		}
	}
	for _, uid := range stale {
		s.releasePodLocked(uid)
	}
	return len(stale)
}

// ParsePodGPURequest extracts native open-vgpu, drop-in HAMi, or drop-in Run:ai resource limits & annotations from a Pod.
// Returns matched=false when the Pod requests no fractional/virtual GPU resources.
func ParsePodGPURequest(podUID, podName string, limits map[string]string, annotations map[string]string) (PodGPURequest, bool, error) {
	return ParsePodGPURequestWithMeta(podUID, podName, "", limits, nil, annotations, true)
}

// ParsePodGPURequestWithMeta extracts fractional GPU requests along with namespace, team/project attribution,
// and optional drop-in Run:ai pod annotation compatibility (gpu-fraction, gpu-memory, run.ai/project).
func ParsePodGPURequestWithMeta(
	podUID, podName, namespace string,
	limits, labels, annotations map[string]string,
	runaiCompat bool,
) (PodGPURequest, bool, error) {
	first := func(m map[string]string, keys ...string) string {
		for _, k := range keys {
			if v := strings.TrimSpace(m[k]); v != "" {
				return v
			}
		}
		return ""
	}

	rawCount := first(limits, "open-vgpu.ai/gpu", "nvidia.com/vgpu", "hami.io/vgpu")
	rawMem := first(limits, "open-vgpu.ai/gpumem", "nvidia.com/gpumem")
	if rawMem == "" {
		rawMem = first(annotations, "open-vgpu.ai/gpumem", "nvidia.com/gpumem")
	}
	rawMemPct := first(limits, "open-vgpu.ai/gpumem-percentage", "nvidia.com/gpumem-percentage")
	if rawMemPct == "" {
		rawMemPct = first(annotations, "open-vgpu.ai/gpumem-percentage", "nvidia.com/gpumem-percentage")
	}
	rawCores := first(limits, "open-vgpu.ai/gpucores", "nvidia.com/gpucores")
	if rawCores == "" {
		rawCores = first(annotations, "open-vgpu.ai/gpucores", "nvidia.com/gpucores")
	}

	runaiMigrated := false
	runaiFracPct := 0
	if runaiCompat {
		rawRunAIMem := first(annotations, "run.ai/gpu-memory", "run.ai/gpu.memory", "gpu-memory")
		rawRunAIFrac := first(annotations, "run.ai/gpu-fraction", "gpu-fraction")
		if rawMem == "" && rawRunAIMem != "" {
			rawMem = rawRunAIMem
			runaiMigrated = true
		}
		if rawMem == "" && rawMemPct == "" && rawRunAIFrac != "" {
			pct, err := ParseRunAIFractionPct(rawRunAIFrac)
			if err != nil {
				return PodGPURequest{}, true, err
			}
			runaiFracPct = pct
			runaiMigrated = true
		}
		if runaiMigrated && rawCount == "" {
			rawCount = first(limits, "nvidia.com/gpu")
		}
	}

	// open-vgpu.ai/gpu on its own asks for device-plugin slices. The kubelet picks their GPU and
	// limit at Allocate, and env set here would override both with a whole GPU the pod may not hold.
	if rawMem == "" && rawMemPct == "" && rawCores == "" && !runaiMigrated && first(limits, "nvidia.com/vgpu", "hami.io/vgpu") == "" {
		return PodGPURequest{}, false, nil
	}

	count := 1
	if rawCount != "" {
		n, err := strconv.Atoi(rawCount)
		if err != nil || n < 1 || n > 16 {
			return PodGPURequest{}, true, fmt.Errorf("invalid GPU count %q", rawCount)
		}
		count = n
	}

	var memMB uint64
	if rawMem != "" {
		v, err := parseMiBString(rawMem)
		if err != nil || v < 128 {
			return PodGPURequest{}, true, fmt.Errorf("invalid gpumem %q (minimum 128 MiB)", rawMem)
		}
		memMB = v
	}

	memPct := runaiFracPct
	if rawMemPct != "" {
		p, err := strconv.Atoi(rawMemPct)
		if err != nil || p < 1 || p > 100 {
			return PodGPURequest{}, true, fmt.Errorf("invalid gpumem-percentage %q", rawMemPct)
		}
		memPct = p
	}
	if memMB == 0 && memPct == 0 {
		memPct = 100
	}

	coresPct := 0 // no gpucores: no compute share is reserved, the pod shares the GPU
	if rawCores != "" {
		c, err := strconv.Atoi(rawCores)
		if err != nil || c < 1 || c > 100 {
			return PodGPURequest{}, true, fmt.Errorf("invalid gpucores %q (must be 1..100)", rawCores)
		}
		coresPct = c
	}

	policy := PolicyBinpack
	rawPol := strings.ToLower(first(annotations, "open-vgpu.ai/scheduler-policy", "hami.io/node-scheduler-policy"))
	if rawPol == "spread" {
		policy = PolicySpread
	} else if rawPol != "" && rawPol != "binpack" {
		return PodGPURequest{}, true, fmt.Errorf("unknown scheduler policy %q", rawPol)
	}

	parseCSVSet := func(raw string) map[string]bool {
		if raw == "" {
			return nil
		}
		out := map[string]bool{}
		for _, tok := range strings.Split(raw, ",") {
			if t := strings.TrimSpace(tok); t != "" {
				out[t] = true
			}
		}
		return out
	}

	team := ResolvePodTeam(namespace, labels, annotations)
	rawPrio := first(annotations, "open-vgpu.ai/priority", "nodus.ai/priority", "run.ai/priority")
	if rawPrio == "" {
		rawPrio = first(labels, "open-vgpu.ai/priority", "nodus.ai/priority", "run.ai/priority")
	}
	var prio TeamPriority
	if rawPrio != "" {
		prio = normalizePriority(rawPrio)
	}

	gang := first(annotations, "scheduling.k8s.io/group-name", "open-vgpu.ai/gang-group", "run.ai/workload-name")
	if gang == "" {
		gang = first(labels, "scheduling.k8s.io/group-name", "open-vgpu.ai/gang-group", "run.ai/workload-name")
	}
	queue := first(annotations, "kueue.x-k8s.io/queue-name", "run.ai/project")
	if queue == "" {
		queue = first(labels, "kueue.x-k8s.io/queue-name", "run.ai/project")
	}

	return PodGPURequest{
		PodUID:           podUID,
		PodName:          podName,
		Namespace:        strings.TrimSpace(namespace),
		Team:             team,
		Priority:         prio,
		RunAIMigrated:    runaiMigrated,
		Count:            count,
		MemoryMBPerGPU:   memMB,
		MemoryPctPerGPU:  memPct,
		ComputePctPerGPU: coresPct,
		Policy:           policy,
		UseGPUType:       first(annotations, "open-vgpu.ai/use-gputype", "nvidia.com/use-gputype", "run.ai/gpu-type"),
		UseGPUUUIDs:      parseCSVSet(first(annotations, "open-vgpu.ai/use-gpuuuid", "nvidia.com/use-gpuuuid")),
		NoUseGPUUUIDs:    parseCSVSet(first(annotations, "open-vgpu.ai/nouse-gpuuuid", "nvidia.com/nouse-gpuuuid")),
		GangGroup:        gang,
		QueueName:        queue,
	}, true, nil
}

func parseMiBString(raw string) (uint64, error) {
	s := strings.TrimSpace(strings.ToLower(raw))
	mult := uint64(1)
	switch {
	case strings.HasSuffix(s, "gib"), strings.HasSuffix(s, "gi"), strings.HasSuffix(s, "gb"), strings.HasSuffix(s, "g"):
		s = strings.TrimRight(s, "gib")
		mult = 1024
	case strings.HasSuffix(s, "mib"), strings.HasSuffix(s, "mi"), strings.HasSuffix(s, "mb"), strings.HasSuffix(s, "m"):
		s = strings.TrimRight(s, "mib")
	case strings.HasSuffix(s, "k"):
		// The API server rewrites a plain limit such as "3000" to "3k" before the webhook sees it.
		s = strings.TrimSuffix(s, "k")
		mult = 1000
	}
	v, err := strconv.ParseUint(strings.TrimSpace(s), 10, 64)
	if err != nil {
		return 0, err
	}
	return v * mult, nil
}

// SchedulePod atomically selects optimal GPU(s) for a Pod and reserves its VRAM + compute quota.
func (s *Scheduler) SchedulePod(req PodGPURequest) (PodScheduleDecision, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.schedulePodLocked(req)
}

// ScheduleGang atomically schedules a Volcano PodGroup or Kueue Workload gang (all-or-nothing across minMember).
func (s *Scheduler) ScheduleGang(gangID string, minMember int, members []PodGPURequest) ([]PodScheduleDecision, error) {
	if gangID == "" || minMember < 1 || len(members) < minMember {
		return nil, fmt.Errorf("invalid gang request %q: minMember=%d len=%d", gangID, minMember, len(members))
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	admitted := make([]PodScheduleDecision, 0, len(members))
	for _, m := range members {
		m.GangGroup = gangID
		dec, err := s.schedulePodLocked(m)
		if err != nil {
			continue
		}
		admitted = append(admitted, dec)
	}
	if len(admitted) < minMember {
		// Atomic rollback: release every partial reservation so gang jobs never deadlock!
		for _, dec := range admitted {
			s.releasePodLocked(dec.PodUID)
		}
		return nil, fmt.Errorf("gang %q failed atomic minMember=%d admission (only %d/%d fit)", gangID, minMember, len(admitted), len(members))
	}
	return admitted, nil
}

// ReleasePod releases a Pod's reserved VRAM and compute share when the Pod terminates.
func (s *Scheduler) ReleasePod(podUID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.releasePodLocked(podUID)
}

func (s *Scheduler) releasePodLocked(podUID string) bool {
	dec, ok := s.pods[podUID]
	if !ok {
		return false
	}
	for i, idx := range dec.GPUIndices {
		if st, exists := s.gpus[idx]; exists {
			if st.reservedMB >= dec.MemoryMBPerGPU[i] {
				st.reservedMB -= dec.MemoryMBPerGPU[i]
			} else {
				st.reservedMB = 0
			}
			if st.reservedCores >= dec.ComputePctPerGPU {
				st.reservedCores -= dec.ComputePctPerGPU
			} else {
				st.reservedCores = 0
			}
			if st.activePodCount > 0 {
				st.activePodCount--
			}
		}
	}
	delete(s.pods, podUID)
	delete(s.reservedAt, podUID)
	if len(s.pods) == 0 {
		s.lastActiveAt = s.nowLocked()
	}
	return true
}

func (s *Scheduler) preemptiblePodNamesLocked() []string {
	var names []string
	for _, dec := range s.pods {
		if dec.Preemptible {
			lbl := strings.TrimSpace(dec.PodName)
			if lbl == "" {
				lbl = dec.PodUID
			}
			names = append(names, lbl)
		}
	}
	sort.Strings(names)
	return names
}

func (s *Scheduler) schedulePodLocked(req PodGPURequest) (PodScheduleDecision, error) {
	if req.PodUID == "" {
		return PodScheduleDecision{}, errors.New("pod_uid is required")
	}
	s.pruneExpiredLocked()
	if existing, dup := s.pods[req.PodUID]; dup {
		s.reservedAt[req.PodUID] = s.nowLocked()
		return existing, nil
	}
	if req.Count < 1 {
		req.Count = 1
	}
	if req.ComputePctPerGPU < 0 || req.ComputePctPerGPU > 100 {
		req.ComputePctPerGPU = 100
	}
	if req.Policy == "" {
		req.Policy = PolicyBinpack
	}

	type candidate struct {
		idx      int
		needMB   uint64
		remAfter uint64
		freeNow  uint64
		coresNow int
	}
	var cands []candidate
	for _, idx := range s.orderedIdxs {
		st := s.gpus[idx]
		if !st.healthy {
			continue
		}
		if len(req.UseGPUUUIDs) > 0 && !req.UseGPUUUIDs[st.gpu.UUID] {
			continue
		}
		if len(req.NoUseGPUUUIDs) > 0 && req.NoUseGPUUUIDs[st.gpu.UUID] {
			continue
		}
		if req.UseGPUType != "" && !strings.Contains(strings.ToUpper(st.gpu.Name), strings.ToUpper(req.UseGPUType)) {
			continue
		}
		needMB := req.MemoryMBPerGPU
		if needMB == 0 {
			pct := req.MemoryPctPerGPU
			if pct <= 0 || pct > 100 {
				pct = 100
			}
			needMB = (st.allocatableMB * uint64(pct)) / 100
		}
		freeMB := st.allocatableMB - st.reservedMB
		if needMB == 0 || needMB > freeMB {
			continue
		}
		if st.reservedCores+req.ComputePctPerGPU > 100 {
			continue
		}
		cands = append(cands, candidate{
			idx:      idx,
			needMB:   needMB,
			remAfter: freeMB - needMB,
			freeNow:  freeMB,
			coresNow: st.reservedCores,
		})
	}
	team := strings.TrimSpace(req.Team)
	if team == "" {
		team = ResolvePodTeam(req.Namespace, nil, nil)
	}
	teamSpec, hasTeamSpec := s.lookupTeamQuotaLocked(team)
	if !hasTeamSpec && s.quotaPolicy.Mode == SchedulerModeEmbedded && s.quotaPolicy.StrictTeams {
		return PodScheduleDecision{}, fmt.Errorf("team %q has no configured GPU quota under strict_teams policy", team)
	}
	prio := PriorityNormal
	if req.Priority != "" {
		prio = normalizePriority(string(req.Priority))
	} else if hasTeamSpec && teamSpec.Priority != "" {
		prio = teamSpec.Priority
	}

	if len(cands) < req.Count {
		if victims := s.preemptiblePodNamesLocked(); len(victims) > 0 && (prio == PriorityGold || (hasTeamSpec && teamSpec.GuaranteedMemoryMB > 0)) {
			return PodScheduleDecision{}, fmt.Errorf(
				"insufficient GPU capacity: need %d GPU(s), only %d eligible (reclaimable borrowed burst pods: %s)",
				req.Count, len(cands), strings.Join(victims, ", "),
			)
		}
		return PodScheduleDecision{}, fmt.Errorf("insufficient GPU capacity: need %d GPU(s), only %d eligible", req.Count, len(cands))
	}

	// Sort single-GPU preference by policy (binpack = tightest remaining VRAM, spread = largest free VRAM).
	sort.Slice(cands, func(i, j int) bool {
		if req.Policy == PolicySpread {
			if cands[i].freeNow != cands[j].freeNow {
				return cands[i].freeNow > cands[j].freeNow
			}
			if cands[i].coresNow != cands[j].coresNow {
				return cands[i].coresNow < cands[j].coresNow
			}
			return cands[i].idx < cands[j].idx
		}
		// PolicyBinpack
		if cands[i].remAfter != cands[j].remAfter {
			return cands[i].remAfter < cands[j].remAfter
		}
		if cands[i].coresNow != cands[j].coresNow {
			return cands[i].coresNow > cands[j].coresNow
		}
		return cands[i].idx < cands[j].idx
	})

	chosen := cands[:req.Count]
	// Topology upgrade for multi-GPU pods (Count == 2): prefer NVLink peer pairs, then same-NUMA pairs!
	if req.Count == 2 && len(cands) >= 2 {
		bestScore := -1
		var bestPair [2]candidate
		for i := 0; i < len(cands); i++ {
			for j := i + 1; j < len(cands); j++ {
				gi := s.gpus[cands[i].idx].gpu
				gj := s.gpus[cands[j].idx].gpu
				topo := 0
				for _, peer := range gi.NVLinkPeers {
					if peer == gj.Index {
						topo += 100
						break
					}
				}
				if gi.NUMANode == gj.NUMANode {
					topo += 10
				}
				if topo > bestScore {
					bestScore = topo
					bestPair = [2]candidate{cands[i], cands[j]}
				}
			}
		}
		if bestScore > 0 {
			chosen = []candidate{bestPair[0], bestPair[1]}
		}
	}

	sort.Slice(chosen, func(i, j int) bool { return chosen[i].idx < chosen[j].idx })

	var podNeedMB uint64
	for _, c := range chosen {
		podNeedMB += c.needMB
	}
	podSlices := len(chosen)
	podCompute := req.ComputePctPerGPU * podSlices

	var curTeamMB uint64
	curTeamSlices := 0
	curTeamCompute := 0
	for _, existing := range s.pods {
		if strings.EqualFold(existing.Team, team) {
			for _, mb := range existing.MemoryMBPerGPU {
				curTeamMB += mb
			}
			curTeamSlices += len(existing.GPUIndices)
			curTeamCompute += existing.ComputePctPerGPU * len(existing.GPUIndices)
		}
	}

	if s.quotaPolicy.Mode == SchedulerModeEmbedded && hasTeamSpec {
		if teamSpec.MaxGPUs > 0 && curTeamSlices+podSlices > teamSpec.MaxGPUs {
			return PodScheduleDecision{}, fmt.Errorf(
				"team %q GPU slice quota exceeded: requesting %d would reach %d > max_gpus %d",
				team, podSlices, curTeamSlices+podSlices, teamSpec.MaxGPUs,
			)
		}
		if teamSpec.MaxComputePct > 0 && curTeamCompute+podCompute > teamSpec.MaxComputePct {
			return PodScheduleDecision{}, fmt.Errorf(
				"team %q GPU compute quota exceeded: requesting %d%% would reach %d%% > max_compute_pct %d%%",
				team, podCompute, curTeamCompute+podCompute, teamSpec.MaxComputePct,
			)
		}
		if !teamSpec.borrowAllowed() && teamSpec.GuaranteedMemoryMB > 0 && curTeamMB+podNeedMB > teamSpec.GuaranteedMemoryMB {
			return PodScheduleDecision{}, fmt.Errorf(
				"team %q over-quota borrowing disabled: requesting %d MiB would reach %d MiB > guaranteed_memory_mb %d MiB",
				team, podNeedMB, curTeamMB+podNeedMB, teamSpec.GuaranteedMemoryMB,
			)
		}
		if teamSpec.MaxMemoryMB > 0 && curTeamMB+podNeedMB > teamSpec.MaxMemoryMB {
			return PodScheduleDecision{}, fmt.Errorf(
				"team %q VRAM quota exceeded: requesting %d MiB would reach %d MiB > max_memory_mb %d MiB",
				team, podNeedMB, curTeamMB+podNeedMB, teamSpec.MaxMemoryMB,
			)
		}
	}

	var borrowedMB uint64
	if hasTeamSpec && teamSpec.GuaranteedMemoryMB > 0 {
		if curTeamMB >= teamSpec.GuaranteedMemoryMB {
			borrowedMB = podNeedMB
		} else if curTeamMB+podNeedMB > teamSpec.GuaranteedMemoryMB {
			borrowedMB = (curTeamMB + podNeedMB) - teamSpec.GuaranteedMemoryMB
		}
	}
	preemptible := prio == PriorityPreemptible || borrowedMB > 0

	gpuIdxs := make([]int, len(chosen))
	gpuUUIDs := make([]string, len(chosen))
	memPerGPU := make([]uint64, len(chosen))
	visParts := make([]string, len(chosen))
	devNodes := make([]DeviceNodeSpec, 0, len(chosen)+3)

	for i, c := range chosen {
		st := s.gpus[c.idx]
		st.reservedMB += c.needMB
		st.reservedCores += req.ComputePctPerGPU
		st.activePodCount++
		gpuIdxs[i] = c.idx
		gpuUUIDs[i] = st.gpu.UUID
		memPerGPU[i] = c.needMB
		// The runtime injects only the chosen GPUs and CUDA renumbers them from 0,
		// so a host index is wrong for any GPU but the first. UUIDs are stable.
		visParts[i] = st.gpu.UUID
		if visParts[i] == "" {
			visParts[i] = strconv.Itoa(c.idx)
		}
		devNodes = append(devNodes, DeviceNodeSpec{
			HostPath:      devicePath(st.gpu),
			ContainerPath: devicePath(st.gpu),
			Permissions:   "rw",
		})
	}
	devNodes = append(devNodes,
		DeviceNodeSpec{HostPath: "/dev/nvidiactl", ContainerPath: "/dev/nvidiactl", Permissions: "rw"},
		DeviceNodeSpec{HostPath: "/dev/nvidia-uvm", ContainerPath: "/dev/nvidia-uvm", Permissions: "rw"},
		DeviceNodeSpec{HostPath: "/dev/nvidia-uvm-tools", ContainerPath: "/dev/nvidia-uvm-tools", Permissions: "rw"},
	)

	vis := strings.Join(visParts, ",")
	safeID := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			return r
		}
		return '-'
	}, req.PodUID)
	env := map[string]string{
		"LD_PRELOAD":             DefaultContainerShimPath,
		"VGPU_NAME":              safeID,
		"VGPU_SHARED":            "/dev/shm/open-vgpu-" + safeID + ".shm",
		"CUDA_VISIBLE_DEVICES":   vis,
		"NVIDIA_VISIBLE_DEVICES": vis,
	}
	if len(chosen) == 1 {
		env["VGPU_MEM_LIMIT_MB"] = strconv.FormatUint(memPerGPU[0], 10)
		env["CUDA_DEVICE_MEMORY_LIMIT"] = strconv.FormatUint(memPerGPU[0], 10) + "m"
		env["CUDA_DEVICE_MEMORY_LIMIT_0"] = strconv.FormatUint(memPerGPU[0], 10) + "m"
	} else {
		for ord, mb := range memPerGPU {
			env[fmt.Sprintf("CUDA_DEVICE_MEMORY_LIMIT_%d", ord)] = strconv.FormatUint(mb, 10) + "m"
		}
	}
	if req.ComputePctPerGPU > 0 && req.ComputePctPerGPU < 100 {
		pct := strconv.Itoa(req.ComputePctPerGPU)
		env["VGPU_SM_LIMIT"] = pct
		env["VGPU_COMPUTE_PCT"] = pct
		env["VGPU_COMPUTE_ENFORCE"] = "1"
		env["CUDA_DEVICE_SM_LIMIT"] = pct
	}

	dec := PodScheduleDecision{
		PodUID:           req.PodUID,
		PodName:          req.PodName,
		Namespace:        req.Namespace,
		Team:             team,
		Priority:         string(prio),
		BorrowedMB:       borrowedMB,
		Preemptible:      preemptible,
		GPUIndices:       gpuIdxs,
		GPUUUIDs:         gpuUUIDs,
		MemoryMBPerGPU:   memPerGPU,
		ComputePctPerGPU: req.ComputePctPerGPU,
		Policy:           string(req.Policy),
		GangGroup:        req.GangGroup,
		Spec: AllocationSpec{
			Env: env,
			Mounts: []MountSpec{
				{HostPath: s.hostShimPath, ContainerPath: DefaultContainerShimPath, ReadOnly: true},
			},
			Devices: devNodes,
		},
	}
	s.pods[req.PodUID] = dec
	s.reservedAt[req.PodUID] = s.nowLocked()
	s.lastActiveAt = s.nowLocked()
	return dec, nil
}

// GPUStatusSummary reports live per-GPU reservation state for Prometheus, DRA, and the built-in WebUI.
type GPUStatusSummary struct {
	Index          int     `json:"index"`
	UUID           string  `json:"uuid"`
	Name           string  `json:"name"`
	Healthy        bool    `json:"healthy"`
	TotalMemoryMB  uint64  `json:"total_memory_mb"`
	AllocatableMB  uint64  `json:"allocatable_mb"`
	ReservedMB     uint64  `json:"reserved_mb"`
	FreeMB         uint64  `json:"free_mb"`
	ReservedCores  int     `json:"reserved_cores_pct"`
	ActivePodCount int     `json:"active_pod_count"`
	NUMANode       int     `json:"numa_node"`
	NVLinkPeers    []int   `json:"nvlink_peers,omitempty"`
}

// Summary returns a snapshot of all GPUs and active pod decisions.
func (s *Scheduler) Summary() ([]GPUStatusSummary, []PodScheduleDecision) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneExpiredLocked()
	gpus := make([]GPUStatusSummary, 0, len(s.orderedIdxs))
	for _, idx := range s.orderedIdxs {
		st := s.gpus[idx]
		gpus = append(gpus, GPUStatusSummary{
			Index:          idx,
			UUID:           st.gpu.UUID,
			Name:           st.gpu.Name,
			Healthy:        st.healthy,
			TotalMemoryMB:  st.gpu.TotalMemoryMB,
			AllocatableMB:  st.allocatableMB,
			ReservedMB:     st.reservedMB,
			FreeMB:         st.allocatableMB - st.reservedMB,
			ReservedCores:  st.reservedCores,
			ActivePodCount: st.activePodCount,
			NUMANode:       st.gpu.NUMANode,
			NVLinkPeers:    append([]int(nil), st.gpu.NVLinkPeers...),
		})
	}
	pods := make([]PodScheduleDecision, 0, len(s.pods))
	for _, dec := range s.pods {
		pods = append(pods, dec)
	}
	sort.Slice(pods, func(i, j int) bool { return pods[i].PodUID < pods[j].PodUID })
	return gpus, pods
}
