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
	URL       string `json:"url"`
	SHA256    string `json:"sha256"`
	Signature string `json:"signature"`
}

func manifestMessage(m Manifest) []byte {
	return []byte("complyos-relay-update\n" + m.Version + "\n" + m.SHA256 + "\n" + m.URL)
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

// applyUpdate downloads the binary named in a verified manifest, checks its hash and replaces
// the running executable atomically.
func applyUpdate(m Manifest, key string, client *http.Client, exe string) error {
	if err := verifyManifest(m, key); err != nil {
		return err
	}
	if m.Version == version {
		return nil
	}
	res, err := client.Get(m.URL)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("download failed with HTTP %d", res.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 200<<20))
	if err != nil {
		return err
	}
	sum := sha256.Sum256(data)
	if hex.EncodeToString(sum[:]) != m.SHA256 {
		return errors.New("downloaded binary does not match the signed hash")
	}
	tmp := filepath.Join(filepath.Dir(exe), ".complyos-relay.new")
	if err := os.WriteFile(tmp, data, 0o755); err != nil {
		return err
	}
	return os.Rename(tmp, exe)
}

func parseManifest(body []byte) (Manifest, error) {
	var m Manifest
	err := json.Unmarshal(body, &m)
	return m, err
}
