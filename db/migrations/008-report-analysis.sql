-- AI policy, extraction and human decisions are append-only; no task is changed.
CREATE TABLE report_ai_policies (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  version integer NOT NULL CHECK (version > 0),
  enabled boolean NOT NULL,
  provider text NOT NULL CHECK (provider = 'https://api.openai.com/v1/chat/completions'),
  model text NOT NULL CHECK (length(btrim(model)) BETWEEN 1 AND 200),
  authorized_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, version),
  UNIQUE (organization_id, id)
);
CREATE TABLE report_analysis_runs (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  week_start date NOT NULL,
  report_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider = 'https://api.openai.com/v1/chat/completions'),
  model text NOT NULL CHECK (length(btrim(model)) BETWEEN 1 AND 200),
  created_by uuid NOT NULL REFERENCES app_users(id),
  prompt_version text NOT NULL CHECK (prompt_version = 'work-items-v1'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, workspace_id, week_start, report_id),
  UNIQUE (organization_id, workspace_id, week_start, report_id, id),
  FOREIGN KEY (organization_id, policy_id) REFERENCES report_ai_policies(organization_id, id),
  FOREIGN KEY (organization_id, workspace_id, week_start, report_id)
    REFERENCES report_revisions(organization_id, workspace_id, week_start, id)
);
CREATE TABLE report_analysis_items (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  week_start date NOT NULL,
  report_id uuid NOT NULL,
  run_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 30),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 500),
  evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 1 AND 6000),
  UNIQUE (run_id, ordinal),
  UNIQUE (organization_id, workspace_id, week_start, report_id, id),
  FOREIGN KEY (organization_id, workspace_id, week_start, report_id, run_id)
    REFERENCES report_analysis_runs(organization_id, workspace_id, week_start, report_id, id)
);
CREATE TABLE report_analysis_decisions (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  week_start date NOT NULL,
  report_id uuid NOT NULL,
  item_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  decision text NOT NULL CHECK (decision IN ('confirmed','deferred')),
  task_id uuid,
  task_name text,
  task_version integer CHECK (task_version > 0),
  decided_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, version),
  UNIQUE (organization_id, workspace_id, week_start, report_id, item_id, id),
  CHECK ((decision='confirmed' AND task_id IS NOT NULL AND task_name IS NOT NULL AND task_version IS NOT NULL)
    OR (decision='deferred' AND task_id IS NULL AND task_name IS NULL AND task_version IS NULL)),
  FOREIGN KEY (organization_id, workspace_id, week_start, report_id, item_id)
    REFERENCES report_analysis_items(organization_id, workspace_id, week_start, report_id, id),
  FOREIGN KEY (organization_id, workspace_id, task_id) REFERENCES tasks(organization_id, workspace_id, id)
);
CREATE TRIGGER report_ai_policies_append_only BEFORE UPDATE OR DELETE ON report_ai_policies
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
CREATE TRIGGER report_analysis_runs_append_only BEFORE UPDATE OR DELETE ON report_analysis_runs
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
CREATE TRIGGER report_analysis_items_append_only BEFORE UPDATE OR DELETE ON report_analysis_items
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
CREATE TRIGGER report_analysis_decisions_append_only BEFORE UPDATE OR DELETE ON report_analysis_decisions
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
