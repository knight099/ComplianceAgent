-- Apply once in the target database as its administrator.
CREATE SCHEMA IF NOT EXISTS complyos_executor;
CREATE TABLE IF NOT EXISTS complyos_executor.grant_receipts (
  organization_id text NOT NULL,
  proposal_id uuid NOT NULL,
  source text NOT NULL,
  target jsonb NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('revoked','already_absent')),
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id,proposal_id)
);
