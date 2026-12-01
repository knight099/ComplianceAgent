// complyos-relay: a single-binary relay for ComplyOS.
//
//	complyos-relay enroll --url https://complyos.example.com --token enr_... [--identity /var/lib/complyos/identity.json]
//	complyos-relay run    --config /etc/complyos/relay.json     (runs jobs on a schedule)
//	complyos-relay once   --config /etc/complyos/relay.json     (runs jobs once, then flushes)
//	complyos-relay flush  --config /etc/complyos/relay.json     (uploads queued reports)
//	complyos-relay update --config /etc/complyos/relay.json     (installs a vendor-signed update)
//	complyos-relay version
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

type Job struct {
	Type         string   `json:"type"` // github | entra | exec
	Org          string   `json:"org,omitempty"`
	Tenant       string   `json:"tenant,omitempty"`
	TokenEnv     string   `json:"tokenEnv,omitempty"`
	TokenRef     string   `json:"tokenRef,omitempty"` // secret reference, e.g. aws-sm:prod/github-reader#token
	HR           string   `json:"hr,omitempty"`
	IDColumn     string   `json:"idColumn,omitempty"`
	StatusColumn string   `json:"statusColumn,omitempty"`
	Mapping      string   `json:"mapping,omitempty"`
	API          string   `json:"api,omitempty"`
	Command      []string `json:"command,omitempty"`
	Endpoint     string   `json:"endpoint,omitempty"`
}
type Config struct {
	Identity        string `json:"identity"`
	Spool           string `json:"spool"`
	IntervalMinutes int    `json:"intervalMinutes"`
	Jobs            []Job  `json:"jobs"`
}

var httpClient = &http.Client{Timeout: 60 * time.Second}

func loadConfig(path string) (Config, error) {
	var c Config
	data, err := os.ReadFile(path)
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(data, &c); err != nil {
		return c, fmt.Errorf("config: %w", err)
	}
	if c.Identity == "" {
		c.Identity = "/var/lib/complyos/identity.json"
	}
	if c.Spool == "" {
		c.Spool = "/var/lib/complyos/spool"
	}
	if c.IntervalMinutes <= 0 {
		c.IntervalMinutes = 60
	}
	return c, nil
}

func runJob(j Job) (string, []byte, error) {
	switch j.Type {
	case "github", "entra":
		hr, err := readHR(j.HR, orDefault(j.IDColumn, "id"), orDefault(j.StatusColumn, "status"))
		if err != nil {
			return "", nil, fmt.Errorf("HR input: %w", err)
		}
		token, err := jobToken(j)
		if err != nil {
			return "", nil, err
		}
		var report *LeaverReport
		if j.Type == "github" {
			mapping := map[string]string{}
			data, err := os.ReadFile(j.Mapping)
			if err != nil {
				return "", nil, err
			}
			if err := json.Unmarshal(data, &mapping); err != nil {
				return "", nil, fmt.Errorf("mapping: %w", err)
			}
			report, err = githubLeavers(orDefault(j.API, "https://api.github.com"), j.Org, token, hr, mapping, httpClient)
			if err != nil {
				return "", nil, err
			}
		} else {
			report, err = entraLeavers(orDefault(j.API, "https://graph.microsoft.com"), j.Tenant, token, hr, httpClient)
			if err != nil {
				return "", nil, err
			}
		}
		body, _ := json.Marshal(report)
		return "/api/v1/leaver-access", body, nil
	case "exec":
		if len(j.Command) == 0 || j.Endpoint == "" || !strings.HasPrefix(j.Endpoint, "/api/") {
			return "", nil, errors.New("exec jobs need a command and an /api/ endpoint")
		}
		out, err := exec.Command(j.Command[0], j.Command[1:]...).Output()
		if err != nil && len(out) == 0 {
			return "", nil, fmt.Errorf("command failed: %w", err)
		}
		if !json.Valid(out) {
			return "", nil, errors.New("command did not print JSON")
		}
		return j.Endpoint, out, nil
	}
	return "", nil, fmt.Errorf("unknown job type %q", j.Type)
}

func orDefault(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

func flush(client *Client, spool *Spool) (int, error) {
	names, err := spool.Pending()
	if err != nil {
		return 0, err
	}
	sent := 0
	for _, name := range names {
		endpoint, body, err := spool.Get(name)
		if err != nil {
			log.Printf("skipping %s: %v", name, err)
			continue
		}
		status, out, err := client.Do("POST", endpoint, body)
		if err != nil {
			return sent, fmt.Errorf("control plane unreachable, %d reports stay queued: %w", len(names)-sent, err)
		}
		if status >= 500 || status == 429 {
			return sent, fmt.Errorf("control plane busy (HTTP %d), reports stay queued", status)
		}
		if status >= 400 {
			log.Printf("report %s refused with HTTP %d: %s", name, status, strings.TrimSpace(string(out)))
			continue // keep refused reports for inspection rather than retrying forever
		}
		if err := spool.Remove(name); err != nil {
			return sent, err
		}
		sent++
	}
	return sent, nil
}

func cycle(cfg Config, client *Client, spool *Spool) {
	for _, j := range cfg.Jobs {
		endpoint, body, err := runJob(j)
		if err != nil {
			log.Printf("job %s failed: %v", j.Type, err)
			continue
		}
		if _, err := spool.Put(endpoint, body); err != nil {
			log.Printf("could not queue %s report: %v", j.Type, err)
		}
	}
	if sent, err := flush(client, spool); err != nil {
		log.Print(err)
	} else {
		log.Printf("uploaded %d reports", sent)
	}
}

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: complyos-relay enroll|run|once|flush|update|version")
		os.Exit(2)
	}
	cmd := os.Args[1]
	fs := flag.NewFlagSet(cmd, flag.ExitOnError)
	configPath := fs.String("config", "/etc/complyos/relay.json", "relay configuration")
	identityPath := fs.String("identity", "/var/lib/complyos/identity.json", "where the key pair is kept (enroll)")
	controlURL := fs.String("url", "", "ComplyOS address (enroll)")
	token := fs.String("token", "", "one-time enrollment token from Settings (enroll)")
	_ = fs.Parse(os.Args[2:])

	switch cmd {
	case "version":
		fmt.Println("complyos-relay", version)
	case "enroll":
		if err := enroll(*controlURL, *token, *identityPath); err != nil {
			log.Fatal(err)
		}
	case "run", "once", "flush", "update":
		cfg, err := loadConfig(*configPath)
		if err != nil {
			log.Fatal(err)
		}
		id, err := loadIdentity(cfg.Identity)
		if err != nil {
			log.Fatalf("identity: %v (run complyos-relay enroll first)", err)
		}
		client := newClient(id)
		spool, err := openSpool(cfg.Spool, id.PrivateKey)
		if err != nil {
			log.Fatal(err)
		}
		switch cmd {
		case "flush":
			n, err := flush(client, spool)
			log.Printf("uploaded %d reports", n)
			if err != nil {
				log.Fatal(err)
			}
		case "once":
			cycle(cfg, client, spool)
		case "update":
			if err := selfUpdate(client); err != nil {
				log.Fatal(err)
			}
		case "run":
			for {
				cycle(cfg, client, spool)
				if err := selfUpdate(client); err != nil {
					log.Printf("update check: %v", err)
				}
				time.Sleep(time.Duration(cfg.IntervalMinutes) * time.Minute)
			}
		}
	default:
		fmt.Fprintln(os.Stderr, "unknown command", cmd)
		os.Exit(2)
	}
}

func enroll(controlURL, token, identityPath string) error {
	if _, err := checkControlURL(controlURL); err != nil {
		return err
	}
	if _, err := os.Stat(identityPath); err == nil {
		return fmt.Errorf("%s already exists; this relay is enrolled", identityPath)
	}
	pub, priv, err := newKeyPair()
	if err != nil {
		return err
	}
	host, _ := os.Hostname()
	body, _ := json.Marshal(map[string]string{"token": token, "publicKey": publicKeyBase64(pub), "hostname": host})
	res, err := httpClient.Post(strings.TrimRight(controlURL, "/")+"/api/v1/relay/enroll", "application/json", strings.NewReader(string(body)))
	if err != nil {
		return err
	}
	defer res.Body.Close()
	var out struct {
		KeyID     string `json:"keyId"`
		RelayName string `json:"relayName"`
		Source    string `json:"source"`
		Error     string `json:"error"`
	}
	_ = json.NewDecoder(res.Body).Decode(&out)
	if res.StatusCode != 201 {
		return fmt.Errorf("enrollment refused (HTTP %d): %s", res.StatusCode, out.Error)
	}
	if out.KeyID != keyID(pub) {
		return errors.New("the control plane registered a different key; enrollment aborted")
	}
	if err := saveIdentity(identityPath, Identity{KeyID: out.KeyID, PrivateKey: priv, ControlURL: controlURL, RelayName: out.RelayName, Source: out.Source}); err != nil {
		return err
	}
	fmt.Printf("Enrolled relay %s for %s (key %s). The private key stays in %s.\n", out.RelayName, out.Source, out.KeyID, identityPath)
	return nil
}

func selfUpdate(client *Client) error {
	status, body, err := client.Do("GET", "/api/v1/relay/update", nil)
	if err != nil {
		return err
	}
	if status == 204 {
		return nil
	}
	if status != 200 {
		return fmt.Errorf("update manifest request failed with HTTP %d", status)
	}
	m, ok, err := pickRelease(body, runtime.GOOS, runtime.GOARCH)
	if err != nil || !ok {
		return err // no release for this platform
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	updated, err := applyUpdate(m, updateKey, httpClient, exe)
	if err != nil {
		return err
	}
	if updated {
		log.Printf("updated to %s; restarting", m.Version)
		os.Exit(0) // the service manager restarts the new binary
	}
	return nil
}
