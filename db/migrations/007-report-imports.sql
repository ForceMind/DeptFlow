CREATE TABLE report_import_batches (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  week_start date NOT NULL CHECK (extract(isodow FROM week_start) = 1),
  request_id uuid NOT NULL,
  request_digest text NOT NULL CHECK (request_digest ~ '^[a-f0-9]{64}$'),
  imported_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, workspace_id, week_start, id),
  UNIQUE (organization_id, workspace_id, week_start, imported_by, request_id),
  FOREIGN KEY (organization_id, workspace_id) REFERENCES workspaces(organization_id, id)
);
ALTER TABLE report_revisions ADD COLUMN import_batch_id uuid;
ALTER TABLE report_revisions ADD COLUMN import_row integer;
ALTER TABLE report_revisions ADD CHECK (
  (import_batch_id IS NULL AND import_row IS NULL) OR
  (import_batch_id IS NOT NULL AND import_row BETWEEN 1 AND 20 AND import_row IS NOT NULL)
);
ALTER TABLE report_revisions ADD FOREIGN KEY (organization_id, workspace_id, week_start, import_batch_id)
  REFERENCES report_import_batches(organization_id, workspace_id, week_start, id);
CREATE UNIQUE INDEX report_import_row_unique ON report_revisions(import_batch_id, import_row)
  WHERE import_batch_id IS NOT NULL;
CREATE TRIGGER report_import_batches_append_only BEFORE UPDATE OR DELETE ON report_import_batches
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
