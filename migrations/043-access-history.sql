-- Access history: every stored access report becomes dated facts, one per person, account and
-- target, so "who could read payroll on 1 October?" is answered from the evidence itself (no
-- second copy of the data). Read-only, organization-scoped through the underlying tables' RLS.
CREATE OR REPLACE VIEW access_facts WITH (security_invoker = true) AS
SELECT r.organization_id, 'postgres'::text AS system, r.source, r.id AS report_id, r.observed_at,
       row->>'employeeId' AS employee, row->>'databaseRole' AS account,
       (row->'resource'->>0) || '.' || (row->'resource'->>1) AS target,
       CASE row->>'observed' WHEN 'read' THEN 'access' WHEN 'none' THEN 'no access' ELSE 'unknown' END AS state,
       coalesce(row->'evidence'->'tableGrantPaths', '[]'::jsonb) AS paths
FROM access_reviews r CROSS JOIN LATERAL jsonb_array_elements(r.report->'rows') row
UNION ALL
SELECT l.organization_id, l.system, l.source, l.id, l.observed_at,
       x->>'employeeId', x->>'account', l.source,
       CASE x->>'decision' WHEN 'ACCESS_RETAINED' THEN 'access' WHEN 'NO_ACCESS' THEN 'no access' ELSE 'unknown' END,
       coalesce(x->'paths', '[]'::jsonb)
FROM leaver_access_reports l CROSS JOIN LATERAL jsonb_array_elements(l.report->'results') x;
GRANT SELECT ON access_facts TO complyos_assessment;

-- Point-in-time lookups pick the latest report per source at or before a date.
CREATE INDEX IF NOT EXISTS access_reviews_source_time ON access_reviews (organization_id, source, observed_at DESC);
CREATE INDEX IF NOT EXISTS leaver_reports_source_time ON leaver_access_reports (organization_id, system, source, observed_at DESC);
