-- Self-service administration: roles, approver and executor rights live in the database,
-- and the app manages identities only through functions limited to the caller's organization.
ALTER TABLE access_identities ADD COLUMN IF NOT EXISTS role text CHECK (role IN ('reviewer','analyst','admin'));
ALTER TABLE access_identities ADD COLUMN IF NOT EXISTS can_approve boolean NOT NULL DEFAULT false;
ALTER TABLE access_identities ADD COLUMN IF NOT EXISTS executor boolean NOT NULL DEFAULT false;
ALTER TABLE access_identities ADD COLUMN IF NOT EXISTS created_by text;
UPDATE access_identities SET role = CASE WHEN ai_enabled THEN 'analyst' ELSE 'reviewer' END
 WHERE kind='operator' AND role IS NULL;

