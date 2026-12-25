package plugin

import (
	"context"
	"log"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultHealthThreshold is how many probes in a row must disagree with a GPU's current state
	// before it changes, so one slow or failed probe does not take slices away.
	DefaultHealthThreshold = 3
	maxProbeTimeout        = 10 * time.Second
)

// GPUProbe reports, by physical GPU index, which GPUs answer right now. A GPU missing from the
// result counts as not answering.
type GPUProbe func(ctx context.Context, gpus []PhysicalGPU) map[int]bool

// ParseGPUProbe reads `nvidia-smi --query-gpu=index,uuid,memory.total --format=csv,noheader,nounits`
// output. A GPU is healthy when it has a row with its UUID (its index if discovery found no UUID)
// and a memory size the driver could read. A GPU that fell off the bus has no row, or a row holding
// an error such as "[GPU is lost]" in place of the number.
func ParseGPUProbe(out string, gpus []PhysicalGPU) map[int]bool {
	answering := map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		parts := strings.Split(line, ",")
		if len(parts) != 3 {
			continue
		}
		mem, err := strconv.ParseUint(strings.TrimSpace(parts[2]), 10, 64)
		if err != nil || mem == 0 {
			continue
		}
		answering["index:"+strings.TrimSpace(parts[0])] = true
		answering["uuid:"+strings.TrimSpace(parts[1])] = true
	}
	health := make(map[int]bool, len(gpus))
	for _, g := range gpus {
		if g.UUID != "" {
			health[g.Index] = answering["uuid:"+g.UUID]
		} else {
			health[g.Index] = answering["index:"+strconv.Itoa(g.Index)]
		}
	}
	return health
}

// NvidiaSMIProbe returns a GPUProbe that asks nvidia-smi. It asks about all GPUs in one call. When
// that call fails or hangs, which a broken GPU can cause, it asks about each GPU on its own so that
// the healthy ones are still found.
func NvidiaSMIProbe(command string) GPUProbe {
	query := func(ctx context.Context, extra ...string) (string, error) {
		args := append(extra, "--query-gpu=index,uuid,memory.total", "--format=csv,noheader,nounits")
		cmd := exec.CommandContext(ctx, command, args...)
		cmd.WaitDelay = time.Second // do not wait on a child that keeps the pipe open
		out, err := cmd.Output()
		return string(out), err
	}
	return func(ctx context.Context, gpus []PhysicalGPU) map[int]bool {
		// The first call gets half the time, so a hang leaves room to ask each GPU.
		first := ctx
		if deadline, ok := ctx.Deadline(); ok {
			var cancel context.CancelFunc
			first, cancel = context.WithTimeout(ctx, time.Until(deadline)/2)
			defer cancel()
		}
		if out, err := query(first); err == nil {
			return ParseGPUProbe(out, gpus)
		}
		health := make(map[int]bool, len(gpus))
		var mu sync.Mutex
		var wg sync.WaitGroup
		for _, g := range gpus {
			wg.Add(1)
			go func(g PhysicalGPU) {
				defer wg.Done()
				out, err := query(ctx, "--id="+smiID(g))
				ok := err == nil && ParseGPUProbe(out, []PhysicalGPU{g})[g.Index]
				mu.Lock()
				health[g.Index] = ok
				mu.Unlock()
			}(g)
		}
		wg.Wait()
		return health
	}
}

// smiID names one GPU for nvidia-smi --id: its UUID, which stays the same when another GPU drops
// off the bus and nvidia-smi renumbers the rest, else its index.
func smiID(g PhysicalGPU) string {
	if g.UUID != "" {
		return g.UUID
	}
	return strconv.Itoa(g.Index)
}

// HealthMonitor probes the physical GPUs on a timer and feeds the result to Server.SetGPUHealth,
// which takes a failed GPU's slices away from the kubelet and leaves its siblings available.
type HealthMonitor struct {
	Server    *Server
	Probe     GPUProbe
	Interval  time.Duration
	Threshold int    // probes in a row needed to change a GPU's state (DefaultHealthThreshold if < 1)
	OnChange  func() // called after a round that changed at least one GPU

	stuckGrace time.Duration // extra wait for a probe past its timeout (2s if 0)
}

// Run probes until ctx is cancelled.
func (m *HealthMonitor) Run(ctx context.Context) {
	threshold := m.Threshold
	if threshold < 1 {
		threshold = DefaultHealthThreshold
	}
	timeout := m.Interval
	if timeout > maxProbeTimeout {
		timeout = maxProbeTimeout
	}
	grace := m.stuckGrace
	if grace == 0 {
		grace = 2 * time.Second
	}
	gpus := m.Server.alloc.PhysicalGPUs()
	healthy := make(map[int]bool, len(gpus))
	streak := make(map[int]int, len(gpus))
	for _, g := range gpus {
		healthy[g.Index] = true
	}

	// A probe can block in the driver where no signal reaches it, so each one runs in its own
	// goroutine and the next one only starts once it has returned.
	var running chan map[int]bool
	tick := time.NewTicker(m.Interval)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		if running == nil {
			running = make(chan map[int]bool, 1)
			go func(done chan<- map[int]bool) {
				pctx, cancel := context.WithTimeout(ctx, timeout)
				defer cancel()
				done <- m.Probe(pctx, gpus)
			}(running)
		}
		var seen map[int]bool // stays empty when the probe is stuck: nothing answered
		select {
		case <-ctx.Done():
			return
		case seen = <-running:
			running = nil
		case <-time.After(timeout + grace):
		}
		if ctx.Err() != nil {
			return // a probe cut short by shutdown says nothing about the GPUs
		}

		changed := false
		for _, g := range gpus {
			if seen[g.Index] == healthy[g.Index] {
				streak[g.Index] = 0
				continue
			}
			if streak[g.Index]++; streak[g.Index] < threshold {
				continue
			}
			streak[g.Index] = 0
			healthy[g.Index] = seen[g.Index]
			m.Server.SetGPUHealth(g.Index, healthy[g.Index])
			changed = true
			if healthy[g.Index] {
				log.Printf("GPU %d (%s) answers again, its slices are available", g.Index, g.UUID)
			} else {
				log.Printf("GPU %d (%s) failed %d health probes in a row, marking its slices unhealthy", g.Index, g.UUID, threshold)
			}
		}
		if changed && m.OnChange != nil {
			m.OnChange()
		}
	}
}
