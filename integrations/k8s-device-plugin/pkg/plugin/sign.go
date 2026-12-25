package plugin

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"time"
)

// reinvocationWindow is how long a reservation counts as made by the admission request at hand.
// The API server calls the webhook again when a later one changes the pod, and that call may
// reach another node's plugin. One admission takes seconds; the rest allows for clocks that differ.
// It has to stay well below the time the API server keeps events, see NewReservationClaimer.
const reinvocationWindow = 5 * time.Minute

// LoadReservationKey reads the key the plugins of a cluster sign their reservations with.
func LoadReservationKey(path string) ([]byte, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	key := bytes.TrimSpace(raw)
	if len(key) < 16 {
		return nil, fmt.Errorf("%s holds %d bytes, a reservation key needs at least 16", path, len(key))
	}
	return key, nil
}

func (r Reservation) mac(key []byte) string {
	r.Pod, r.Sig = "", "" // the name is not known at admission
	raw, _ := json.Marshal(r)
	h := hmac.New(sha256.New, key)
	h.Write(raw)
	return hex.EncodeToString(h.Sum(nil))
}

// Signed returns the reservation with the signature only a plugin holding key can make. The pod
// it is written on can be copied or written by hand by anyone who may create pods.
func (r Reservation) Signed(key []byte) Reservation {
	r.Sig = r.mac(key)
	return r
}

// Verify reports whether a plugin holding key signed the reservation for a pod of namespace.
func (r Reservation) Verify(key []byte, namespace string) bool {
	return len(key) > 0 && r.ID != "" && r.NS == namespace && hmac.Equal([]byte(r.Sig), []byte(r.mac(key)))
}

func (r Reservation) fresh(now time.Time) bool {
	age := now.Sub(time.Unix(r.At, 0))
	return age < reinvocationWindow && age > -reinvocationWindow
}
