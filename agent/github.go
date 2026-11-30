package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

var githubName = regexp.MustCompile(`^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$`)

// githubLeavers reads organization members, outside collaborators and pending invitations
// (read-only) and reports access held by employees HR marks as terminated.
func githubLeavers(api, org, token string, hr HR, mapping map[string]string, client *http.Client) (*LeaverReport, error) {
	if !githubName.MatchString(org) {
		return nil, fmt.Errorf("invalid GitHub organization")
	}
	base, err := url.Parse(api)
	if err != nil {
		return nil, err
	}
	report := newReport("github", "github:"+org, hr)
	access := map[string][]string{}
	readAll := func(path string) ([]map[string]any, error) {
		var out []map[string]any
		next := base.ResolveReference(&url.URL{Path: path, RawQuery: "per_page=100"}).String()
		for pages := 0; next != "" && pages < 200; pages++ {
			u, err := url.Parse(next)
			if err != nil || u.Host != base.Host {
				return nil, fmt.Errorf("invalid continuation link")
			}
			req, _ := http.NewRequest("GET", next, nil)
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Accept", "application/vnd.github+json")
			req.Header.Set("User-Agent", "complyos-relay")
			res, err := client.Do(req)
			if err != nil {
				return nil, err
			}
			body, _ := io.ReadAll(io.LimitReader(res.Body, 32<<20))
			res.Body.Close()
			if res.StatusCode != 200 {
				return nil, fmt.Errorf("GitHub read failed with HTTP %d", res.StatusCode)
			}
			var page []map[string]any
			if err := json.Unmarshal(body, &page); err != nil {
				return nil, fmt.Errorf("invalid GitHub page")
			}
			out = append(out, page...)
			next = ""
			for _, part := range strings.Split(res.Header.Get("Link"), ",") {
				if strings.Contains(part, `rel="next"`) {
					next = strings.Trim(strings.TrimSpace(strings.SplitN(part, ";", 2)[0]), "<>")
				}
			}
		}
		return out, nil
	}
	login := func(row map[string]any) string {
		if l, ok := row["login"].(string); ok {
			return strings.ToLower(l)
		}
		if inv, ok := row["invitee"].(map[string]any); ok {
			if l, ok := inv["login"].(string); ok {
				return strings.ToLower(l)
			}
		}
		return ""
	}
	o := url.PathEscape(org)
	for _, step := range []struct{ name, path, label string }{
		{"members", "/orgs/" + o + "/members", "Organization member"},
		{"outsideCollaborators", "/orgs/" + o + "/outside_collaborators", "Outside collaborator on organization repositories"},
		{"invitations", "/orgs/" + o + "/invitations", "Pending organization invitation"},
	} {
		rows, err := readAll(step.path)
		if err != nil {
			report.Coverage[step.name] = false
			report.Errors = append(report.Errors, step.name+": "+err.Error())
			continue
		}
		report.Coverage[step.name] = true
		for _, r := range rows {
			if l := login(r); l != "" {
				access[l] = append(access[l], step.label)
			}
		}
	}
	complete := report.Coverage["members"] && report.Coverage["outsideCollaborators"]
	for _, e := range hr.leavers() {
		acct, ok := mapping[e.ID]
		switch {
		case !ok:
			report.Results = append(report.Results, LeaverResult{EmployeeID: e.ID, Decision: "UNKNOWN", Reason: "No reviewed GitHub login mapping"})
		case len(access[strings.ToLower(acct)]) > 0:
			report.Results = append(report.Results, LeaverResult{EmployeeID: e.ID, Account: acct, Decision: "ACCESS_RETAINED", Paths: access[strings.ToLower(acct)]})
		case !complete:
			report.Results = append(report.Results, LeaverResult{EmployeeID: e.ID, Account: acct, Decision: "UNKNOWN", Reason: "GitHub membership could not be read completely"})
		default:
			report.Results = append(report.Results, LeaverResult{EmployeeID: e.ID, Account: acct, Decision: "NO_ACCESS"})
		}
	}
	report.finish()
	return report, nil
}

var _ = time.Second
