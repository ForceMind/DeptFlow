CREATE TABLE report_revisions (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  week_start date NOT NULL CHECK (extract(isodow FROM week_start) = 1),
  author_id uuid NOT NULL REFERENCES app_users(id),
  author_name text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 6000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, workspace_id, week_start, author_id, version),
  UNIQUE (organization_id, workspace_id, week_start, id),
  FOREIGN KEY (organization_id, workspace_id) REFERENCES workspaces(organization_id, id)
);
CREATE TABLE report_reviews (
  report_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  week_start date NOT NULL,
  decision text NOT NULL CHECK (decision IN ('accepted','returned')),
  note text NOT NULL CHECK (length(note) <= 2000 AND (decision = 'accepted' OR length(btrim(note)) > 0)),
  reviewed_by uuid NOT NULL REFERENCES app_users(id),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, workspace_id, week_start, report_id)
    REFERENCES report_revisions(organization_id, workspace_id, week_start, id)
);
CREATE TABLE report_summaries (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  week_start date NOT NULL CHECK (extract(isodow FROM week_start) = 1),
  version integer NOT NULL CHECK (version > 0),
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 6000),
  created_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, workspace_id, week_start, version),
  UNIQUE (organization_id, workspace_id, week_start, id),
  FOREIGN KEY (organization_id, workspace_id) REFERENCES workspaces(organization_id, id)
);
CREATE TABLE report_summary_sources (
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  week_start date NOT NULL,
  summary_id uuid NOT NULL,
  report_id uuid NOT NULL,
  PRIMARY KEY (summary_id, report_id),
  FOREIGN KEY (organization_id, workspace_id, week_start, summary_id)
    REFERENCES report_summaries(organization_id, workspace_id, week_start, id),
  FOREIGN KEY (organization_id, workspace_id, week_start, report_id)
    REFERENCES report_revisions(organization_id, workspace_id, week_start, id)
);
CREATE TRIGGER report_revisions_append_only BEFORE UPDATE OR DELETE ON report_revisions
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
CREATE TRIGGER report_reviews_append_only BEFORE UPDATE OR DELETE ON report_reviews
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
CREATE TRIGGER report_summaries_append_only BEFORE UPDATE OR DELETE ON report_summaries
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
CREATE TRIGGER report_summary_sources_append_only BEFORE UPDATE OR DELETE ON report_summary_sources
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
