package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Client sends requests to the control plane, signed with the relay's private key.
type Client struct {
	id   Identity
	http *http.Client
	now  func() time.Time
}

func newClient(id Identity) *Client {
	return &Client{id: id, http: &http.Client{Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, now: time.Now}
}

func signingPayload(method, pathQuery, timestamp, nonce string, body []byte) string {
	sum := sha256.Sum256(body)
	return strings.Join([]string{strings.ToUpper(method), pathQuery, timestamp, nonce, hex.EncodeToString(sum[:])}, "\n")
}

func checkControlURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return nil, err
	}
	local := u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"
	if u.Scheme != "https" && !(local && u.Scheme == "http") {
		return nil, fmt.Errorf("the control URL must use HTTPS")
	}
	return u, nil
}

func (c *Client) Do(method, path string, body []byte) (int, []byte, error) {
	base, err := checkControlURL(c.id.ControlURL)
	if err != nil {
		return 0, nil, err
	}
	target := base.ResolveReference(&url.URL{Path: strings.SplitN(path, "?", 2)[0], RawQuery: func() string {
		if parts := strings.SplitN(path, "?", 2); len(parts) == 2 {
			return parts[1]
		}
		return ""
	}()})
	nonceBytes := make([]byte, 24)
	if _, err := rand.Read(nonceBytes); err != nil {
		return 0, nil, err
	}
	nonce := base64.RawURLEncoding.EncodeToString(nonceBytes)
	ts := strconv.FormatInt(c.now().Unix(), 10)
	pathQuery := target.EscapedPath()
	if target.RawQuery != "" {
		pathQuery += "?" + target.RawQuery
	}
	sig := ed25519.Sign(ed25519.PrivateKey(c.id.PrivateKey), []byte(signingPayload(method, pathQuery, ts, nonce, body)))
	req, err := http.NewRequest(method, target.String(), bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("X-ComplyOS-Key", c.id.KeyID)
	req.Header.Set("X-ComplyOS-Timestamp", ts)
	req.Header.Set("X-ComplyOS-Nonce", nonce)
	req.Header.Set("X-ComplyOS-Signature", base64.StdEncoding.EncodeToString(sig))
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	out, _ := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	return res.StatusCode, out, nil
}
