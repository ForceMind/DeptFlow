CREATE TABLE plan_versions (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  week_start date NOT NULL CHECK (extract(isodow FROM week_start) = 1),
  version integer NOT NULL CHECK (version > 0),
  draft_token text NOT NULL,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) > 0),
  created_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, workspace_id, week_start, version),
  FOREIGN KEY (organization_id, workspace_id) REFERENCES workspaces(organization_id, id)
);

CREATE TABLE task_deliveries (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 6000),
  evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 1 AND 2000),
  submitted_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, workspace_id, task_id, version),
  UNIQUE (organization_id, workspace_id, task_id, id),
  FOREIGN KEY (organization_id, workspace_id, task_id) REFERENCES tasks(organization_id, workspace_id, id)
);

CREATE TABLE delivery_reviews (
  delivery_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('accepted','returned')),
  note text NOT NULL CHECK (length(note) <= 2000 AND (decision = 'accepted' OR length(btrim(note)) > 0)),
  reviewed_by uuid NOT NULL REFERENCES app_users(id),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, workspace_id, task_id, delivery_id)
    REFERENCES task_deliveries(organization_id, workspace_id, task_id, id)
);

CREATE TRIGGER plan_versions_append_only BEFORE UPDATE OR DELETE ON plan_versions
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
CREATE TRIGGER task_deliveries_append_only BEFORE UPDATE OR DELETE ON task_deliveries
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
CREATE TRIGGER delivery_reviews_append_only BEFORE UPDATE OR DELETE ON delivery_reviews
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
