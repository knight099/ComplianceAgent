-- MySQL and SQL Server classification reports (leaver and removal lists are widened in 026/027,
-- which re-run on every start).
ALTER TABLE data_classifications DROP CONSTRAINT IF EXISTS data_classifications_system_check;
ALTER TABLE data_classifications ADD CONSTRAINT data_classifications_system_check CHECK (system IN ('postgres','m365','mysql','sqlserver','snowflake'));
