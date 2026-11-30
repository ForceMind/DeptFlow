ALTER TABLE org_members ALTER COLUMN role SET DEFAULT 'member';

CREATE TABLE member_audit (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  actor_id uuid NOT NULL REFERENCES app_users(id),
  user_id uuid NOT NULL REFERENCES app_users(id),
  workspace_id uuid,
  action text NOT NULL CHECK (action IN ('add', 'remove', 'grant', 'revoke')),
  before_role text CHECK (before_role IN ('viewer', 'editor')),
  after_role text CHECK (after_role IN ('viewer', 'editor')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, workspace_id) REFERENCES workspaces(organization_id, id)
);
CREATE INDEX member_audit_org_time ON member_audit(organization_id, created_at, id);
CREATE TRIGGER member_audit_append_only BEFORE UPDATE OR DELETE ON member_audit
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();

CREATE TABLE milestones (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 10000),
  due_on date NOT NULL CHECK (due_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  status text NOT NULL DEFAULT '待开始' CHECK (status IN ('待开始', '进行中', '已完成')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL REFERENCES app_users(id),
  updated_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  FOREIGN KEY (organization_id, workspace_id, project_id) REFERENCES projects(organization_id, workspace_id, id)
);
CREATE INDEX milestones_live_project ON milestones(organization_id, workspace_id, project_id, due_on, id)
  WHERE deleted_at IS NULL;

ALTER TABLE work_audit DROP CONSTRAINT work_audit_entity_type_check;
ALTER TABLE work_audit ADD CHECK (entity_type IN ('workspace', 'project', 'task', 'milestone'));
