CREATE TABLE organization_ai_profiles (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  base_url text NOT NULL CHECK (length(base_url) BETWEEN 1 AND 2048),
  model_ids text[] NOT NULL CHECK (cardinality(model_ids) BETWEEN 1 AND 100),
  revision integer NOT NULL CHECK (revision > 0),
  destination_revision integer NOT NULL CHECK (destination_revision > 0 AND destination_revision <= revision),
  key_ciphertext text,
  archived_at timestamptz,
  PRIMARY KEY (organization_id,id)
);
CREATE UNIQUE INDEX organization_ai_profiles_active_name
  ON organization_ai_profiles(organization_id,lower(name)) WHERE archived_at IS NULL;

CREATE TABLE organization_ai_assignments (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  feature text NOT NULL CHECK (feature = 'report-extraction'),
  revision integer NOT NULL CHECK (revision > 0),
  source text NOT NULL CHECK (source IN ('profile','legacy','environment','disabled')),
  profile_id uuid,
  model_id text CHECK (length(btrim(model_id)) BETWEEN 1 AND 200),
  PRIMARY KEY (organization_id,feature),
  FOREIGN KEY (organization_id,profile_id) REFERENCES organization_ai_profiles(organization_id,id),
  CHECK (
    (source = 'profile' AND profile_id IS NOT NULL AND model_id IS NOT NULL) OR
    (source IN ('legacy','environment') AND profile_id IS NULL AND model_id IS NOT NULL) OR
    (source = 'disabled' AND profile_id IS NULL AND model_id IS NULL)
  )
);

CREATE TABLE organization_ai_profile_audit (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  actor_id uuid NOT NULL REFERENCES app_users(id),
  action text NOT NULL CHECK (action IN ('create','update','archive','assign')),
  target text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL
);
CREATE TRIGGER organization_ai_profile_audit_append_only BEFORE UPDATE OR DELETE ON organization_ai_profile_audit
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
