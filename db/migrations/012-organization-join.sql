CREATE TABLE organization_join_links (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  token_hash char(64) NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  revoked_by uuid REFERENCES app_users(id),
  revoked_at timestamptz,
  submission_window timestamptz NOT NULL DEFAULT now(),
  submission_count integer NOT NULL DEFAULT 0 CHECK (submission_count BETWEEN 0 AND 60),
  PRIMARY KEY (organization_id, id),
  CHECK ((revoked_by IS NULL) = (revoked_at IS NULL))
);

CREATE TABLE organization_join_applications (
  organization_id uuid NOT NULL,
  id uuid NOT NULL,
  link_id uuid NOT NULL,
  user_id uuid REFERENCES app_users(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  email text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  receipt_hash char(64) NOT NULL UNIQUE,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by uuid REFERENCES app_users(id),
  decided_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, link_id) REFERENCES organization_join_links(organization_id, id) ON DELETE CASCADE,
  CHECK ((status = 'pending') = (decided_by IS NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL))
);

CREATE UNIQUE INDEX organization_join_one_pending_account
  ON organization_join_applications(organization_id, user_id) WHERE status = 'pending' AND user_id IS NOT NULL;
CREATE UNIQUE INDEX organization_join_one_pending_email
  ON organization_join_applications(organization_id, email) WHERE status = 'pending' AND user_id IS NULL;
CREATE INDEX organization_join_review_queue
  ON organization_join_applications(organization_id, status, submitted_at DESC, id DESC);
