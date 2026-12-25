package plugin

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// patched returns the pod as the API server holds it after the webhook's patch.
func patched(t *testing.T, pod map[string]any, resp *AdmissionRespV1) map[string]any {
	t.Helper()
	raw, _ := json.Marshal(pod)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	if resp.Patch != nil {
		applyPatch(t, doc, resp.Patch)
	}
	return doc
}

func podEnv(doc map[string]any, container int) map[string]string {
	out := map[string]string{}
	c := doc["spec"].(map[string]any)["containers"].([]any)[container].(map[string]any)
	env, _ := c["env"].([]any)
	for _, e := range env {
		out[e.(map[string]any)["name"].(string)], _ = e.(map[string]any)["value"].(string)
	}
	return out
}

func teamPod(limits map[string]string) map[string]any {
	pod := gpuPod(limits, nil)
	pod["metadata"].(map[string]any)["namespace"] = "team"
	return pod
}

// A webhook called after this one may add what a pod lacks to run on a node, a toleration for the
// GPU taint being the usual case. Refusing in /mutate-pods never let it. With the validating
// webhook registered, /mutate-pods marks the pod and reserves nothing, the API server calls it
// again when the pod has changed, and /validate-pods refuses what is still unplaced at the end.
func TestTheVerdictComesAfterTheOtherWebhooks(t *testing.T) {
	tainted := &NodeInfo{Labels: map[string]string{"pool": "a100"}, Taints: []NodeTaint{{Key: "nvidia.com/gpu", Effect: "NoSchedule"}}}
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	srv.SetValidating(true)
	srv.nodeInfo = tainted

	pod := teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
	first := admit(t, srv, "req-1", false, pod)
	if !first.Allowed {
		t.Fatalf("/mutate-pods refused a pod a later webhook may still fix: %+v", first.Status)
	}
	doc := patched(t, pod, first)
	why, _ := doc["metadata"].(map[string]any)["annotations"].(map[string]any)[UnplacedAnnotation].(string)
	if !strings.Contains(why, "does not tolerate the taint nvidia.com/gpu") || reservedMB(srv.Scheduler()) != 0 || podEnv(doc, 0)[ReservationEnv] != "" {
		t.Fatalf("expected a marked pod and nothing reserved, got %q, %d MiB", why, reservedMB(srv.Scheduler()))
	}
	// Nothing changes it: refused, with the reason.
	if v := admitAt(t, srv, "/validate-pods", "val-1", false, doc); v.Allowed || v.Status.Code != http.StatusConflict || v.Status.Message != why {
		t.Fatalf("expected /validate-pods to refuse the marked pod with the reason, got %+v", v)
	}
	// A later webhook adds the toleration, and the API server calls /mutate-pods again.
	withSpec(doc, "tolerations", []any{map[string]any{"key": "nvidia.com/gpu", "operator": "Exists"}})
	second := admit(t, srv, "req-2", false, doc)
	placed := patched(t, doc, second)
	if _, still := placed["metadata"].(map[string]any)["annotations"].(map[string]any)[UnplacedAnnotation]; !second.Allowed || still || reservedMB(srv.Scheduler()) != 8192 {
		t.Fatalf("expected the pod to be placed on the second call: %+v, %d MiB", second.Status, reservedMB(srv.Scheduler()))
	}
	if v := admitAt(t, srv, "/validate-pods", "val-2", false, placed); !v.Allowed {
		t.Fatalf("/validate-pods refused the placed pod: %+v", v.Status)
	}
	// Called once more for the placed pod, here or on another node: nothing is placed twice and
	// the reservation is left alone.
	other := oneGPUServer(t)
	other.SetNodeName("gpu-node-2")
	other.SetValidating(true)
	for _, s := range []*Server{srv, other} {
		if again := admit(t, s, "req-3", false, placed); !again.Allowed || again.Patch != nil {
			t.Fatalf("a placed pod was patched again: %s", again.Patch)
		}
	}
	if got := reservedMB(srv.Scheduler()) + reservedMB(other.Scheduler()); got != 8192 {
		t.Fatalf("expected 8192 MiB reserved once, got %d", got)
	}

	// A later webhook gives the placed pod a nodeSelector its node does not meet. Another node's
	// plugin validates it and reads the node it was placed on.
	withSpec(placed, "nodeSelector", map[string]any{"pool": "h100"})
	lookups := 0
	other.nodeLookup = func(_ context.Context, node string) (NodeInfo, error) {
		lookups++
		if node != "gpu-node-7" {
			return NodeInfo{}, fmt.Errorf("unexpected node %q", node)
		}
		return *tainted, nil
	}
	for i := 0; i < 2; i++ {
		v := admitAt(t, other, "/validate-pods", "val-3", false, placed)
		if v.Allowed || !strings.Contains(v.Status.Message, "nodeSelector asks for pool=h100") || !strings.Contains(v.Status.Message, `"gpu-node-7"`) {
			t.Fatalf("expected a refusal for the nodeSelector, got %+v", v)
		}
	}
	if lookups != 1 {
		t.Fatalf("expected the other node to be read once and kept, got %d reads", lookups)
	}

	// Without the registration nobody would refuse a marked pod, so /mutate-pods still does.
	alone := oneGPUServer(t)
	alone.SetNodeName("gpu-node-7")
	alone.nodeInfo = tainted
	if resp := admit(t, alone, "req-4", false, teamPod(map[string]string{"nvidia.com/gpumem": "8192"})); resp.Allowed {
		t.Fatal("a pod that cannot run on the node was let through with no validating webhook to refuse it")
	}
}

// A reservation is what the plugin counts, and it is written on the pod. One a plugin did not
// sign never gets stored, and a pod that asks for a share cannot slip past unplaced.
func TestValidationRefusesWhatTheWebhookDidNotWrite(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	pod := teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
	placed := patched(t, pod, admit(t, srv, "req-1", false, pod))
	real := podEnv(placed, 0)[ReservationEnv]

	carrying := func(namespace string, values ...string) map[string]any {
		var env []any
		for _, v := range values {
			env = append(env, map[string]any{"name": ReservationEnv, "value": v})
		}
		return map[string]any{"metadata": map[string]any{"name": "decoy", "namespace": namespace},
			"spec": map[string]any{"containers": []any{map[string]any{"name": "c", "env": env}}}}
	}
	forged, _ := json.Marshal(Reservation{ID: "x", Node: "gpu-node-7", NS: "team", GPUs: []string{"GPU-aaaa"}, MB: []uint64{80896}})
	asInit := carrying("team")
	withSpec(asInit, "initContainers", []any{map[string]any{"name": "i", "env": []any{map[string]any{"name": ReservationEnv, "value": string(forged)}}}})
	realInInit := carrying("team")
	withSpec(realInInit, "initContainers", []any{map[string]any{"name": "i", "env": []any{map[string]any{"name": ReservationEnv, "value": real}}}})
	unplaced := teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
	byAnnotation := carrying("team")
	byAnnotation["metadata"].(map[string]any)["annotations"] = map[string]any{"open-vgpu.ai/gpumem": "4096"}

	for name, tc := range map[string]struct {
		pod    map[string]any
		refuse string
	}{
		"placed by the webhook":          {placed, ""},
		"asks for nothing":               {carrying("team"), ""},
		"written by hand":                {carrying("team", string(forged)), "cannot be set in a pod's own env"},
		"written by hand, init":          {asInit, "cannot be set in a pod's own env"},
		"the real one, moved to init":    {realInInit, "cannot be set in a pod's own env"},
		"not JSON":                       {carrying("team", "{"), "cannot be set in a pod's own env"},
		"copied into another namespace":  {carrying("prod", real), "cannot be set in a pod's own env"},
		"two of them":                    {carrying("team", real, real), "cannot be set in a pod's own env"},
		"asks by limit, not placed":      {unplaced, "has not placed it"},
		"asks by annotation, not placed": {byAnnotation, "has not placed it"},
	} {
		v := admitAt(t, srv, "/validate-pods", "val", false, tc.pod)
		if (tc.refuse == "") != v.Allowed || (v.Status != nil && !strings.Contains(v.Status.Message, tc.refuse)) {
			t.Fatalf("%s: allowed=%v %+v, want refusal %q", name, v.Allowed, v.Status, tc.refuse)
		}
	}

	// A copy that is older than one admission takes is somebody's, not this request's: the pod is
	// placed afresh, with a reservation of its own.
	var res Reservation
	_ = json.Unmarshal([]byte(real), &res)
	res.At = time.Now().Add(-2 * reinvocationWindow).Unix()
	old, _ := json.Marshal(res.Signed(testKey))
	if v := admitAt(t, srv, "/validate-pods", "val", false, carrying("team", string(old))); v.Allowed {
		t.Fatal("/validate-pods let an old copy of a reservation through")
	}
	replay := teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
	replay["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["env"] = []any{map[string]any{"name": ReservationEnv, "value": string(old)}}
	got := podEnv(patched(t, replay, admit(t, srv, "req-2", false, replay)), 0)[ReservationEnv]
	if !strings.Contains(got, `"id":"req-2"`) || reservedMB(srv.Scheduler()) != 16384 {
		t.Fatalf("expected a reservation of its own for the pod carrying an old copy, got %s (%d MiB reserved)", got, reservedMB(srv.Scheduler()))
	}

	if _, err := LoadReservationKey(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("expected an error for a missing key file")
	}
	short := filepath.Join(t.TempDir(), "key")
	_ = os.WriteFile(short, []byte("too short\n"), 0o600)
	if _, err := LoadReservationKey(short); err == nil {
		t.Fatal("expected an error for a 9-byte key")
	}
	good := filepath.Join(t.TempDir(), "key")
	_ = os.WriteFile(good, []byte("0123456789abcdef0123\n"), 0o600) // as a Secret is mounted, newline and all
	if key, err := LoadReservationKey(good); err != nil || string(key) != "0123456789abcdef0123" {
		t.Fatalf("key=%q err=%v", key, err)
	}
}

// Taking the request out of the limits let the pod be scheduled, and also took it out of every
// ResourceQuota. When the node offers the names the request stays, and one made by annotation is
// written into the limits, where a quota counts it.
func TestRequestStaysInTheLimitsWhenTheNodeOffersIt(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	offered := map[string]string{}
	var asked [][]string
	round := func() {
		ctx, cancel := context.WithCancel(context.Background())
		srv.WatchNode(ctx, func(context.Context, string) (NodeInfo, error) {
			defer cancel() // one round, then stop
			seen := map[string]string{}
			for k, v := range offered {
				seen[k] = v
			}
			return NodeInfo{Allocatable: seen}, nil
		}, func(_ context.Context, node string, names []string) error {
			asked = append(asked, append([]string{node}, names...))
			for _, n := range names {
				offered[n] = advertisedQuantity
			}
			return nil
		}, time.Hour)
	}
	limitsOf := func(doc map[string]any, kind string) string {
		res := doc["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["resources"].(map[string]any)
		return fmt.Sprint(res[kind])
	}
	ask := map[string]string{"open-vgpu.ai/gpu": "1", "nvidia.com/vgpu": "1", "nvidia.com/gpumem": "8192", "cpu": "2"}
	newPod := func() map[string]any {
		pod := teamPod(ask)
		pod["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["resources"].(map[string]any)["requests"] = ask
		return pod
	}

	// The node does not offer the names yet: they are asked for, and until they show the request
	// is taken out as before.
	round()
	if len(asked) != 1 || len(asked[0]) != 1+len(webhookResources) || asked[0][0] != "gpu-node-7" {
		t.Fatalf("expected one request to offer all the webhook's resources on gpu-node-7, got %v", asked)
	}
	pod := newPod()
	doc := patched(t, pod, admit(t, srv, "req-1", false, pod))
	if limitsOf(doc, "limits") != "map[cpu:2]" || limitsOf(doc, "requests") != "map[cpu:2]" || strings.Contains(podEnv(doc, 0)[ReservationEnv], `"kept"`) {
		t.Fatalf("expected the request to be taken out while the node does not offer it: %s", limitsOf(doc, "limits"))
	}

	round() // the node shows them now, nothing more is asked for
	if len(asked) != 1 {
		t.Fatalf("the names were offered again: %v", asked)
	}
	pod = newPod()
	doc = patched(t, pod, admit(t, srv, "req-2", false, pod))
	want := "map[cpu:2 nvidia.com/gpumem:8192 nvidia.com/vgpu:1]"
	if limitsOf(doc, "limits") != want || limitsOf(doc, "requests") != want || !strings.Contains(podEnv(doc, 0)[ReservationEnv], `"kept":true`) {
		t.Fatalf("expected %s in limits and requests, got %s and %s", want, limitsOf(doc, "limits"), limitsOf(doc, "requests"))
	}

	// A limit with a unit means that many MiB to the webhook and a far larger plain number to a
	// quota: it is rewritten to what was reserved.
	pod = teamPod(map[string]string{"nvidia.com/gpumem": "4Gi", "nvidia.com/gpucores": "30"})
	doc = patched(t, pod, admit(t, srv, "req-gi", false, pod))
	if want := "map[nvidia.com/gpucores:30 nvidia.com/gpumem:4096]"; limitsOf(doc, "limits") != want {
		t.Fatalf("expected %s, got %s", want, limitsOf(doc, "limits"))
	}
	pod = teamPod(map[string]string{"nvidia.com/gpumem": "3k"})
	if resp := admit(t, srv, "req-3k", false, pod); strings.Contains(string(resp.Patch), "resources/limits") {
		t.Fatalf("3k is 3000 to both, it was rewritten: %s", resp.Patch)
	}

	// The kubelet has set one of the names to 0: a pod keeping it would wait for good, so the
	// request is taken out again and the name offered anew.
	offered["nvidia.com/gpumem"] = "0"
	round()
	if len(asked) != 2 || fmt.Sprint(asked[1]) != "[gpu-node-7 nvidia.com/gpumem]" {
		t.Fatalf("expected nvidia.com/gpumem to be offered again, got %v", asked)
	}
	pod = newPod()
	doc = patched(t, pod, admit(t, srv, "req-zero", false, pod))
	if limitsOf(doc, "limits") != "map[cpu:2]" {
		t.Fatalf("the request stayed in the limits although the node offers 0: %s", limitsOf(doc, "limits"))
	}
	round()

	// By annotation, with a unit and no resources of its own.
	pod = map[string]any{
		"metadata": map[string]any{"name": "by-annotation", "namespace": "team",
			"annotations": map[string]any{"open-vgpu.ai/gpumem": "4Gi", "nvidia.com/gpucores": "30"}},
		"spec": map[string]any{"containers": []any{map[string]any{"name": "app", "resources": map[string]any{}}}},
	}
	doc = patched(t, pod, admit(t, srv, "req-3", false, pod))
	want = "map[nvidia.com/gpucores:30 open-vgpu.ai/gpumem:4096]"
	if limitsOf(doc, "limits") != want || limitsOf(doc, "requests") != want {
		t.Fatalf("expected %s in limits and requests, got %s and %s", want, limitsOf(doc, "limits"), limitsOf(doc, "requests"))
	}
	if v := admitAt(t, srv, "/validate-pods", "val", false, doc); !v.Allowed {
		t.Fatalf("/validate-pods refused it: %+v", v.Status)
	}
}

// What the webhook sets in env wins over the pod's own env. It did not win over a ConfigMap named
// in envFrom for the variables it leaves unset, such as a second limit the shim also reads.
func TestEnvFromCannotSetTheShimsVariables(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	pod := teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
	plain := podEnv(patched(t, pod, admit(t, srv, "req-1", false, pod)), 0)
	if _, set := plain["LD_AUDIT"]; set || len(plain) > 12 {
		t.Fatalf("a container without envFrom got the extra variables: %v", plain)
	}
	pod = teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
	pod["spec"].(map[string]any)["containers"].([]any)[0].(map[string]any)["envFrom"] = []any{map[string]any{"configMapRef": map[string]any{"name": "settings"}}}
	env := podEnv(patched(t, pod, admit(t, srv, "req-2", false, pod)), 0)
	for _, name := range []string{"LD_AUDIT", "VGPU_MEM_LIMIT", "VGPU_RESERVE", "CUDA_DEVICE_MEMORY_SHARED_CACHE", "CUDA_DEVICE_MEMORY_LIMIT_1", "CUDA_DEVICE_MEMORY_LIMIT_15"} {
		if v, set := env[name]; !set || v != "" {
			t.Fatalf("%s is left to envFrom: %q set=%v", name, v, set)
		}
	}
	if env["VGPU_MEM_LIMIT_MB"] != "8192" || env["CUDA_DEVICE_MEMORY_LIMIT_0"] != "8192m" || env["LD_PRELOAD"] != DefaultContainerShimPath {
		t.Fatalf("the webhook's own values were lost: %v", env)
	}
}

// Anyone who can reach the webhook's port can send it an admission request, and each one reserves
// memory for a while. With a client CA only the API server gets an answer.
func TestWebhookAsksForAClientCertificate(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	srv.RequireClientCert(true)
	pod, _ := json.Marshal(gpuPod(map[string]string{"nvidia.com/gpumem": "8192"}, nil))
	review, _ := json.Marshal(map[string]any{"request": map[string]any{"uid": "req-1", "object": json.RawMessage(pod)}})
	call := func(path string, state *tls.ConnectionState) int {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(string(review)))
		req.TLS = state
		rec := httptest.NewRecorder()
		srv.WebhookHandler().ServeHTTP(rec, req)
		return rec.Code
	}
	verified := &tls.ConnectionState{VerifiedChains: [][]*x509.Certificate{{{}}}}
	for _, path := range []string{"/mutate-pods", "/validate-pods"} {
		if got := call(path, nil); got != http.StatusForbidden {
			t.Fatalf("%s over plain HTTP: %d", path, got)
		}
		if got := call(path, &tls.ConnectionState{}); got != http.StatusForbidden {
			t.Fatalf("%s without a client certificate: %d", path, got)
		}
	}
	if got := reservedMB(srv.Scheduler()); got != 0 {
		t.Fatalf("%d MiB reserved for a caller without a certificate", got)
	}
	if got := call("/mutate-pods", verified); got != http.StatusOK || reservedMB(srv.Scheduler()) != 8192 {
		t.Fatalf("the API server's own request: %d, %d MiB reserved", got, reservedMB(srv.Scheduler()))
	}
	rec := httptest.NewRecorder()
	srv.WebhookHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("the kubelet's probe needs no certificate, got %d", rec.Code)
	}
}

// A signed reservation is valid on its own for a few minutes, and a pod's env can be read by
// whoever may read the pod. A second pod created with a copy must not get through: nothing is
// reserved for it. Neither must the reservation a dry run shows.
func TestAReservationIsGoodForOnePod(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	used := map[string]bool{}
	var claimErr error
	srv.SetClaimer(func(_ context.Context, id string) (bool, error) {
		if claimErr != nil {
			return false, claimErr
		}
		first := !used[id]
		used[id] = true
		return first, nil
	}, nil)
	validate := func(pod map[string]any, dryRun bool) *AdmissionRespV1 {
		return admitAt(t, srv, "/validate-pods", "val", dryRun, pod)
	}
	pod := teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
	placed := patched(t, pod, admit(t, srv, "req-1", false, pod))

	// The API server cannot be reached: not recorded, so not let through.
	claimErr = fmt.Errorf("apiserver down")
	if v := validate(placed, false); v.Allowed || v.Status.Code != http.StatusServiceUnavailable {
		t.Fatalf("a reservation that could not be recorded was let through: %+v", v)
	}
	claimErr = nil
	if v := validate(placed, false); !v.Allowed {
		t.Fatalf("the pod the reservation was made for was refused: %+v", v.Status)
	}
	// The same reservation again, on the same pod or on one made to look like it.
	twin := patched(t, placed, &AdmissionRespV1{})
	twin["metadata"].(map[string]any)["name"] = "twin"
	if again := admit(t, srv, "req-2", false, twin); !again.Allowed || again.Patch != nil {
		t.Fatalf("expected /mutate-pods to leave a pod with a fresh reservation alone: %s", again.Patch)
	}
	if v := validate(twin, false); v.Allowed || !strings.Contains(v.Status.Message, "belongs to another pod") {
		t.Fatalf("a second pod got through on a copy of a reservation: %+v", v)
	}
	if got := reservedMB(srv.Scheduler()); got != 8192 {
		t.Fatalf("expected 8192 MiB reserved, got %d", got)
	}

	// A server-side dry run answers with the pod it would make, and reserves nothing for it.
	srv.keepLimits = true // the node offers the names, so the shown pod still carries its request
	pod = teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
	shown := patched(t, pod, admit(t, srv, "req-3", true, pod))
	if v := validate(shown, true); !v.Allowed {
		t.Fatalf("the dry run itself was refused: %+v", v.Status)
	}
	if len(used) != 1 {
		t.Fatalf("a dry run recorded a reservation as used: %v", used)
	}
	if v := validate(shown, false); v.Allowed {
		t.Fatal("the pod a dry run showed was let through for real, with nothing reserved")
	}
	// Applied for real through both webhooks, it gets a reservation of its own.
	real := patched(t, shown, admit(t, srv, "req-4", false, shown))
	if got := podEnv(real, 0)[ReservationEnv]; !strings.Contains(got, `"id":"req-4"`) || reservedMB(srv.Scheduler()) != 16384 {
		t.Fatalf("expected a new reservation for the applied dry-run output, got %s (%d MiB)", got, reservedMB(srv.Scheduler()))
	}
	if v := validate(real, false); !v.Allowed {
		t.Fatalf("refused: %+v", v.Status)
	}

	// No key: nothing was signed, so nothing is judged.
	bare := oneGPUServer(t)
	bare.SetReservationKey(nil)
	bare.SetNodeName("gpu-node-7")
	if v := admitAt(t, bare, "/validate-pods", "val", false, teamPod(map[string]string{"nvidia.com/gpumem": "8192"})); !v.Allowed {
		t.Fatalf("a plugin without a key refused a pod: %+v", v.Status)
	}
	if (Reservation{ID: "x"}).Signed(nil).Verify(nil, "") {
		t.Fatal("a reservation signed with no key verifies")
	}
}

func TestReservationIsRecordedWithAnEvent(t *testing.T) {
	var got map[string]any
	var path string
	status := http.StatusCreated
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.Method + " " + r.URL.Path + " " + r.Header.Get("Content-Type")
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`{"kind":"Status","reason":"AlreadyExists"}`))
	}))
	defer api.Close()
	tokenFile := filepath.Join(t.TempDir(), "token")
	_ = os.WriteFile(tokenFile, []byte("t"), 0o600)
	claim, used := NewReservationClaimer(&APIClient{BaseURL: api.URL, TokenFile: tokenFile, HTTP: api.Client(), Namespace: "kube-system"})

	first, err := claim(context.Background(), "req-1")
	name, _ := got["metadata"].(map[string]any)["name"].(string)
	if !first || err != nil || path != "POST /api/v1/namespaces/kube-system/events application/json" || !strings.HasPrefix(name, "open-vgpu-reservation-") {
		t.Fatalf("first=%v err=%v request=%q name=%q", first, err, path, name)
	}
	_, _ = claim(context.Background(), "req-2")
	if other := got["metadata"].(map[string]any)["name"]; other == name {
		t.Fatal("two reservations are recorded under one name")
	}
	status = http.StatusConflict
	if first, err := claim(context.Background(), "req-1"); first || err != nil {
		t.Fatalf("a reservation recorded before: first=%v err=%v", first, err)
	}
	status = http.StatusForbidden
	if first, err := claim(context.Background(), "req-1"); first || err == nil {
		t.Fatalf("expected the 403 as an error, got first=%v err=%v", first, err)
	}

	status = http.StatusOK
	if is, err := used(context.Background(), "req-1"); !is || err != nil || path != "GET /api/v1/namespaces/kube-system/events/"+name+" " {
		t.Fatalf("used=%v err=%v request=%q", is, err, path)
	}
	status = http.StatusNotFound
	if is, err := used(context.Background(), "req-1"); is || err != nil {
		t.Fatalf("no record: used=%v err=%v", is, err)
	}
	status = http.StatusForbidden
	if is, err := used(context.Background(), "req-1"); is || err == nil {
		t.Fatalf("expected the 403 as an error, got used=%v err=%v", is, err)
	}
}

// A pod read back from the cluster and created again under another name carries the first pod's
// reservation, shim volume and mount. It is placed like a new pod, with a reservation of its own
// and one volume, not refused and not let through on the first pod's memory.
func TestACopyOfAPlacedPodIsPlacedAgain(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	srv.keepLimits = true
	used := map[string]bool{}
	srv.SetClaimer(func(_ context.Context, id string) (bool, error) {
		first := !used[id]
		used[id] = true
		return first, nil
	}, func(_ context.Context, id string) (bool, error) { return used[id], nil })

	pod := teamPod(map[string]string{"nvidia.com/gpumem": "4096"})
	placed := patched(t, pod, admit(t, srv, "req-1", false, pod))
	// Asked again before the pod is created, the API server's reinvocation: left as it is.
	if again := admit(t, srv, "req-1b", false, placed); !again.Allowed || len(again.Patch) != 0 {
		t.Fatalf("a pod that is placed already was changed on the second call: %+v", again)
	}
	if v := admitAt(t, srv, "/validate-pods", "val", false, placed); !v.Allowed {
		t.Fatalf("the placed pod was refused: %+v", v.Status)
	}

	copied := patched(t, placed, admit(t, srv, "req-2", false, placed))
	if got := podEnv(copied, 0)[ReservationEnv]; !strings.Contains(got, `"id":"req-2"`) {
		t.Fatalf("the copy kept reservation %s", got)
	}
	if got := reservedMB(srv.Scheduler()); got != 8192 {
		t.Fatalf("two pods of 4096 MiB hold %d MiB", got)
	}
	spec := copied["spec"].(map[string]any)
	if n := len(spec["volumes"].([]any)); n != 1 {
		t.Fatalf("the copy has %d volumes, want the one shim volume", n)
	}
	if n := len(spec["containers"].([]any)[0].(map[string]any)["volumeMounts"].([]any)); n != 1 {
		t.Fatalf("the copy has %d mounts, want the one shim mount", n)
	}
	if v := admitAt(t, srv, "/validate-pods", "val", false, copied); !v.Allowed {
		t.Fatalf("the copy, placed again, was refused: %+v", v.Status)
	}
}

// The signature says a plugin made the reservation, not for which pod: the webhook's port answers
// whoever reaches it, and what it answers can be put on a pod of another shape. /validate-pods
// lets through only a pod that is held to the node and the limit, and gives the memory back at once.
func TestAReservationOnAPodOfAnotherShapeIsRefused(t *testing.T) {
	strip := func(placed map[string]any, what string) map[string]any {
		raw, _ := json.Marshal(placed)
		var pod map[string]any
		_ = json.Unmarshal(raw, &pod)
		spec := pod["spec"].(map[string]any)
		c := spec["containers"].([]any)[0].(map[string]any)
		switch what {
		case "pin":
			delete(spec, "affinity")
		case "shim":
			var env []any
			for _, e := range c["env"].([]any) {
				if e.(map[string]any)["name"] != "LD_PRELOAD" {
					env = append(env, e)
				}
			}
			c["env"] = env
		case "limits":
			delete(c, "resources")
		case "mount":
			delete(c, "volumeMounts")
		case "label":
			delete(pod["metadata"].(map[string]any), "labels")
		case "limit value":
			for _, e := range c["env"].([]any) {
				if e.(map[string]any)["name"] == "VGPU_MEM_LIMIT_MB" {
					e.(map[string]any)["value"] = "80000"
				}
			}
		}
		return pod
	}
	for _, what := range []string{"pin", "shim", "limits", "mount", "label", "limit value"} {
		srv := oneGPUServer(t)
		srv.SetNodeName("gpu-node-7")
		srv.keepLimits = true
		srv.SetClaimer(func(context.Context, string) (bool, error) { return true, nil }, nil)
		pod := teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
		placed := patched(t, pod, admit(t, srv, "req-1", false, pod))
		if v := admitAt(t, srv, "/validate-pods", "val", false, strip(placed, what)); v.Allowed {
			t.Fatalf("a pod with a reservation and no %s was let through", what)
		}
		if got := reservedMB(srv.Scheduler()); got != 0 {
			t.Fatalf("no %s: the refused pod's %d MiB stay reserved", what, got)
		}
	}
	// And as the webhook made it, it passes, and keeps its memory.
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	pod := teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
	placed := patched(t, pod, admit(t, srv, "req-1", false, pod))
	if v := admitAt(t, srv, "/validate-pods", "val", false, placed); !v.Allowed || reservedMB(srv.Scheduler()) != 8192 {
		t.Fatalf("the placed pod: %+v, %d MiB", v.Status, reservedMB(srv.Scheduler()))
	}
}

// A pod that waits for a node is found by its reserved-on label alone. Taking it off released the
// reservation while the pod could still start on the node.
func TestTheReservedOnLabelCannotBeTakenOff(t *testing.T) {
	srv := oneGPUServer(t)
	srv.SetNodeName("gpu-node-7")
	pod := teamPod(map[string]string{"nvidia.com/gpumem": "8192"})
	placed := patched(t, pod, admit(t, srv, "req-1", false, pod))
	update := func(change func(labels map[string]any)) *AdmissionRespV1 {
		old, _ := json.Marshal(placed)
		var next map[string]any
		_ = json.Unmarshal(old, &next)
		change(next["metadata"].(map[string]any)["labels"].(map[string]any))
		obj, _ := json.Marshal(next)
		body, _ := json.Marshal(AdmissionReviewV1{APIVersion: "admission.k8s.io/v1", Kind: "AdmissionReview",
			Request: &AdmissionRequestV1{UID: "upd", Namespace: "team", Operation: "UPDATE", Object: obj, OldObject: old}})
		rec := httptest.NewRecorder()
		srv.WebhookHandler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/validate-pods", bytes.NewReader(body)))
		var review AdmissionReviewV1
		if err := json.Unmarshal(rec.Body.Bytes(), &review); err != nil || review.Response == nil {
			t.Fatalf("no answer: %v %s", err, rec.Body.String())
		}
		return review.Response
	}
	if v := update(func(l map[string]any) { delete(l, ReservedOnLabel) }); v.Allowed {
		t.Fatal("the label was taken off")
	}
	if v := update(func(l map[string]any) { l[ReservedOnLabel] = "another-node" }); v.Allowed {
		t.Fatal("the label was changed")
	}
	if v := update(func(l map[string]any) { l["team"] = "ml" }); !v.Allowed {
		t.Fatalf("another label could not be set: %+v", v.Status)
	}
}

func TestPodListerReadsEveryPage(t *testing.T) {
	var asked []string
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Query().Get("continue"))
		meta := map[string]any{}
		if r.URL.Query().Get("fieldSelector") != "" && r.URL.Query().Get("continue") == "" {
			meta["continue"] = "page two"
		}
		name := "pod" + strconv.Itoa(len(asked))
		res, _ := json.Marshal(Reservation{ID: name, Node: "node-a", NS: "team", GPUs: []string{"GPU-aaaa"}, MB: []uint64{1024}, At: time.Now().Unix()}.Signed(testKey))
		_ = json.NewEncoder(w).Encode(map[string]any{"metadata": meta, "items": []any{map[string]any{
			"metadata": map[string]any{"namespace": "team", "name": name},
			"spec": map[string]any{"nodeName": "node-a", "containers": []any{map[string]any{"name": "app",
				"env": []any{map[string]any{"name": ReservationEnv, "value": string(res)}}}}},
		}}})
	}))
	defer api.Close()
	tokenFile := filepath.Join(t.TempDir(), "token")
	_ = os.WriteFile(tokenFile, []byte("t"), 0o600)
	pods, err := NewPodLister(&APIClient{BaseURL: api.URL, TokenFile: tokenFile, HTTP: api.Client()}, "node-a", testKey)(context.Background())
	if err != nil || len(pods) != 3 || strings.Join(asked, "|") != "|page two|" {
		t.Fatalf("pods=%d err=%v continue tokens asked=%q", len(pods), err, asked)
	}
}

// A pod on two GPUs has a limit per device and no VGPU_MEM_LIMIT_MB: it is as placed all the same.
func TestAPodOnTwoGPUsPassesValidation(t *testing.T) {
	alloc, err := NewAllocator([]PhysicalGPU{
		{Index: 0, UUID: "GPU-aaaa", Name: "NVIDIA A100-SXM4-80GB", TotalMemoryMB: 81920},
		{Index: 1, UUID: "GPU-bbbb", Name: "NVIDIA A100-SXM4-80GB", TotalMemoryMB: 81920},
	}, Config{SlicesPerGPU: 4, ReserveHeadroomMB: 1024})
	if err != nil {
		t.Fatal(err)
	}
	srv := NewServer(alloc)
	srv.SetReservationKey(testKey)
	srv.SetNodeName("gpu-node-7")
	pod := teamPod(map[string]string{"nvidia.com/vgpu": "2", "nvidia.com/gpumem": "4096"})
	placed := patched(t, pod, admit(t, srv, "req-1", false, pod))
	if env := podEnv(placed, 0); env["CUDA_DEVICE_MEMORY_LIMIT_1"] != "4096m" || env["VGPU_MEM_LIMIT_MB"] != "" {
		t.Fatalf("not the env of a pod on two GPUs: %v", env)
	}
	if v := admitAt(t, srv, "/validate-pods", "val", false, placed); !v.Allowed {
		t.Fatalf("refused: %+v", v.Status)
	}
}
