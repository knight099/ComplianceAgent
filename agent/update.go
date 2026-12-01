package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// updateKey is the vendor's Ed25519 public key (base64), set at build time:
//
//	go build -ldflags "-X main.updateKey=<base64 key> -X main.version=1.2.3"
//
// Without it, self-update is disabled.
var updateKey = ""
var version = "dev"

type Manifest struct {
	Version   string `json:"version"`
	OS        string `json:"os"`
	Arch      string `json:"arch"`
	URL       string `json:"url"`
	SHA256    string `json:"sha256"`
	Signature string `json:"signature"`
}

// The signed message binds the binary to its version and platform, so a Windows relay never
// installs a Linux binary and an old signed release cannot be replayed.
func manifestMessage(m Manifest) []byte {
	return []byte("complyos-relay-update/v2\n" + m.Version + "\n" + m.OS + "/" + m.Arch + "\n" + m.SHA256 + "\n" + m.URL)
}

func verifyManifest(m Manifest, key string) error {
	pub, err := base64.StdEncoding.DecodeString(key)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return errors.New("self-update is disabled: this build has no update key")
	}
	sig, err := base64.StdEncoding.DecodeString(m.Signature)
	if err != nil || !ed25519.Verify(ed25519.PublicKey(pub), manifestMessage(m), sig) {
		return errors.New("update manifest signature is invalid")
	}
	return nil
}

// newer reports whether version a is strictly newer than b (dotted numbers; "dev" is oldest).
func newer(a, b string) bool {
	parse := func(v string) []int {
		v = strings.TrimPrefix(v, "v")
		if i := strings.IndexAny(v, "-+"); i >= 0 {
			v = v[:i]
		}
		var out []int
		for _, p := range strings.Split(v, ".") {
			n, err := strconv.Atoi(p)
			if err != nil {
				return nil
			}
			out = append(out, n)
		}
		return out
	}
	x, y := parse(a), parse(b)
	if x == nil {
		return false
	}
	for i := 0; i < len(x) || i < len(y); i++ {
		var p, q int
		if i < len(x) {
			p = x[i]
		}
		if i < len(y) {
			q = y[i]
		}
		if p != q {
			return p > q
		}
	}
	return false
}

// applyUpdate downloads the binary named in a verified manifest, checks its hash and swaps it in.
// It returns false when there is nothing newer for this platform.
func applyUpdate(m Manifest, key string, client *http.Client, exe string) (bool, error) {
	if err := verifyManifest(m, key); err != nil {
		return false, err
	}
	if m.OS != runtime.GOOS || m.Arch != runtime.GOARCH {
		return false, fmt.Errorf("update is for %s/%s, not %s/%s", m.OS, m.Arch, runtime.GOOS, runtime.GOARCH)
	}
	if !newer(m.Version, version) {
		return false, nil // same or older release: never downgrade
	}
	res, err := client.Get(m.URL)
	if err != nil {
		return false, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return false, fmt.Errorf("download failed with HTTP %d", res.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 200<<20))
	if err != nil {
		return false, err
	}
	sum := sha256.Sum256(data)
	if hex.EncodeToString(sum[:]) != m.SHA256 {
		return false, errors.New("downloaded binary does not match the signed hash")
	}
	dir := filepath.Dir(exe)
	tmp := filepath.Join(dir, ".complyos-relay.new")
	if err := os.WriteFile(tmp, data, 0o755); err != nil {
		return false, err
	}
	// Move the running binary aside first: Windows cannot overwrite a running executable but
	// can rename it. If the swap fails, the old binary is put back.
	old := exe + ".old"
	os.Remove(old)
	if err := os.Rename(exe, old); err != nil {
		os.Remove(tmp)
		return false, err
	}
	if err := os.Rename(tmp, exe); err != nil {
		os.Rename(old, exe)
		return false, err
	}
	return true, nil
}

// pickRelease chooses this platform's entry from a manifest ({"releases":[...]}).
func pickRelease(body []byte, goos, goarch string) (Manifest, bool, error) {
	var doc struct {
		Releases []Manifest `json:"releases"`
	}
	if err := json.Unmarshal(body, &doc); err != nil {
		return Manifest{}, false, err
	}
	for _, m := range doc.Releases {
		if m.OS == goos && m.Arch == goarch {
			return m, true, nil
		}
	}
	return Manifest{}, false, nil
}
