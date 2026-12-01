package main

// Credential references: the customer's credentials stay in the customer's own secret store and
// are read on this host only when a job runs. Supported:
//
//	aws-sm:<secret id>[#json key]        AWS Secrets Manager (aws CLI, this host's AWS identity)
//	azure-kv:<vault name>/<secret name>  Azure Key Vault (az CLI, this host's Azure identity)
//	vault:<kv v2 path>#<key>             HashiCorp Vault (VAULT_ADDR, VAULT_TOKEN or VAULT_TOKEN_FILE)
//	gcp-sm:<project>/<secret>            Google Secret Manager (gcloud CLI)
//	env:<NAME>                           an environment variable
//	file:<path>                          a file readable only by the relay's service account
//
// Errors name the reference, never the value.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

var refPattern = regexp.MustCompile(`^(aws-sm|azure-kv|vault|gcp-sm|env|file):(.+)$`)

type commandRunner func(ctx context.Context, name string, args ...string) ([]byte, error)

var runCommand commandRunner = func(ctx context.Context, name string, args ...string) ([]byte, error) {
	return exec.CommandContext(ctx, name, args...).Output()
}

func resolveRef(ref string) (string, error) {
	m := refPattern.FindStringSubmatch(strings.TrimSpace(ref))
	if m == nil {
		return "", fmt.Errorf("%q is not a secret reference", ref)
	}
	scheme, rest := m[1], m[2]
	failed := func(why string) (string, error) { return "", fmt.Errorf("could not read secret %s: %s", ref, why) }
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var value string
	switch scheme {
	case "env":
		value = os.Getenv(rest)
	case "file":
		data, err := os.ReadFile(rest)
		if err != nil {
			return failed("unreadable")
		}
		value = strings.TrimRight(string(data), "\r\n")
	case "aws-sm":
		id, key, _ := strings.Cut(rest, "#")
		out, err := runCommand(ctx, "aws", "secretsmanager", "get-secret-value", "--secret-id", id, "--query", "SecretString", "--output", "text")
		if err != nil {
			return failed("AWS Secrets Manager refused")
		}
		value = strings.TrimRight(string(out), "\n")
		if key != "" {
			var doc map[string]any
			if json.Unmarshal([]byte(value), &doc) != nil {
				return failed("the secret is not JSON")
			}
			s, ok := doc[key].(string)
			if !ok {
				return failed("no string field " + key)
			}
			value = s
		}
	case "azure-kv":
		vaultName, name, _ := strings.Cut(rest, "/")
		out, err := runCommand(ctx, "az", "keyvault", "secret", "show", "--vault-name", vaultName, "--name", name, "--query", "value", "-o", "tsv")
		if err != nil {
			return failed("Azure Key Vault refused")
		}
		value = strings.TrimRight(string(out), "\n")
	case "gcp-sm":
		project, name, _ := strings.Cut(rest, "/")
		out, err := runCommand(ctx, "gcloud", "secrets", "versions", "access", "latest", "--secret", name, "--project", project)
		if err != nil {
			return failed("Google Secret Manager refused")
		}
		value = string(out)
	case "vault":
		path, key, ok := strings.Cut(rest, "#")
		if !ok {
			return failed("name the field after #")
		}
		addr, token := os.Getenv("VAULT_ADDR"), os.Getenv("VAULT_TOKEN")
		if token == "" && os.Getenv("VAULT_TOKEN_FILE") != "" {
			data, _ := os.ReadFile(os.Getenv("VAULT_TOKEN_FILE"))
			token = strings.TrimSpace(string(data))
		}
		u, err := url.Parse(strings.TrimRight(addr, "/") + "/v1/" + strings.TrimLeft(path, "/"))
		if addr == "" || token == "" || err != nil {
			return failed("set VAULT_ADDR and VAULT_TOKEN or VAULT_TOKEN_FILE")
		}
		if u.Scheme != "https" && u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost" {
			return failed("VAULT_ADDR must use https")
		}
		req, _ := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
		req.Header.Set("X-Vault-Token", token)
		res, err := httpClient.Do(req)
		if err != nil {
			return failed("Vault unreachable")
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return failed(fmt.Sprintf("Vault returned HTTP %d", res.StatusCode))
		}
		var body struct {
			Data map[string]any `json:"data"`
		}
		if json.NewDecoder(res.Body).Decode(&body) != nil {
			return failed("unreadable Vault response")
		}
		data := body.Data
		if inner, ok := body.Data["data"].(map[string]any); ok {
			data = inner
		}
		s, ok := data[key].(string)
		if !ok {
			return failed("no string field " + key)
		}
		value = s
	}
	if value == "" {
		return failed("empty")
	}
	return value, nil
}

// jobToken reads a job's credential: tokenRef (a reference) or tokenEnv (an environment variable).
func jobToken(j Job) (string, error) {
	if j.TokenRef != "" {
		return resolveRef(j.TokenRef)
	}
	token := os.Getenv(j.TokenEnv)
	if token == "" {
		return "", fmt.Errorf("environment variable %s is empty", j.TokenEnv)
	}
	return token, nil
}
