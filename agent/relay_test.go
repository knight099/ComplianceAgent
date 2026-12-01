package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func hrFixture() HR {
	obs := "2026-11-30T00:00:00Z"
	return HR{Observed: &obs, Employees: []Employee{{"E1", "terminated"}, {"E2", "terminated"}, {"E3", "terminated"}, {"E4", "active"}}}
}

func TestSignedRequestsCarryAVerifiableSignature(t *testing.T) {
	pub, priv, _ := newKeyPair()
	var got *http.Request
	var body []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r
		body = make([]byte, r.ContentLength)
		r.Body.Read(body)
		w.WriteHeader(200)
	}))
	defer srv.Close()
	c := newClient(Identity{KeyID: keyID(pub), PrivateKey: priv, ControlURL: srv.URL})
	if _, _, err := c.Do("POST", "/api/v1/leaver-access?x=1", []byte(`{"a":1}`)); err != nil {
		t.Fatal(err)
	}
	payload := signingPayload("POST", "/api/v1/leaver-access?x=1", got.Header.Get("X-ComplyOS-Timestamp"), got.Header.Get("X-ComplyOS-Nonce"), body)
	sig, _ := base64.StdEncoding.DecodeString(got.Header.Get("X-ComplyOS-Signature"))
	if !ed25519.Verify(pub, []byte(payload), sig) {
		t.Fatal("signature does not verify against the documented payload")
	}
	if got.Header.Get("X-ComplyOS-Key") != keyID(pub) || len(got.Header.Get("X-ComplyOS-Nonce")) < 16 {
		t.Fatal("missing key ID or nonce")
	}
	if _, err := checkControlURL("http://complyos.example.com"); err == nil {
		t.Fatal("plain HTTP to a remote host must be refused")
	}
}

func TestSpoolEncryptsAndDetectsTampering(t *testing.T) {
	dir := t.TempDir()
	_, priv, _ := newKeyPair()
	s, _ := openSpool(dir, priv)
	name, err := s.Put("/api/v1/leaver-access", []byte(`{"secret":"EMP104"}`))
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, name))
	if strings.Contains(string(raw), "EMP104") {
		t.Fatal("spool file is not encrypted")
	}
	ep, body, err := s.Get(name)
	if err != nil || ep != "/api/v1/leaver-access" || string(body) != `{"secret":"EMP104"}` {
		t.Fatalf("round trip failed: %v", err)
	}
	raw[len(raw)-1] ^= 1
	os.WriteFile(filepath.Join(dir, name), raw, 0o600)
	if _, _, err := s.Get(name); err == nil {
		t.Fatal("tampered spool file was accepted")
	}
	_, other, _ := newKeyPair()
	s2, _ := openSpool(dir, other)
	name2, _ := s.Put("/x", []byte(`{}`))
	if _, _, err := s2.Get(name2); err == nil {
		t.Fatal("another relay's key opened the spool")
	}
}

func TestGitHubLeavers(t *testing.T) {
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer t" {
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/orgs/acme/members":
			if r.URL.Query().Get("page") == "2" {
				w.Write([]byte(`[{"login":"Jordan-Lee"}]`))
				return
			}
			w.Header().Set("Link", "<"+srv.URL+"/orgs/acme/members?per_page=100&page=2>; rel=\"next\"")
			w.Write([]byte(`[{"login":"alex"}]`))
		case "/orgs/acme/outside_collaborators":
			w.Write([]byte(`[]`))
		case "/orgs/acme/invitations":
			w.Write([]byte(`[{"invitee":{"login":"sam-old"}}]`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	r, err := githubLeavers(srv.URL, "acme", "t", hrFixture(), map[string]string{"E1": "jordan-lee", "E2": "sam-old", "E4": "alex"}, srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, x := range r.Results {
		got[x.EmployeeID] = x.Decision
	}
	want := map[string]string{"E1": "ACCESS_RETAINED", "E2": "ACCESS_RETAINED", "E3": "UNKNOWN"}
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("%s: got %s want %s", k, got[k], v)
		}
	}
	if _, ok := got["E4"]; ok || r.Summary["retained"] != 2 || r.Format != "complyos.leaver-access/v1" || r.Source != "github:acme" {
		t.Fatalf("unexpected report %+v", r)
	}
}

func TestGitHubPartialReadIsUnknown(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/orgs/acme/outside_collaborators" {
			w.WriteHeader(403)
			return
		}
		w.Write([]byte(`[]`))
	}))
	defer srv.Close()
	r, _ := githubLeavers(srv.URL, "acme", "t", hrFixture(), map[string]string{"E1": "gone"}, srv.Client())
	if r.Results[0].Decision != "UNKNOWN" || r.Coverage["outsideCollaborators"] {
		t.Fatal("a failed read must never become NO_ACCESS")
	}
}

func TestEntraLeavers(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"value":[{"id":"a1","employeeId":"E1","accountEnabled":true},{"id":"a2","employeeId":"E2","accountEnabled":false}]}`))
	}))
	defer srv.Close()
	r, err := entraLeavers(srv.URL, "contoso", "t", hrFixture(), srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	if r.Results[0].Decision != "ACCESS_RETAINED" || r.Results[1].Decision != "NO_ACCESS" || r.Results[2].Decision != "UNKNOWN" {
		t.Fatalf("unexpected %+v", r.Results)
	}
}

func TestSignedUpdatesOnly(t *testing.T) {
	pub, priv, _ := newKeyPair()
	binary := []byte("new relay binary")
	sum := sha256.Sum256(binary)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write(binary) }))
	defer srv.Close()
	signed := func(m Manifest) Manifest {
		m.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(priv, manifestMessage(m)))
		return m
	}
	m := signed(Manifest{Version: "2.0.0", OS: runtime.GOOS, Arch: runtime.GOARCH, URL: srv.URL + "/relay", SHA256: hex.EncodeToString(sum[:])})
	key := base64.StdEncoding.EncodeToString(pub)
	exe := filepath.Join(t.TempDir(), "complyos-relay")
	os.WriteFile(exe, []byte("old"), 0o755)
	defer func(v string) { version = v }(version)
	version = "1.5.0"

	forged := m
	forged.URL = "https://evil.example/relay"
	if _, err := applyUpdate(forged, key, srv.Client(), exe); err == nil {
		t.Fatal("a manifest changed after signing was accepted")
	}
	other := m
	other.OS = "plan9"
	if _, err := applyUpdate(other, key, srv.Client(), exe); err == nil {
		t.Fatal("a platform changed after signing was accepted")
	}
	if _, err := applyUpdate(signed(other), key, srv.Client(), exe); err == nil {
		t.Fatal("a binary for another platform was installed")
	}
	if _, err := applyUpdate(m, "", srv.Client(), exe); err == nil {
		t.Fatal("a build without an update key must not self-update")
	}
	bad := m
	bad.SHA256 = strings.Repeat("0", 64)
	if _, err := applyUpdate(signed(bad), key, srv.Client(), exe); err == nil {
		t.Fatal("a binary that does not match the signed hash was installed")
	}
	old := signed(Manifest{Version: "1.4.9", OS: runtime.GOOS, Arch: runtime.GOARCH, URL: srv.URL + "/relay", SHA256: hex.EncodeToString(sum[:])})
	if ok, err := applyUpdate(old, key, srv.Client(), exe); ok || err != nil {
		t.Fatal("an older signed release must be ignored, not installed")
	}
	if ok, err := applyUpdate(m, key, srv.Client(), exe); !ok || err != nil {
		t.Fatal(ok, err)
	}
	if got, _ := os.ReadFile(exe); string(got) != string(binary) {
		t.Fatal("update not installed")
	}
	if got, _ := os.ReadFile(exe + ".old"); string(got) != "old" {
		t.Fatal("the previous binary is kept beside the new one")
	}
	body, _ := json.Marshal(map[string][]Manifest{"releases": {signed(Manifest{Version: "2.0.0", OS: "windows", Arch: "amd64"}), m}})
	if pick, ok, _ := pickRelease(body, runtime.GOOS, runtime.GOARCH); !ok || pick.OS != runtime.GOOS {
		t.Fatal("the release for this platform is chosen")
	}
	if !newer("1.10.0", "1.9.9") || newer("1.2.0", "1.2.0") || !newer("0.0.1", "dev") || newer("dev", "1.0.0") {
		t.Fatal("version comparison")
	}
}

func TestReportJSONMatchesContract(t *testing.T) {
	r := newReport("github", "github:acme", hrFixture())
	r.Results = append(r.Results, LeaverResult{EmployeeID: "E1", Decision: "NO_ACCESS"})
	r.finish()
	data, _ := json.Marshal(r)
	for _, k := range []string{`"format":"complyos.leaver-access/v1"`, `"coverage":{}`, `"errors":[]`, `"hrObserved":"2026-11-30T00:00:00Z"`} {
		if !strings.Contains(string(data), k) {
			t.Fatalf("missing %s in %s", k, data)
		}
	}
}

func TestSecretReferences(t *testing.T) {
	t.Setenv("RELAY_TEST_SECRET", "s3cret")
	if v, err := resolveRef("env:RELAY_TEST_SECRET"); err != nil || v != "s3cret" {
		t.Fatal(v, err)
	}
	f := filepath.Join(t.TempDir(), "token")
	os.WriteFile(f, []byte("from-file\n"), 0o600)
	if v, _ := resolveRef("file:" + f); v != "from-file" {
		t.Fatal(v)
	}
	defer func(r commandRunner) { runCommand = r }(runCommand)
	runCommand = func(ctx context.Context, name string, args ...string) ([]byte, error) {
		if name == "aws" && strings.Join(args, " ") == "secretsmanager get-secret-value --secret-id prod/github --query SecretString --output text" {
			return []byte(`{"token":"ghp_example"}` + "\n"), nil
		}
		return nil, errors.New("denied")
	}
	if v, err := resolveRef("aws-sm:prod/github#token"); err != nil || v != "ghp_example" {
		t.Fatal(v, err)
	}
	if _, err := resolveRef("aws-sm:prod/other"); err == nil || strings.Contains(err.Error(), "ghp_") {
		t.Fatal("refused reads fail without leaking values", err)
	}
	if _, err := resolveRef("plain-token-value"); err == nil {
		t.Fatal("a plain value is not a reference")
	}
	if v, err := jobToken(Job{TokenRef: "env:RELAY_TEST_SECRET"}); err != nil || v != "s3cret" {
		t.Fatal(v, err)
	}
}
