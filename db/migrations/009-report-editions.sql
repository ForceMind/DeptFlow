ALTER TABLE report_summaries
  ADD COLUMN kind text NOT NULL DEFAULT 'department' CHECK (kind IN ('department','manager')),
  ADD COLUMN manager_contribution text NOT NULL DEFAULT '' CHECK (length(manager_contribution) <= 4000),
  ADD COLUMN analysis_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(analysis_snapshot)='array'),
  ADD CHECK ((kind='department' AND manager_contribution='') OR (kind='manager' AND length(btrim(manager_contribution)) > 0));

DO $$
DECLARE
  prior_unique name;
BEGIN
  SELECT conname INTO STRICT prior_unique FROM pg_constraint
  WHERE conrelid='report_summaries'::regclass AND contype='u'
    AND pg_get_constraintdef(oid)='UNIQUE (organization_id, workspace_id, week_start, version)';
  EXECUTE format('ALTER TABLE report_summaries DROP CONSTRAINT %I', prior_unique);
END;
$$;

CREATE UNIQUE INDEX report_department_versions
  ON report_summaries(organization_id, workspace_id, week_start, version) WHERE kind='department';
CREATE UNIQUE INDEX report_manager_versions
  ON report_summaries(organization_id, workspace_id, week_start, created_by, version) WHERE kind='manager';
