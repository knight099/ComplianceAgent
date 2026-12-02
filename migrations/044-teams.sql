-- Teams own systems. IT owns laptops and the endpoint manager, HR the payroll database and HR
-- system, Engineering GitHub. A team's managers connect and run their team's systems without being
-- organization administrators; team members see the compliance of their own systems.
CREATE TABLE IF NOT EXISTS teams (
  organization_id text NOT NULL REFERENCES organizations(id),
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,40}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id)
);
CREATE TABLE IF NOT EXISTS team_members (
  organization_id text NOT NULL,
  team text NOT NULL,
  operator text NOT NULL,
  role text NOT NULL CHECK (role IN ('manager', 'member')),
  added_by text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, team, operator),
  FOREIGN KEY (organization_id, team) REFERENCES teams(organization_id, id)
);
-- A system (relay source such as "github:acme", "payroll-db", "aws:111122223333", a laptop name)
-- belongs to at most one team.
CREATE TABLE IF NOT EXISTS source_teams (
  organization_id text NOT NULL,
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 200),
  team text NOT NULL,
  assigned_by text NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, source),
  FOREIGN KEY (organization_id, team) REFERENCES teams(organization_id, id)
);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['teams','team_members','source_teams'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS team_scope ON %I', t);
    EXECUTE format($p$CREATE POLICY team_scope ON %I TO complyos_assessment
      USING (organization_id = nullif(current_setting('complyos.organization_id', true),''))
      WITH CHECK (organization_id = nullif(current_setting('complyos.organization_id', true),''))$p$, t);
    EXECUTE format('DROP TRIGGER IF EXISTS ledger_change ON %I', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON teams, team_members, source_teams TO complyos_assessment;
-- Membership and ownership changes are part of the evidence vault (who could see or run what).
CREATE TRIGGER ledger_change AFTER INSERT OR UPDATE ON teams FOR EACH ROW EXECUTE FUNCTION public.ledger_record('snapshot');
