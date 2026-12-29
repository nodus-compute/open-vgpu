package plugin

import (
	"errors"
	"log"
	"time"
)

// The kube-scheduler sees one number of free units per node. When those units are spread over several
// GPUs, a pod that fits the number but no single GPU is sent here, refused, replaced by its Deployment
// and sent here again, many times a second. So after such a refusal the plugin offers the free units of
// one GPU only, the one with the most. The number the scheduler sees is then memory a pod can really
// get, and a pod that needs more stays Pending like any other pod that does not fit.

const (
	// unitHoldTime is how long units stay withheld after the last refusal. The pod that did not fit may
	// be gone by then, and nothing tells the plugin.
	unitHoldTime = 10 * time.Minute
	// defaultSplitWait delays the refusal until the kubelet has published the lower number, which it does
	// every 10 seconds by default. Refused earlier, the replacement pod would come straight back.
	defaultSplitWait = 12 * time.Second
)

// errSplitUnits is returned for units that are not all on one GPU. The amount follows it.
var errSplitUnits = errors.New("no single GPU has")

// unitHold is guarded by Server.mu.
type unitHold struct {
	free     map[string]bool // units last known to be free
	withheld map[string]bool // the part of free that is not offered, nil when nothing is withheld
	timer    *time.Timer
}

// noteFreeUnits records what the kubelet says is free. It leaves out withheld units, which are free too.
func (s *Server) noteFreeUnits(available []string) {
	if !s.alloc.Config().MemoryUnits() {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	free := make(map[string]bool, len(available)+len(s.hold.withheld))
	for _, id := range available {
		free[id] = true
	}
	for id := range s.hold.withheld {
		free[id] = true
	}
	s.hold.free = free
}

// unitsRefused starts withholding, or restarts its clock.
func (s *Server) unitsRefused(ids []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hold.free == nil {
		s.hold.free = map[string]bool{}
	}
	for _, id := range ids { // refused, so still free
		s.hold.free[id] = true
	}
	s.withholdLocked()
	log.Printf("free GPU memory is split: offering one GPU's free units and withholding %d for %s", len(s.hold.withheld), unitHoldTime)
	if s.hold.timer != nil {
		s.hold.timer.Stop()
	}
	var timer *time.Timer
	timer = time.AfterFunc(unitHoldTime, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.hold.timer == timer { // not restarted meanwhile
			s.hold = unitHold{}
			s.signalLocked()
		}
	})
	s.hold.timer = timer
}

// unitsGranted moves the offer along when the GPU it is on fills up.
func (s *Server) unitsGranted(ids []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, id := range ids {
		delete(s.hold.free, id)
	}
	if s.hold.withheld != nil {
		s.withholdLocked()
	}
}

// withholdLocked withholds every free unit that is not on the healthy GPU with the most free units.
func (s *Server) withholdLocked() {
	count := map[int]int{}
	devices := s.alloc.Devices()
	for _, d := range devices {
		if s.hold.free[d.ID] && s.health[d.PhysicalIndex] {
			count[d.PhysicalIndex]++
		}
	}
	best := -1
	for _, d := range devices { // in GPU order, so a tie always goes to the same GPU
		if n := count[d.PhysicalIndex]; n > 0 && (best < 0 || n > count[best]) {
			best = d.PhysicalIndex
		}
	}
	withheld := map[string]bool{}
	for _, d := range devices {
		if s.hold.free[d.ID] && d.PhysicalIndex != best {
			withheld[d.ID] = true
		}
	}
	s.hold.withheld = withheld
	s.signalLocked()
}

// withheldUnits returns the units not to offer to the kubelet right now. The map is never modified.
func (s *Server) withheldUnits() map[string]bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.hold.withheld
}
