-- Cross-system person investigation (D5) and metadata classification suggestions (D6).
ALTER TABLE ai_activity DROP CONSTRAINT IF EXISTS ai_activity_operation_check;
ALTER TABLE ai_activity ADD CONSTRAINT ai_activity_operation_check
  CHECK (operation IN ('test','explain','plan','investigate','investigate_person','suggest_classification','triage_matches'));
