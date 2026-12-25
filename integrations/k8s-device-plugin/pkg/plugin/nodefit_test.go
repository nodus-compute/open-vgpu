package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func withSpec(pod map[string]any, key string, value any) map[string]any {
	pod["spec"].(map[string]any)[key] = value
	return pod
}

func nodeAffinity(terms ...any) map[string]any {
	return map[string]any{"nodeAffinity": map[string]any{
		"requiredDuringSchedulingIgnoredDuringExecution": map[string]any{"nodeSelectorTerms": terms}}}
}

func term(kind, key, op string, values ...any) map[string]any {
	return map[string]any{kind: []any{map[string]any{"key": key, "operator": op, "values": values}}}
}

// The webhook pins the pod to the node whose plugin took the request, and the API server picks
// that plugin through the Service. A pod that cannot run on that node used to be admitted all the
// same: it stayed Pending, nothing retried it, and its reservation was held on a node it would
// never reach. Refused, its controller creates it again.
func TestWebhookRefusesAPodThatCannotRunOnItsNode(t *testing.T) {
	node := &NodeInfo{
		Labels: map[string]string{"kubernetes.io/hostname": "gpu-node-7", "pool": "a100", "gpus": "8"},
		Taints: []NodeTaint{
			{Key: "nvidia.com/gpu", Value: "present", Effect: "NoSchedule"},
			{Key: "soft", Effect: "PreferNoSchedule"},
		},
	}
	gpuToleration := []any{map[string]any{"key": "nvidia.com/gpu", "operator": "Exists", "effect": "NoSchedule"}}
	newPod := func() map[string]any {
		return withSpec(gpuPod(map[string]string{"nvidia.com/gpumem": "8192"}, nil), "tolerations", gpuToleration)
	}
	cases := []struct {
		name   string
		pod    map[string]any
		info   *NodeInfo
		refuse string // part of the reason, "" when the pod is placed
	}{
		{"nothing of its own", newPod(), node, ""},
		{"nodeName of this node", withSpec(newPod(), "nodeName", "gpu-node-7"), node, ""},
		{"nodeName of another node", withSpec(newPod(), "nodeName", "gpu-node-2"), node, `nodeName "gpu-node-2"`},
		{"nodeSelector that matches", withSpec(newPod(), "nodeSelector", map[string]any{"pool": "a100"}), node, ""},
		{"nodeSelector for another pool", withSpec(newPod(), "nodeSelector", map[string]any{"pool": "h100"}), node, "nodeSelector asks for pool=h100"},
		{"nodeSelector for a label the node lacks", withSpec(newPod(), "nodeSelector", map[string]any{"zone": "a"}), node, "nodeSelector asks for zone=a"},
		{"nodeSelector for another host", withSpec(newPod(), "nodeSelector", map[string]any{"kubernetes.io/hostname": "gpu-node-2"}), node, "kubernetes.io/hostname=gpu-node-2"},
		{"affinity for this node by name", withSpec(newPod(), "affinity", nodeAffinity(term("matchFields", "metadata.name", "In", "gpu-node-7"))), node, ""},
		{"affinity for another node by name", withSpec(newPod(), "affinity", nodeAffinity(term("matchFields", "metadata.name", "In", "gpu-node-2"))), node, "required node affinity"},
		{"affinity that excludes this node", withSpec(newPod(), "affinity", nodeAffinity(term("matchFields", "metadata.name", "NotIn", "gpu-node-7"))), node, "required node affinity"},
		{"affinity for another pool", withSpec(newPod(), "affinity", nodeAffinity(term("matchExpressions", "pool", "In", "h100", "l40"))), node, "required node affinity"},
		{"one of two terms matches", withSpec(newPod(), "affinity", nodeAffinity(
			term("matchExpressions", "pool", "In", "h100"), term("matchExpressions", "pool", "In", "a100"))), node, ""},
		{"NotIn a label the node lacks", withSpec(newPod(), "affinity", nodeAffinity(term("matchExpressions", "zone", "NotIn", "a"))), node, ""},
		{"Exists on a label the node lacks", withSpec(newPod(), "affinity", nodeAffinity(term("matchExpressions", "zone", "Exists"))), node, "required node affinity"},
		{"DoesNotExist on a label the node has", withSpec(newPod(), "affinity", nodeAffinity(term("matchExpressions", "pool", "DoesNotExist"))), node, "required node affinity"},
		{"Gt that holds", withSpec(newPod(), "affinity", nodeAffinity(term("matchExpressions", "gpus", "Gt", "4"))), node, ""},
		{"Gt that does not", withSpec(newPod(), "affinity", nodeAffinity(term("matchExpressions", "gpus", "Gt", "8"))), node, "required node affinity"},
		{"a term with no requirement", withSpec(newPod(), "affinity", nodeAffinity(map[string]any{})), node, "required node affinity"},
		{"only preferred affinity", withSpec(newPod(), "affinity", map[string]any{"nodeAffinity": map[string]any{
			"preferredDuringSchedulingIgnoredDuringExecution": []any{map[string]any{"weight": 1, "preference": term("matchExpressions", "pool", "In", "h100")}}}}), node, ""},
		{"no toleration for the node's taint", withSpec(newPod(), "tolerations", []any{}), node, "does not tolerate the taint nvidia.com/gpu=present:NoSchedule"},
		{"toleration for another value", withSpec(newPod(), "tolerations", []any{map[string]any{"key": "nvidia.com/gpu", "value": "absent"}}), node, "does not tolerate"},
		{"toleration for another effect", withSpec(newPod(), "tolerations", []any{map[string]any{"key": "nvidia.com/gpu", "operator": "Exists", "effect": "NoExecute"}}), node, "does not tolerate"},
		{"toleration by value", withSpec(newPod(), "tolerations", []any{map[string]any{"key": "nvidia.com/gpu", "operator": "Equal", "value": "present"}}), node, ""},
		{"toleration of everything", withSpec(newPod(), "tolerations", []any{map[string]any{"operator": "Exists"}}), node, ""},
		{"toleration with an operator from a newer Kubernetes", withSpec(newPod(), "tolerations", []any{map[string]any{"key": "nvidia.com/gpu", "operator": "Lt", "value": "5"}}), node, ""},
		// A pod that names its node is not scheduled, and the kubelet ignores NoSchedule.
		{"bound to this node, no toleration", withSpec(withSpec(newPod(), "tolerations", []any{}), "nodeName", "gpu-node-7"), node, ""},
		{"bound to this node, NoExecute taint", withSpec(withSpec(newPod(), "tolerations", []any{}), "nodeName", "gpu-node-7"),
			&NodeInfo{Taints: []NodeTaint{{Key: "maintenance", Effect: "NoExecute"}}}, "does not tolerate the taint maintenance=:NoExecute"},
		// The node has not been read: only what needs neither labels nor taints is checked.
		{"node unread, nodeSelector", withSpec(withSpec(newPod(), "tolerations", []any{}), "nodeSelector", map[string]any{"pool": "h100"}), nil, ""},
		{"node unread, label affinity", withSpec(newPod(), "affinity", nodeAffinity(term("matchExpressions", "pool", "In", "h100"))), nil, ""},
		{"node unread, nodeName of another node", withSpec(newPod(), "nodeName", "gpu-node-2"), nil, "nodeName"},
		{"node unread, affinity for another node by name", withSpec(newPod(), "affinity", nodeAffinity(term("matchFields", "metadata.name", "In", "gpu-node-2"))), nil, "required node affinity"},
	}
	for i, tc := range cases {
		srv := oneGPUServer(t)
		srv.SetNodeName("gpu-node-7")
		srv.nodeInfo = tc.info
		resp := admit(t, srv, "req-"+string(rune('a'+i)), false, tc.pod)
		gpus, pods := srv.Scheduler().Summary()
		if tc.refuse == "" {
			if !resp.Allowed || gpus[0].ReservedMB != 8192 {
				t.Fatalf("%s: expected the pod to be placed, got %+v", tc.name, resp.Status)
			}
			continue
		}
		if resp.Allowed || resp.Status == nil || resp.Status.Code != http.StatusConflict || !strings.Contains(resp.Status.Message, tc.refuse) ||
			!strings.Contains(resp.Status.Message, `"gpu-node-7"`) {
			t.Fatalf("%s: expected a refusal naming the node and %q, got allowed=%v %+v", tc.name, tc.refuse, resp.Allowed, resp.Status)
		}
		if gpus[0].ReservedMB != 0 || len(pods) != 0 {
			t.Fatalf("%s: a refused pod holds %d MiB", tc.name, gpus[0].ReservedMB)
		}
	}

	// The API server keeps one connection to the webhook's Service, so a retry would reach this
	// plugin again. A refusal that another node may not give closes it.
	connection := func(srv *Server, uid string, pod map[string]any) (bool, string) {
		raw, _ := json.Marshal(pod)
		body, _ := json.Marshal(map[string]any{"request": map[string]any{"uid": uid, "object": json.RawMessage(raw)}})
		rec := httptest.NewRecorder()
		srv.WebhookHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/mutate-pods", bytes.NewReader(body)))
		var review AdmissionReviewV1
		if err := json.Unmarshal(rec.Body.Bytes(), &review); err != nil || review.Response == nil {
			t.Fatalf("bad AdmissionReview %q: %v", rec.Body.String(), err)
		}
		return review.Response.Allowed, rec.Header().Get("Connection")
	}
	one := oneGPUServer(t)
	one.SetNodeName("gpu-node-7")
	if allowed, conn := connection(one, "c1", gpuPod(map[string]string{"nvidia.com/gpumem": "60000"}, nil)); !allowed || conn != "" {
		t.Fatalf("a placed pod: allowed=%v Connection=%q", allowed, conn)
	}
	if allowed, conn := connection(one, "c2", withSpec(newPod(), "nodeName", "gpu-node-2")); allowed || conn != "close" {
		t.Fatalf("a pod for another node: allowed=%v Connection=%q", allowed, conn)
	}
	if allowed, conn := connection(one, "c3", gpuPod(map[string]string{"nvidia.com/gpumem": "60000"}, nil)); allowed || conn != "close" {
		t.Fatalf("a pod this node has no room for: allowed=%v Connection=%q", allowed, conn)
	}
	if allowed, conn := connection(one, "c4", gpuPod(map[string]string{"nvidia.com/gpumem": "1"}, nil)); allowed || conn != "" {
		t.Fatalf("a pod no node would take: allowed=%v Connection=%q", allowed, conn)
	}

	// Without a node name the webhook pins nothing, so it has nothing to refuse.
	srv := oneGPUServer(t)
	if resp := admit(t, srv, "req-unpinned", false, withSpec(newPod(), "nodeName", "gpu-node-2")); !resp.Allowed {
		t.Fatalf("refused a pod the webhook does not pin: %+v", resp.Status)
	}
	// A pod that asks the webhook for nothing is not placed and not judged.
	srv.SetNodeName("gpu-node-7")
	plain := map[string]any{"metadata": map[string]any{"name": "web"}, "spec": map[string]any{
		"nodeName": "gpu-node-2", "containers": []any{map[string]any{"name": "web"}}}}
	if resp := admit(t, srv, "req-plain", false, plain); !resp.Allowed || resp.Patch != nil {
		t.Fatalf("a pod without a GPU request was touched: %+v", resp)
	}
}

func TestNodeIsReadFromTheAPI(t *testing.T) {
	status := http.StatusOK
	labels := map[string]string{"pool": "a100"}
	var gotPath string
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		if status != http.StatusOK {
			http.Error(w, `{"message":"nodes is forbidden"}`, status)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"metadata": map[string]any{"name": "gpu-node-7", "labels": labels},
			"spec":     map[string]any{"taints": []any{map[string]any{"key": "node.kubernetes.io/unschedulable", "effect": "NoSchedule"}}},
		})
	}))
	defer api.Close()
	tokenFile := filepath.Join(t.TempDir(), "token")
	_ = os.WriteFile(tokenFile, []byte("t"), 0o600)
	get := NewNodeGetter(&APIClient{BaseURL: api.URL, TokenFile: tokenFile, HTTP: api.Client()})

	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	watch := func() {
		ctx, cancel := context.WithCancel(context.Background())
		srv.WatchNode(ctx, func(_ context.Context, node string) (NodeInfo, error) {
			defer cancel() // one read, then stop
			return get(context.Background(), node)
		}, nil, time.Hour)
	}
	watch()
	if gotPath != "/api/v1/nodes/gpu-node-7" {
		t.Fatalf("unexpected request: %q", gotPath)
	}
	// The node is cordoned: a pod placed now would wait on it with its memory reserved.
	resp := admit(t, srv, "req-1", false, gpuPod(map[string]string{"nvidia.com/gpumem": "8192"}, nil))
	if resp.Allowed || !strings.Contains(resp.Status.Message, "node.kubernetes.io/unschedulable=:NoSchedule") {
		t.Fatalf("expected a refusal for the cordoned node, got %+v", resp)
	}
	// A failed read keeps the last view.
	status = http.StatusForbidden
	watch()
	if srv.nodeInfo == nil || srv.nodeInfo.Labels["pool"] != "a100" {
		t.Fatalf("a failed read dropped the node: %+v", srv.nodeInfo)
	}
	if _, err := get(context.Background(), "gpu-node-7"); err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatalf("expected the 403 as an error, got %v", err)
	}
}

// A plugin that has just started does not know what the running pods hold. Until it does, it must
// not place anything: the listing used to be tried once, and when it failed the webhook went on
// with an empty ledger.
func TestWebhookWaitsForTheReservations(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	srv.SetReservationsLoaded(false)
	call := func(path string, body []byte) int {
		rec := httptest.NewRecorder()
		method := http.MethodGet
		if body != nil {
			method = http.MethodPost
		}
		srv.WebhookHandler().ServeHTTP(rec, httptest.NewRequest(method, path, bytes.NewReader(body)))
		return rec.Code
	}
	gpu := gpuPod(map[string]string{"nvidia.com/gpumem": "8192"}, nil)
	resp := admit(t, srv, "req-1", false, gpu)
	if resp.Allowed || resp.Status.Code != http.StatusServiceUnavailable || !strings.Contains(resp.Status.Message, "not loaded") {
		t.Fatalf("expected a refusal before the reservations are loaded, got %+v", resp)
	}
	if got := call("/healthz", nil); got != http.StatusServiceUnavailable {
		t.Fatalf("expected /healthz to report 503 before the reservations are loaded, got %d", got)
	}
	if got := reservedMB(srv.Scheduler()); got != 0 {
		t.Fatalf("%d MiB reserved by a request that was turned away", got)
	}
	// Every other pod in the cluster passes: the webhook has nothing to place for it.
	plain := map[string]any{"metadata": map[string]any{"name": "web"}, "spec": map[string]any{"containers": []any{map[string]any{"name": "web"}}}}
	if resp := admit(t, srv, "req-plain", false, plain); !resp.Allowed {
		t.Fatalf("a pod without a GPU request was refused while loading: %+v", resp.Status)
	}
	srv.SetReservationsLoaded(true)
	if resp := admit(t, srv, "req-2", false, gpu); !resp.Allowed || call("/healthz", nil) != http.StatusOK {
		t.Fatalf("the webhook stayed closed after the reservations were loaded: %+v", resp.Status)
	}
	if got := reservedMB(srv.Scheduler()); got != 8192 {
		t.Fatalf("expected 8192 MiB reserved, got %d", got)
	}

	// A body far larger than any pod is not read to the end.
	huge := append([]byte(`{"request":{"uid":"big","object":"`), bytes.Repeat([]byte("x"), maxAdmissionBody+1)...)
	if got := call("/mutate-pods", append(huge, []byte(`"}}`)...)); got != http.StatusBadRequest {
		t.Fatalf("expected 400 for an oversized body, got %d", got)
	}
}

// The pod has no UID at admission. One written into the manifest used to key the reservation, so
// a second pod with the same value was handed the first one's GPU and limit and reserved nothing.
func TestAUIDInTheManifestDoesNotShareAReservation(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	for i, reqUID := range []string{"req-1", "req-2"} {
		pod := gpuPod(map[string]string{"nvidia.com/gpumem": "40000"}, nil)
		pod["metadata"].(map[string]any)["uid"] = "copied-from-kubectl-get"
		resp := admit(t, srv, reqUID, false, pod)
		if !resp.Allowed {
			t.Fatalf("pod %d refused: %+v", i, resp.Status)
		}
		if got, want := reservedMB(srv.Scheduler()), uint64(40000*(i+1)); got != want {
			t.Fatalf("after pod %d: %d MiB reserved, want %d", i, got, want)
		}
	}
	pod := gpuPod(map[string]string{"nvidia.com/gpumem": "40000"}, nil)
	pod["metadata"].(map[string]any)["uid"] = "copied-from-kubectl-get"
	if resp := admit(t, srv, "req-3", false, pod); resp.Allowed {
		t.Fatal("a third 40000 MiB pod was placed on an 80 GiB GPU")
	}
}

func TestInitContainerAskingForAGPUShareIsRefused(t *testing.T) {
	srv := oneGPUServer(t)
	pod := gpuPod(map[string]string{"nvidia.com/gpumem": "8192"}, nil)
	withSpec(pod, "initContainers", []any{map[string]any{"name": "warm-up",
		"resources": map[string]any{"limits": map[string]string{"nvidia.com/gpumem": "4096"}}}})
	resp := admit(t, srv, "req-1", false, pod)
	if resp.Allowed || !strings.Contains(resp.Status.Message, `init container "warm-up"`) {
		t.Fatalf("expected a refusal naming the init container, got %+v", resp)
	}
	if got := reservedMB(srv.Scheduler()); got != 0 {
		t.Fatalf("a refused pod holds %d MiB", got)
	}
}
