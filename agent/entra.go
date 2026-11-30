package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
)

var tenantName = regexp.MustCompile(`^[\w.-]{1,100}$`)

// entraLeavers reports enabled Entra ID accounts of employees HR marks as terminated (read-only).
func entraLeavers(api, tenant, token string, hr HR, client *http.Client) (*LeaverReport, error) {
	if !tenantName.MatchString(tenant) {
		return nil, fmt.Errorf("invalid tenant")
	}
	base, err := url.Parse(api)
	if err != nil {
		return nil, err
	}
	report := newReport("entra", "entra:"+tenant, hr)
	type account struct {
		ID      string  `json:"id"`
		Emp     *string `json:"employeeId"`
		Enabled bool    `json:"accountEnabled"`
	}
	accounts := map[string][]account{}
	next := base.ResolveReference(&url.URL{Path: "/v1.0/users", RawQuery: "$select=id,employeeId,accountEnabled&$top=999"}).String()
	complete := true
	for pages := 0; next != "" && pages < 1000; pages++ {
		u, err := url.Parse(next)
		if err != nil || u.Host != base.Host {
			complete = false
			report.Errors = append(report.Errors, "invalid continuation link")
			break
		}
		req, _ := http.NewRequest("GET", next, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := client.Do(req)
		if err != nil {
			complete = false
			report.Errors = append(report.Errors, err.Error())
			break
		}
		body, _ := io.ReadAll(io.LimitReader(res.Body, 64<<20))
		res.Body.Close()
		if res.StatusCode != 200 {
			complete = false
			report.Errors = append(report.Errors, fmt.Sprintf("directory read failed with HTTP %d", res.StatusCode))
			break
		}
		var page struct {
			Value []account `json:"value"`
			Next  string    `json:"@odata.nextLink"`
		}
		if err := json.Unmarshal(body, &page); err != nil {
			complete = false
			report.Errors = append(report.Errors, "invalid directory page")
			break
		}
		for _, a := range page.Value {
			if a.Emp != nil {
				accounts[*a.Emp] = append(accounts[*a.Emp], a)
			}
		}
		next = page.Next
	}
	report.Coverage["users"] = complete
	for _, e := range hr.leavers() {
		found := accounts[e.ID]
		switch {
		case !complete:
			report.Results = append(report.Results, LeaverResult{EmployeeID: e.ID, Decision: "UNKNOWN", Reason: "Entra ID could not be read completely"})
		case len(found) == 0:
			report.Results = append(report.Results, LeaverResult{EmployeeID: e.ID, Decision: "UNKNOWN", Reason: "No Entra account carries this employee ID"})
		case len(found) > 1:
			report.Results = append(report.Results, LeaverResult{EmployeeID: e.ID, Decision: "UNKNOWN", Reason: "Several Entra accounts carry this employee ID"})
		case found[0].Enabled:
			report.Results = append(report.Results, LeaverResult{EmployeeID: e.ID, Account: found[0].ID, Decision: "ACCESS_RETAINED", Paths: []string{"Enabled Entra ID account"}})
		default:
			report.Results = append(report.Results, LeaverResult{EmployeeID: e.ID, Account: found[0].ID, Decision: "NO_ACCESS"})
		}
	}
	report.finish()
	return report, nil
}
