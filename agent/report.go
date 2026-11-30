package main

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

// LeaverReport matches complyos.leaver-access/v1 on the control plane.
type LeaverResult struct {
	EmployeeID string   `json:"employeeId"`
	Account    string   `json:"account,omitempty"`
	Decision   string   `json:"decision"`
	Paths      []string `json:"paths,omitempty"`
	Reason     string   `json:"reason,omitempty"`
}
type LeaverReport struct {
	Format     string          `json:"format"`
	System     string          `json:"system"`
	Source     string          `json:"source"`
	ObservedAt string          `json:"observedAt"`
	HRObserved *string         `json:"hrObserved"`
	Coverage   map[string]bool `json:"coverage"`
	Errors     []string        `json:"errors"`
	Summary    map[string]int  `json:"summary"`
	Results    []LeaverResult  `json:"results"`
}

func newReport(system, source string, hr HR) *LeaverReport {
	return &LeaverReport{Format: "complyos.leaver-access/v1", System: system, Source: source,
		ObservedAt: time.Now().UTC().Format(time.RFC3339Nano), HRObserved: hr.Observed, Coverage: map[string]bool{}, Errors: []string{}, Results: []LeaverResult{}}
}

func (r *LeaverReport) finish() {
	s := map[string]int{"leavers": len(r.Results), "retained": 0, "unknown": 0, "noAccess": 0}
	for _, x := range r.Results {
		switch x.Decision {
		case "ACCESS_RETAINED":
			s["retained"]++
		case "UNKNOWN":
			s["unknown"]++
		default:
			s["noAccess"]++
		}
	}
	r.Summary = s
}

// HR is the employee list: JSON {"hrObserved": "...", "employees": [{"id","status"}]} or a CSV with
// id and status columns named in the job (idColumn, statusColumn).
type Employee struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}
type HR struct {
	Observed  *string    `json:"hrObserved"`
	Employees []Employee `json:"employees"`
}

func readHR(path, idColumn, statusColumn string) (HR, error) {
	var hr HR
	data, err := os.ReadFile(path)
	if err != nil {
		return hr, err
	}
	if !strings.HasSuffix(strings.ToLower(path), ".csv") {
		err = json.Unmarshal(data, &hr)
		return hr, err
	}
	rows, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(string(data), "\uFEFF"))).ReadAll()
	if err != nil || len(rows) == 0 {
		return hr, errors.New("malformed HR CSV")
	}
	idx := map[string]int{}
	for i, h := range rows[0] {
		idx[h] = i
	}
	ic, ok1 := idx[idColumn]
	sc, ok2 := idx[statusColumn]
	if !ok1 || !ok2 {
		return hr, fmt.Errorf("HR CSV needs the columns %q and %q", idColumn, statusColumn)
	}
	info, _ := os.Stat(path)
	observed := info.ModTime().UTC().Format(time.RFC3339)
	hr.Observed = &observed
	for _, r := range rows[1:] {
		if len(r) > ic && len(r) > sc {
			hr.Employees = append(hr.Employees, Employee{ID: r[ic], Status: strings.ToLower(strings.TrimSpace(r[sc]))})
		}
	}
	return hr, nil
}

func (hr HR) leavers() []Employee {
	var out []Employee
	for _, e := range hr.Employees {
		if e.Status == "terminated" {
			out = append(out, e)
		}
	}
	return out
}
