package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Spool keeps reports encrypted on disk (AES-256-GCM, key derived from the relay's private key)
// until the control plane acknowledges them. Uploads are idempotent: the server identifies a
// report by the hash of its content, so a retry after a lost acknowledgement does not duplicate it.
type Spool struct {
	dir  string
	aead cipher.AEAD
}

type spooled struct {
	Endpoint string          `json:"endpoint"`
	Body     json.RawMessage `json:"body"`
}

func openSpool(dir string, privateKey []byte) (*Spool, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, privateKey, []byte("complyos-spool-v1"), "spool encryption", 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Spool{dir: dir, aead: aead}, nil
}

func (s *Spool) Put(endpoint string, body []byte) (string, error) {
	plain, _ := json.Marshal(spooled{Endpoint: endpoint, Body: body})
	nonce := make([]byte, s.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sum := sha256.Sum256(plain)
	name := time.Now().UTC().Format("20060102T150405.000000000") + "-" + hex.EncodeToString(sum[:8]) + ".spool"
	sealed := s.aead.Seal(nonce, nonce, plain, []byte(name))
	tmp := filepath.Join(s.dir, name+".tmp")
	if err := os.WriteFile(tmp, sealed, 0o600); err != nil {
		return "", err
	}
	return name, os.Rename(tmp, filepath.Join(s.dir, name))
}

func (s *Spool) Pending() ([]string, error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".spool") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	return names, nil
}

func (s *Spool) Get(name string) (string, []byte, error) {
	sealed, err := os.ReadFile(filepath.Join(s.dir, name))
	if err != nil {
		return "", nil, err
	}
	n := s.aead.NonceSize()
	if len(sealed) < n {
		return "", nil, errors.New("spool file is damaged")
	}
	plain, err := s.aead.Open(nil, sealed[:n], sealed[n:], []byte(name))
	if err != nil {
		return "", nil, errors.New("spool file failed authentication (changed or from another relay)")
	}
	var item spooled
	if err := json.Unmarshal(plain, &item); err != nil {
		return "", nil, err
	}
	return item.Endpoint, item.Body, nil
}

func (s *Spool) Remove(name string) error { return os.Remove(filepath.Join(s.dir, name)) }
