package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

// Identity is the relay's key pair. The private key is created on this host and never sent anywhere.
type Identity struct {
	KeyID      string `json:"keyId"`
	PrivateKey []byte `json:"privateKey"`
	ControlURL string `json:"controlUrl"`
	RelayName  string `json:"relayName"`
	Source     string `json:"source"`
}

func newKeyPair() (ed25519.PublicKey, ed25519.PrivateKey, error) {
	return ed25519.GenerateKey(rand.Reader)
}

func keyID(pub ed25519.PublicKey) string {
	sum := sha256.Sum256(pub)
	return hex.EncodeToString(sum[:])[:32]
}

func publicKeyBase64(pub ed25519.PublicKey) string { return base64.StdEncoding.EncodeToString(pub) }

func saveIdentity(path string, id Identity) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	data, _ := json.MarshalIndent(id, "", "  ")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func loadIdentity(path string) (Identity, error) {
	var id Identity
	data, err := os.ReadFile(path)
	if err != nil {
		return id, err
	}
	if err := json.Unmarshal(data, &id); err != nil {
		return id, err
	}
	if len(id.PrivateKey) != ed25519.PrivateKeySize || id.KeyID == "" {
		return id, errors.New("identity file is damaged; enroll the relay again")
	}
	return id, nil
}
