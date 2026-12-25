package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func twoGPUScheduler(t *testing.T) *Scheduler {
	t.Helper()
	s, err := NewScheduler([]PhysicalGPU{
		{Index: 0, UUID: "GPU-aaaa", TotalMemoryMB: 24576},
		{Index: 1, UUID: "GPU-bbbb", TotalMemoryMB: 24576},
	}, 1024, DefaultHostShimPath)
	if err != nil {
		t.Fatalf("NewScheduler: %v", err)
	}
	return s
}

func reservedMB(s *Scheduler) (total uint64) {
	gpus, _ := s.Summary()
	for _, g := range gpus {
		total += g.ReservedMB
	}
	return total
}

// The bug this closes: create and delete one 20000 MiB pod over and over. Each admission reserved
// 20000 MiB that nothing ever gave back, so the third pod was refused with no pod alive.
func TestReservationsFollowThePods(t *testing.T) {
	sched := twoGPUScheduler(t)
	var pods []ReservedPod
	var listErr error
	rec := &PodReconciler{Scheduler: sched, Grace: 30 * time.Second,
		List: func(context.Context) ([]ReservedPod, error) { return pods, listErr }}
	now := time.Unix(1_000_000, 0)
	tick := func(d time.Duration) { now = now.Add(d); rec.Once(context.Background(), now) }
	admit := func(id string) (Reservation, error) {
		dec, err := sched.SchedulePod(PodGPURequest{PodUID: id, PodName: id, Count: 1, MemoryMBPerGPU: 20000})
		return dec.Reservation("node-a"), err
	}

	for i := 0; i < 6; i++ {
		res, err := admit(fmt.Sprint("pod-", i))
		if err != nil {
			t.Fatalf("pod %d refused although no other pod is alive: %v", i, err)
		}
		pods = []ReservedPod{{Reservation: res}}
		tick(10 * time.Second)
		tick(40 * time.Second)
		if got := reservedMB(sched); got != 20000 {
			t.Fatalf("a running pod must keep its reservation, %d MiB reserved", got)
		}
		pods = nil // deleted
		tick(10 * time.Second)
		if got := reservedMB(sched); got != 20000 {
			t.Fatalf("released before the grace period: %d MiB reserved", got)
		}
		tick(30 * time.Second)
		if got := reservedMB(sched); got != 0 {
			t.Fatalf("pod %d is gone but %d MiB are still reserved", i, got)
		}
	}

	// Admitted, not stored yet: it has no pod for a moment and must survive that.
	res, _ := admit("fresh")
	tick(10 * time.Second)
	tick(10 * time.Second)
	if reservedMB(sched) != 20000 {
		t.Fatal("a reservation whose pod is not stored yet was released within the grace period")
	}
	pods = []ReservedPod{{Reservation: res}}
	tick(60 * time.Second)
	if reservedMB(sched) != 20000 {
		t.Fatal("the grace period ran on after the pod appeared")
	}

	// A failed listing must not release anything, however long it lasts.
	listErr, pods = errors.New("apiserver down"), nil
	for i := 0; i < 10; i++ {
		tick(60 * time.Second)
	}
	if rec.Once(context.Background(), now) {
		t.Fatal("Once reported a failed listing as a good one")
	}
	if reservedMB(sched) != 20000 {
		t.Fatal("a failed pod listing released the memory of a running pod")
	}
	listErr, pods = nil, []ReservedPod{{Reservation: res}}
	tick(10 * time.Second)

	// A finished pod no longer uses the GPU, even while its object is kept.
	pods = []ReservedPod{{Reservation: res, Finished: true}}
	tick(10 * time.Second)
	tick(30 * time.Second)
	if reservedMB(sched) != 0 {
		t.Fatal("a Succeeded pod kept its reservation")
	}
}

// A plugin restart used to forget every reservation and hand the same memory out again.
func TestReservationsSurviveARestart(t *testing.T) {
	before := twoGPUScheduler(t)
	var pods []ReservedPod
	for i := 0; i < 2; i++ {
		dec, err := before.SchedulePod(PodGPURequest{PodUID: fmt.Sprint("pod-", i), Count: 1, MemoryMBPerGPU: 20000, ComputePctPerGPU: 60})
		if err != nil {
			t.Fatalf("SchedulePod: %v", err)
		}
		// Through JSON, the way it comes back from the pod's annotation.
		raw, _ := json.Marshal(dec.Reservation("node-a"))
		var res Reservation
		if err := json.Unmarshal(raw, &res); err != nil {
			t.Fatal(err)
		}
		pods = append(pods, ReservedPod{Reservation: res})
	}

	after := twoGPUScheduler(t)
	rec := &PodReconciler{Scheduler: after, Grace: 30 * time.Second,
		List: func(context.Context) ([]ReservedPod, error) { return pods, nil }}
	if !rec.Once(context.Background(), time.Now()) {
		t.Fatal("Once reported a failed listing")
	}
	wantGPUs, _ := before.Summary()
	gotGPUs, gotPods := after.Summary()
	if len(gotPods) != 2 {
		t.Fatalf("expected 2 restored reservations, got %d", len(gotPods))
	}
	for i := range wantGPUs {
		if gotGPUs[i].ReservedMB != wantGPUs[i].ReservedMB || gotGPUs[i].ReservedCores != wantGPUs[i].ReservedCores ||
			gotGPUs[i].ActivePodCount != wantGPUs[i].ActivePodCount {
			t.Fatalf("GPU %d after restart: %+v, before: %+v", i, gotGPUs[i], wantGPUs[i])
		}
	}
	if _, err := after.SchedulePod(PodGPURequest{PodUID: "new", Count: 1, MemoryMBPerGPU: 20000}); err == nil {
		t.Fatal("memory held by running pods was handed out again after the restart")
	}
	rec.Once(context.Background(), time.Now()) // restoring twice must not double the reservation
	if got := reservedMB(after); got != 40000 {
		t.Fatalf("expected 40000 MiB reserved, got %d", got)
	}

	// More restored than the GPU has (pods admitted while the list was unavailable): no free
	// memory, not a wrapped-around unsigned number.
	if !after.Restore(Reservation{ID: "extra", GPUs: []string{"GPU-aaaa"}, MB: []uint64{20000}}) {
		t.Fatal("Restore refused a pod that exists")
	}
	gpus, _ := after.Summary()
	if gpus[0].FreeMB != 0 {
		t.Fatalf("an overbooked GPU reports %d MiB free", gpus[0].FreeMB)
	}
	if _, err := after.SchedulePod(PodGPURequest{PodUID: "tiny", Count: 1, MemoryMBPerGPU: 128, UseGPUUUIDs: map[string]bool{"GPU-aaaa": true}}); err == nil {
		t.Fatal("an overbooked GPU accepted another pod")
	}
	// A reservation for a GPU this node does not have is not ours to hold.
	if after.Restore(Reservation{ID: "elsewhere", GPUs: []string{"GPU-zzzz"}, MB: []uint64{1024}}) {
		t.Fatal("restored a reservation for an unknown GPU")
	}
}

// The webhook answers for the node it runs on, and the pod has no node yet.
func TestWebhookPinsThePodToItsNode(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	pod := gpuPod(map[string]string{"nvidia.com/gpumem": "8192"}, nil)
	pod["metadata"].(map[string]any)["labels"] = map[string]string{"app": "llm"}
	pod["spec"].(map[string]any)["affinity"] = map[string]any{
		"podAntiAffinity": map[string]any{"keep": "me"},
		"nodeAffinity": map[string]any{"requiredDuringSchedulingIgnoredDuringExecution": map[string]any{"nodeSelectorTerms": []any{
			map[string]any{"matchExpressions": []any{map[string]any{"key": "zone", "operator": "In", "values": []any{"a"}}}},
			map[string]any{"matchFields": []any{map[string]any{"key": "metadata.name", "operator": "NotIn", "values": []any{"bad"}}}},
		}}},
	}
	resp := admit(t, srv, "req-pin", false, pod)
	if !resp.Allowed {
		t.Fatalf("refused: %+v", resp.Status)
	}
	raw, _ := json.Marshal(pod)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	applyPatch(t, doc, resp.Patch)

	meta := doc["metadata"].(map[string]any)
	if labels := fmt.Sprint(meta["labels"]); labels != "map[app:llm open-vgpu.ai/reserved-on:gpu-node-7]" {
		t.Fatalf("unexpected labels: %s", labels)
	}
	var res Reservation
	if err := json.Unmarshal([]byte(meta["annotations"].(map[string]any)[ReservationAnnotation].(string)), &res); err != nil {
		t.Fatalf("reservation annotation: %v", err)
	}
	if res.ID != "req-pin" || res.Node != "gpu-node-7" || fmt.Sprint(res.GPUs, res.MB) != "[GPU-aaaa] [8192]" {
		t.Fatalf("unexpected reservation: %+v", res)
	}
	aff := doc["spec"].(map[string]any)["affinity"].(map[string]any)
	if fmt.Sprint(aff["podAntiAffinity"]) != "map[keep:me]" {
		t.Fatalf("the pod's other affinity was lost: %v", aff)
	}
	terms := aff["nodeAffinity"].(map[string]any)["requiredDuringSchedulingIgnoredDuringExecution"].(map[string]any)["nodeSelectorTerms"].([]any)
	if len(terms) != 2 {
		t.Fatalf("expected the pod's 2 terms, got %v", terms)
	}
	for i, term := range terms { // terms are alternatives: each one has to carry the node
		if !strings.Contains(fmt.Sprint(term.(map[string]any)["matchFields"]), "map[key:metadata.name operator:In values:[gpu-node-7]]") {
			t.Fatalf("term %d does not pin the pod: %v", i, term)
		}
	}
	if !strings.Contains(fmt.Sprint(terms[0]), "zone") || !strings.Contains(fmt.Sprint(terms[1]), "NotIn") {
		t.Fatalf("the pod's own requirements were lost: %v", terms)
	}

	// No affinity and no labels at all.
	pod = gpuPod(map[string]string{"nvidia.com/gpumem": "8192"}, nil)
	resp = admit(t, srv, "req-pin2", false, pod)
	raw, _ = json.Marshal(pod)
	doc = map[string]any{}
	_ = json.Unmarshal(raw, &doc)
	applyPatch(t, doc, resp.Patch)
	if got := fmt.Sprint(doc["spec"].(map[string]any)["affinity"]); !strings.Contains(got, "values:[gpu-node-7]") {
		t.Fatalf("pod without affinity not pinned: %s", got)
	}
	if got := fmt.Sprint(doc["metadata"].(map[string]any)["labels"]); got != "map[open-vgpu.ai/reserved-on:gpu-node-7]" {
		t.Fatalf("unexpected labels: %s", got)
	}

	if long := nodeLabelValue(strings.Repeat("n", 200)); len(long) > 63 || long == nodeLabelValue(strings.Repeat("n", 201)) {
		t.Fatalf("bad label value for a long node name: %q", long)
	}
}

// The reservation is read from the container env, which cannot be edited on a pod that exists,
// and running pods are found by their node. Label and annotation are anyone's to change.
func TestPodListerTalksToTheAPI(t *testing.T) {
	signed := func(r Reservation) string {
		raw, _ := json.Marshal(r.Signed(testKey))
		return string(raw)
	}
	res := func(id, node string) string {
		return signed(Reservation{ID: id, Node: node, NS: "team", GPUs: []string{"GPU-aaaa"}, MB: []uint64{4096}})
	}
	unsigned, _ := json.Marshal(Reservation{ID: "r9", Node: "node-a", NS: "team", GPUs: []string{"GPU-aaaa"}, MB: []uint64{4096}})
	otherKey, _ := json.Marshal(Reservation{ID: "r10", Node: "node-a", NS: "team", GPUs: []string{"GPU-aaaa"}, MB: []uint64{4096}}.Signed([]byte("another cluster's key")))
	item := func(name, nodeName, phase, reservation string) map[string]any {
		return map[string]any{
			"metadata": map[string]any{"namespace": "team", "name": name,
				"annotations": map[string]string{ReservationAnnotation: res("from-the-annotation", "node-a")}},
			"spec": map[string]any{"nodeName": nodeName, "containers": []any{
				map[string]any{"name": "sidecar"},
				map[string]any{"name": "app", "env": []any{
					map[string]any{"name": "FROM_A_SECRET", "valueFrom": map[string]any{"secretKeyRef": map[string]any{"name": "s", "key": "k"}}},
					map[string]any{"name": ReservationEnv, "value": reservation},
				}},
			}},
			"status": map[string]any{"phase": phase},
		}
	}
	status := http.StatusOK
	var gotAuth string
	var gotQueries []string
	api := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotQueries = append(gotQueries, r.URL.Path+"?"+r.URL.RawQuery)
		if status != http.StatusOK {
			http.Error(w, `{"message":"pods is forbidden"}`, status)
			return
		}
		var items []any
		if r.URL.Query().Get("fieldSelector") == "spec.nodeName=node-a" {
			items = []any{
				item("running", "node-a", "Running", res("r1", "node-a")),
				item("label-taken-off", "node-a", "Running", res("r6", "node-a")),
				// A copy of a reservation on a second pod: both use the memory, both count.
				item("aa-copy", "node-a", "Running", res("r8", "node-a")),
				item("zz-real", "node-a", "Running", res("r8", "node-a")),
				// Written by hand: not signed, signed with another key, signed for another namespace,
				// or the limits it was made for are not on the container.
				item("unsigned", "node-a", "Running", string(unsigned)),
				item("other-key", "node-a", "Running", string(otherKey)),
				item("other-namespace", "node-a", "Running", signed(Reservation{ID: "r11", Node: "node-a", NS: "prod", GPUs: []string{"GPU-aaaa"}, MB: []uint64{4096}})),
				item("no-limits", "node-a", "Running", signed(Reservation{ID: "r12", Node: "node-a", NS: "team", Kept: true, GPUs: []string{"GPU-aaaa"}, MB: []uint64{4096}})),
				item("done", "node-a", "Succeeded", res("r3", "node-a")),
				item("crashed", "node-a", "Failed", res("r4", "node-a")),
				item("garbage", "node-a", "Running", "not json"),
			}
		} else {
			items = []any{
				item("running", "node-a", "Running", res("r1", "node-a")), // in both listings
				item("pending", "", "Pending", res("r2", "node-a")),
				item("for-another-node", "", "Pending", res("r5", "node-b")), // label set by hand
				item("runs-elsewhere", "node-b", "Running", res("r7", "node-a")),
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
	}))
	defer api.Close()
	tokenFile := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(tokenFile, []byte("first-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	list := NewPodLister(&APIClient{BaseURL: api.URL, TokenFile: tokenFile, HTTP: api.Client()}, "node-a", testKey)

	pods, err := list(context.Background())
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	var got []string
	for _, p := range pods {
		got = append(got, fmt.Sprintf("%s/%s/%v", p.Reservation.Pod, p.Reservation.ID, p.Finished))
	}
	if strings.Join(got, " ") != "running/r1/false label-taken-off/r6/false aa-copy/r8/false zz-real/r8 copy on team/zz-real/false done/r3/true crashed/r4/true pending/r2/false" {
		t.Fatalf("unexpected pods: %v", got)
	}
	wantQueries := "/api/v1/pods?limit=500&fieldSelector=spec.nodeName%3Dnode-a /api/v1/pods?limit=500&labelSelector=open-vgpu.ai%2Freserved-on%3Dnode-a"
	if gotAuth != "Bearer first-token" || strings.Join(gotQueries, " ") != wantQueries {
		t.Fatalf("unexpected requests: %q %q", gotAuth, gotQueries)
	}
	// The kubelet rotates the token file.
	_ = os.WriteFile(tokenFile, []byte("second-token"), 0o600)
	if _, _ = list(context.Background()); gotAuth != "Bearer second-token" {
		t.Fatalf("stale token sent: %q", gotAuth)
	}
	status = http.StatusForbidden
	if _, err := list(context.Background()); err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatalf("expected the 403 as an error, got %v", err)
	}
	t.Setenv("KUBERNETES_SERVICE_HOST", "")
	if _, err := InClusterAPI(); err == nil {
		t.Fatal("expected an error outside a cluster")
	}
}

// A reservation is read back from a pod, and a pod can be written by hand. One the webhook cannot
// have made must not move the ledger: these used to fill a GPU, wrap its counter around to zero or,
// when the pod was deleted, take the reservations of every real pod with it.
func TestRestoreRefusesWhatTheWebhookNeverWrote(t *testing.T) {
	sched := twoGPUScheduler(t)
	if _, err := sched.SchedulePod(PodGPURequest{PodUID: "real", Count: 1, MemoryMBPerGPU: 20000, ComputePctPerGPU: 50}); err != nil {
		t.Fatal(err)
	}
	const max = ^uint64(0)
	forged := map[string]Reservation{
		"more than the GPU has":  {ID: "f1", GPUs: []string{"GPU-aaaa"}, MB: []uint64{24577}},
		"wraps the counter":      {ID: "f2", GPUs: []string{"GPU-aaaa"}, MB: []uint64{max - 19999}},
		"no memory":              {ID: "f3", GPUs: []string{"GPU-aaaa"}, MB: []uint64{0}},
		"negative compute":       {ID: "f4", GPUs: []string{"GPU-aaaa"}, MB: []uint64{1024}, Cores: -100},
		"compute above 100":      {ID: "f5", GPUs: []string{"GPU-aaaa"}, MB: []uint64{1024}, Cores: 101},
		"one GPU twice":          {ID: "f6", GPUs: []string{"GPU-aaaa", "GPU-aaaa"}, MB: []uint64{1024, 1024}},
		"one GPU twice by index": {ID: "f7", GPUs: []string{"GPU-aaaa", ""}, MB: []uint64{1024, 1024}, Indices: []int{0, 0}},
		"second GPU too large":   {ID: "f8", GPUs: []string{"GPU-bbbb", "GPU-aaaa"}, MB: []uint64{1024, max}},
		"lengths differ":         {ID: "f9", GPUs: []string{"GPU-aaaa"}, MB: []uint64{1024, 1024}},
		"an ID in use":           {ID: "real", GPUs: []string{"GPU-bbbb"}, MB: []uint64{1024}},
	}
	for name, r := range forged {
		if sched.Restore(r) {
			t.Fatalf("%s: restored %+v", name, r)
		}
	}
	gpus, pods := sched.Summary()
	if len(pods) != 1 || gpus[0].ReservedMB+gpus[1].ReservedMB != 20000 || gpus[0].ReservedCores+gpus[1].ReservedCores != 50 ||
		gpus[0].ActivePodCount+gpus[1].ActivePodCount != 1 {
		t.Fatalf("a refused reservation changed the ledger: %+v", gpus)
	}
	// The largest one the webhook can make is still restored, and releasing it gives back its own.
	// That is the whole GPU: the pod may have been placed before the headroom was raised, and it
	// still holds what it was given.
	if !sched.Restore(Reservation{ID: "whole", GPUs: []string{"GPU-bbbb"}, MB: []uint64{24576}, Cores: 100}) {
		t.Fatal("refused a reservation of a whole GPU")
	}
	if gpus, _ := sched.Summary(); gpus[1].FreeMB != 0 {
		t.Fatalf("a GPU reserved beyond its headroom reports %d MiB free", gpus[1].FreeMB)
	}
	sched.ReleasePod("whole")
	if got := reservedMB(sched); got != 20000 {
		t.Fatalf("expected the real pod's 20000 MiB, got %d", got)
	}
}

// What the webhook writes on a pod is what the plugin reads back after a restart.
func TestAPlacedPodIsRestoredFromItsEnv(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	pod := gpuPod(map[string]string{"nvidia.com/gpumem": "8192", "nvidia.com/gpucores": "40"},
		[]map[string]any{{"name": ReservationEnv, "value": `{"id":"mine","node":"gpu-node-7","gpus":["GPU-aaaa"],"mb":[128]}`}})
	pod["metadata"].(map[string]any)["namespace"] = "team"
	// A second container and an init container carry one written by hand, ahead of the real one.
	forged := map[string]any{"name": ReservationEnv, "value": `{"id":"forged","node":"gpu-node-7","gpus":["GPU-aaaa"],"mb":[128]}`}
	containers := pod["spec"].(map[string]any)["containers"].([]any)
	pod["spec"].(map[string]any)["containers"] = append([]any{map[string]any{"name": "sidecar",
		"env": []any{map[string]any{"name": "KEEP", "value": "1"}, forged}}}, containers...)
	pod["spec"].(map[string]any)["initContainers"] = []any{map[string]any{"name": "init", "env": []any{forged}}}
	resp := admit(t, srv, "req-1", false, pod)
	if !resp.Allowed {
		t.Fatalf("refused: %+v", resp.Status)
	}
	raw, _ := json.Marshal(pod)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	applyPatch(t, doc, resp.Patch)
	if out, _ := json.Marshal(doc); strings.Count(string(out), ReservationEnv) != 1 || strings.Contains(string(out), "forged") || !strings.Contains(string(out), "KEEP") {
		t.Fatalf("expected the webhook's reservation alone in the env: %s", out)
	}
	doc["metadata"].(map[string]any)["name"] = "app-x7k2p"
	doc["metadata"].(map[string]any)["namespace"] = "team"
	// Someone edits what can be edited on a pod that exists.
	delete(doc["metadata"].(map[string]any)["labels"].(map[string]any), ReservedOnLabel)
	doc["metadata"].(map[string]any)["annotations"].(map[string]any)[ReservationAnnotation] = `{"id":"req-1","node":"gpu-node-7","gpus":["GPU-aaaa"],"mb":[128]}`
	if !strings.Contains(string(resp.Patch), `sig`) {
		t.Fatal("the reservation is not signed")
	}
	doc["spec"].(map[string]any)["nodeName"] = "gpu-node-7"
	doc["status"] = map[string]any{"phase": "Running"}

	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		items := []any{}
		if r.URL.Query().Get("fieldSelector") != "" {
			items = append(items, doc)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
	}))
	defer api.Close()
	tokenFile := filepath.Join(t.TempDir(), "token")
	_ = os.WriteFile(tokenFile, []byte("t"), 0o600)

	restarted := oneGPUServer(t)
	rec := &PodReconciler{Scheduler: restarted.Scheduler(), Grace: 30 * time.Second,
		List: NewPodLister(&APIClient{BaseURL: api.URL, TokenFile: tokenFile, HTTP: api.Client()}, "gpu-node-7", testKey)}
	if !rec.Once(context.Background(), time.Now()) {
		t.Fatal("the listing failed")
	}
	gpus, pods := restarted.Scheduler().Summary()
	if len(pods) != 1 || pods[0].PodUID != "req-1" || pods[0].PodName != "app-x7k2p" || gpus[0].ReservedMB != 8192 || gpus[0].ReservedCores != 40 {
		t.Fatalf("expected the webhook's 8192 MiB and 40%% back, got %+v %+v", gpus, pods)
	}
}
