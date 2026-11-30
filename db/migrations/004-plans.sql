ALTER TABLE tasks ADD UNIQUE (organization_id, workspace_id, id);

CREATE TABLE weekly_plan_items (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  week_start date NOT NULL CHECK (extract(isodow FROM week_start) = 1),
  planned_on date NOT NULL CHECK (planned_on BETWEEN week_start AND week_start + 6),
  expected_delivery text NOT NULL DEFAULT '' CHECK (length(expected_delivery) <= 10000),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL REFERENCES app_users(id),
  updated_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  FOREIGN KEY (organization_id, workspace_id, task_id) REFERENCES tasks(organization_id, workspace_id, id)
);
CREATE UNIQUE INDEX weekly_plan_active_task ON weekly_plan_items(organization_id, workspace_id, week_start, task_id)
  WHERE deleted_at IS NULL;
CREATE INDEX weekly_plan_task_reference ON weekly_plan_items(organization_id, workspace_id, task_id)
  WHERE deleted_at IS NULL;

ALTER TABLE work_audit DROP CONSTRAINT work_audit_entity_type_check;
ALTER TABLE work_audit ADD CHECK (entity_type IN ('workspace', 'project', 'task', 'milestone', 'plan'));
