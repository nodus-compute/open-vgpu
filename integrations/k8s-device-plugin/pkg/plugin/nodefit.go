package plugin

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// NodeInfo is what the webhook knows about the node it pins pods to.
type NodeInfo struct {
	Labels      map[string]string
	Taints      []NodeTaint
	Allocatable map[string]string // status.allocatable
}

// advertisedQuantity is what a node offers of each webhook resource. The webhook does the real
// accounting, per GPU, before the pod has a node. The node only has to offer the names, so that a
// pod can keep them in its limits and a ResourceQuota on them counts it.
const advertisedQuantity = "1099511627776"

// NodeTaint is one entry of a node's spec.taints.
type NodeTaint struct {
	Key    string `json:"key"`
	Value  string `json:"value"`
	Effect string `json:"effect"`
}

type podToleration struct {
	Key      string `json:"key"`
	Operator string `json:"operator"`
	Value    string `json:"value"`
	Effect   string `json:"effect"`
}

type nodeSelectorRequirement struct {
	Key      string   `json:"key"`
	Operator string   `json:"operator"`
	Values   []string `json:"values"`
}

type nodeSelectorTerm struct {
	MatchExpressions []nodeSelectorRequirement `json:"matchExpressions"`
	MatchFields      []nodeSelectorRequirement `json:"matchFields"`
}

// whyPodCannotRunOn names the first of the pod's own placement rules that node does not meet, or
// returns "" when none stands in the way. The webhook pins the pod to node, so a pod that cannot
// run there would be admitted, stay Pending for good and hold its reservation: nothing retries a
// pod that exists. Refused instead, its controller creates it again and the retry may reach the
// plugin of a node that fits.
//
// info is nil until the node has been read. The rules that need its labels or taints are skipped
// then: a rule that cannot be checked refuses nothing. CPU, memory, pod affinity and volumes are
// the scheduler's to check and are not looked at here.
func whyPodCannotRunOn(pod *partialPod, node string, info *NodeInfo) string {
	if n := pod.Spec.NodeName; n != "" && n != node {
		return fmt.Sprintf("it sets nodeName %q", n)
	}
	if info != nil {
		for k, v := range pod.Spec.NodeSelector {
			if have, ok := info.Labels[k]; !ok || have != v {
				return fmt.Sprintf("its nodeSelector asks for %s=%s", k, v)
			}
		}
	}
	if terms := requiredNodeTerms(pod.Spec.Affinity); len(terms) > 0 {
		fits := false
		for _, t := range terms { // alternatives
			if termMatches(t, node, info) {
				fits = true
				break
			}
		}
		if !fits {
			return "no term of its required node affinity matches"
		}
	}
	if info != nil {
		// A pod that names its node skips the scheduler, and the kubelet only turns it away for
		// a NoExecute taint.
		bound := pod.Spec.NodeName == node
		for _, taint := range info.Taints {
			if taint.Effect != "NoExecute" && (bound || taint.Effect != "NoSchedule") {
				continue
			}
			if !tolerated(taint, pod.Spec.Tolerations) {
				return fmt.Sprintf("it does not tolerate the taint %s=%s:%s", taint.Key, taint.Value, taint.Effect)
			}
		}
	}
	return ""
}

func requiredNodeTerms(affinity map[string]any) []nodeSelectorTerm {
	if affinity == nil {
		return nil
	}
	raw, err := json.Marshal(affinity)
	if err != nil {
		return nil
	}
	var a struct {
		NodeAffinity struct {
			Required struct {
				Terms []nodeSelectorTerm `json:"nodeSelectorTerms"`
			} `json:"requiredDuringSchedulingIgnoredDuringExecution"`
		} `json:"nodeAffinity"`
	}
	if json.Unmarshal(raw, &a) != nil {
		return nil
	}
	return a.NodeAffinity.Required.Terms
}

// termMatches follows the scheduler: every requirement of a term has to hold, and a term with no
// requirement matches no node.
func termMatches(t nodeSelectorTerm, node string, info *NodeInfo) bool {
	if len(t.MatchExpressions) == 0 && len(t.MatchFields) == 0 {
		return false
	}
	for _, r := range t.MatchFields {
		if r.Key == "metadata.name" && !requirementHolds(r, node, true) {
			return false
		}
	}
	if info == nil {
		return true
	}
	for _, r := range t.MatchExpressions {
		value, has := info.Labels[r.Key]
		if !requirementHolds(r, value, has) {
			return false
		}
	}
	return true
}

func requirementHolds(r nodeSelectorRequirement, value string, has bool) bool {
	in := false
	for _, v := range r.Values {
		if v == value {
			in = true
		}
	}
	switch r.Operator {
	case "In":
		return has && in
	case "NotIn":
		return !has || !in
	case "Exists":
		return has
	case "DoesNotExist":
		return !has
	case "Gt", "Lt":
		if !has || len(r.Values) != 1 {
			return false
		}
		have, err1 := strconv.ParseInt(value, 10, 64)
		want, err2 := strconv.ParseInt(r.Values[0], 10, 64)
		if err1 != nil || err2 != nil {
			return false
		}
		return (r.Operator == "Gt" && have > want) || (r.Operator == "Lt" && have < want)
	}
	return true // an operator this code does not know: the API server's validation decides
}

func tolerated(taint NodeTaint, tolerations []podToleration) bool {
	for _, t := range tolerations {
		if t.Effect != "" && t.Effect != taint.Effect {
			continue
		}
		if t.Operator == "Exists" && (t.Key == "" || t.Key == taint.Key) {
			return true
		}
		if t.Key != taint.Key {
			continue
		}
		if equal := t.Operator == "" || t.Operator == "Equal"; !equal || t.Value == taint.Value {
			return true // an operator this code does not know is left to the scheduler
		}
	}
	return false
}

// NewNodeGetter reads a node's labels, taints and allocatable resources through the Kubernetes API.
func NewNodeGetter(api *APIClient) func(ctx context.Context, node string) (NodeInfo, error) {
	return func(ctx context.Context, node string) (NodeInfo, error) {
		var obj struct {
			Metadata struct {
				Labels map[string]string `json:"labels"`
			} `json:"metadata"`
			Spec struct {
				Taints []NodeTaint `json:"taints"`
			} `json:"spec"`
			Status struct {
				Allocatable map[string]string `json:"allocatable"`
			} `json:"status"`
		}
		if err := api.do(ctx, http.MethodGet, "/api/v1/nodes/"+url.PathEscape(node), nil, &obj); err != nil {
			return NodeInfo{}, err
		}
		return NodeInfo{Labels: obj.Metadata.Labels, Taints: obj.Spec.Taints, Allocatable: obj.Status.Allocatable}, nil
	}
}

// NewResourceAdvertiser adds the webhook's resource names to a node's capacity. The kubelet leaves
// extended resources it does not manage alone, so this holds until someone removes them.
func NewResourceAdvertiser(api *APIClient) func(ctx context.Context, node string, names []string) error {
	return func(ctx context.Context, node string, names []string) error {
		capacity := map[string]string{}
		for _, n := range names {
			capacity[n] = advertisedQuantity
		}
		patch, _ := json.Marshal(map[string]any{"status": map[string]any{"capacity": capacity}})
		return api.do(ctx, http.MethodPatch, "/api/v1/nodes/"+url.PathEscape(node)+"/status", patch, nil)
	}
}

// WatchNode keeps the server's view of its node current until ctx is cancelled. Labels and taints
// change while the plugin runs, a cordon being the common case. After a failed read the last view
// is kept.
//
// With advertise it also keeps the webhook's resource names on the node. While the node offers
// all of them the webhook leaves a pod's request in its limits; until then, and when the node
// cannot be patched, it takes the names out as before, because no pod asking for a resource that
// its node does not offer is ever scheduled.
func (s *Server) WatchNode(ctx context.Context, get func(context.Context, string) (NodeInfo, error),
	advertise func(context.Context, string, []string) error, interval time.Duration) {
	s.mu.Lock()
	node := s.node
	s.nodeLookup = get
	s.mu.Unlock()
	tick := time.NewTicker(interval)
	defer tick.Stop()
	lastErr := ""
	problem := func(what string, err error) {
		if msg := what + err.Error(); ctx.Err() == nil && msg != lastErr {
			lastErr = msg
			log.Printf("%s: %v", what, err)
		}
	}
	for {
		info, err := get(ctx, node)
		if err != nil {
			problem("reading this node (the webhook cannot check a pod's nodeSelector, label affinity and tolerations against it)", err)
		} else {
			var missing []string
			for _, n := range webhookResources {
				// The quantity too: the kubelet sets a resource it has lost track of to 0, and a
				// pod asking for it would then wait on this node for good.
				if info.Allocatable[n] != advertisedQuantity {
					missing = append(missing, n)
				}
			}
			s.mu.Lock()
			s.nodeInfo = &info
			s.keepLimits = advertise != nil && len(missing) == 0
			s.mu.Unlock()
			if advertise == nil || len(missing) == 0 {
				lastErr = ""
			} else if err := advertise(ctx, node, missing); err != nil {
				problem("offering the webhook's resources on this node (they are taken out of pod limits, so a ResourceQuota on them counts nothing)", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// nodeFor returns what is known about a node: this plugin's own from WatchNode, another one's read
// through the API and kept for a few seconds. nil when it cannot be read.
func (s *Server) nodeFor(ctx context.Context, node string) *NodeInfo {
	s.mu.Lock()
	own, ownInfo, lookup := s.node, s.nodeInfo, s.nodeLookup
	cached, ok := s.otherNodes[node]
	s.mu.Unlock()
	if node == own {
		return ownInfo
	}
	if ok && time.Since(cached.read) < 10*time.Second {
		return cached.info
	}
	if lookup == nil {
		return nil
	}
	// Well inside the 10 s the API server gives a webhook by default.
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	entry := cachedNode{read: time.Now()}
	if info, err := lookup(ctx, node); err == nil {
		entry.info = &info
	} // a failed read is kept too, so that a node that cannot be read is not asked for on every pod
	s.mu.Lock()
	if s.otherNodes == nil || len(s.otherNodes) > 1024 {
		s.otherNodes = map[string]cachedNode{}
	}
	s.otherNodes[node] = entry
	s.mu.Unlock()
	return entry.info
}

type cachedNode struct {
	info *NodeInfo
	read time.Time
}

// APIClient makes authenticated requests to the Kubernetes API. The bearer token is re-read
// from TokenFile on every call because the kubelet rotates it.
type APIClient struct {
	BaseURL   string
	TokenFile string
	HTTP      *http.Client
	Namespace string // the plugin's own
}

// apiError is an answer of the API server other than success.
type apiError struct {
	Code int
	msg  string
}

func (e *apiError) Error() string { return e.msg }

// NewReservationClaimer returns the function /validate-pods uses to let a reservation through
// once. A signed reservation is valid on its own for reinvocationWindow, and a pod's env can be
// read by whoever may read the pod: without this, a second pod created with a copy inside that
// time would be let through with no memory reserved for it.
//
// The record is an Event named after the reservation, in the plugin's namespace. Creating one that
// exists fails, on every API server at once, and the API server deletes events by itself after
// its --event-ttl, one hour unless set otherwise.
//
// used tells whether claim was called for a reservation, for /mutate-pods to tell a pod it is asked
// about a second time from a copy of a pod that exists.
func NewReservationClaimer(api *APIClient) (claim, used func(ctx context.Context, id string) (bool, error)) {
	events := "/api/v1/namespaces/" + url.PathEscape(api.Namespace) + "/events"
	name := func(id string) string {
		sum := sha256.Sum256([]byte(id))
		return "open-vgpu-reservation-" + hex.EncodeToString(sum[:16])
	}
	used = func(ctx context.Context, id string) (bool, error) {
		err := api.get(ctx, events+"/"+name(id), nil)
		var answer *apiError
		if errors.As(err, &answer) && answer.Code == http.StatusNotFound {
			return false, nil
		}
		return err == nil, err
	}
	claim = func(ctx context.Context, id string) (bool, error) {
		now := time.Now().UTC().Format(time.RFC3339)
		event, _ := json.Marshal(map[string]any{
			"apiVersion": "v1", "kind": "Event",
			"metadata":       map[string]any{"name": name(id), "namespace": api.Namespace},
			"involvedObject": map[string]any{"apiVersion": "v1", "kind": "ServiceAccount", "name": "open-vgpu-device-plugin", "namespace": api.Namespace},
			"type":           "Normal", "reason": "ReservationUsed",
			"message":        "GPU reservation " + id + " was written on a pod",
			"source":         map[string]any{"component": "open-vgpu-webhook"},
			"firstTimestamp": now, "lastTimestamp": now, "count": 1,
		})
		err := api.do(ctx, http.MethodPost, events, event, nil)
		var answer *apiError
		if errors.As(err, &answer) && answer.Code == http.StatusConflict {
			return false, nil
		}
		return err == nil, err
	}
	return claim, used
}

func (c *APIClient) get(ctx context.Context, pathAndQuery string, into any) error {
	return c.do(ctx, http.MethodGet, pathAndQuery, nil, into)
}

// do sends one request. The body of a PATCH is a JSON merge patch.
func (c *APIClient) do(ctx context.Context, method, pathAndQuery string, body []byte, into any) error {
	token, err := os.ReadFile(c.TokenFile)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.BaseURL, "/")+pathAndQuery, bytes.NewReader(body))
	if err != nil {
		return err
	}
	if method == http.MethodPatch {
		req.Header.Set("Content-Type", "application/merge-patch+json")
	} else if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(token)))
	req.Header.Set("Accept", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	path := strings.SplitN(pathAndQuery, "?", 2)[0]
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return &apiError{Code: resp.StatusCode, msg: fmt.Sprintf("%s %s: %s: %s", method, path, resp.Status, strings.TrimSpace(string(body)))}
	}
	if into == nil {
		return nil
	}
	if err := json.NewDecoder(resp.Body).Decode(into); err != nil {
		return fmt.Errorf("decode %s: %w", path, err)
	}
	return nil
}
