DROP INDEX organization_join_one_pending_email;
CREATE UNIQUE INDEX organization_join_one_open_email
  ON organization_join_applications(organization_id, email)
  WHERE status IN ('pending', 'approved') AND user_id IS NULL;

CREATE TABLE organization_join_activations (
  organization_id uuid NOT NULL,
  application_id uuid NOT NULL,
  token_hash char(64) PRIMARY KEY,
  issued_by uuid NOT NULL REFERENCES app_users(id),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at),
  retired_at timestamptz,
  activated_user_id uuid REFERENCES app_users(id),
  attempt_window timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 6),
  FOREIGN KEY (organization_id, application_id)
    REFERENCES organization_join_applications(organization_id, id) ON DELETE CASCADE,
  CHECK (activated_user_id IS NULL OR retired_at IS NOT NULL)
);

CREATE UNIQUE INDEX organization_join_one_live_activation
  ON organization_join_activations(organization_id, application_id) WHERE retired_at IS NULL;
CREATE UNIQUE INDEX organization_join_one_used_activation
  ON organization_join_activations(organization_id, application_id) WHERE activated_user_id IS NOT NULL;
