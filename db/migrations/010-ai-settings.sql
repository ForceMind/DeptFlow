-- Each saved revision also records the administrator and time. No plaintext key is stored.
CREATE TABLE organization_ai_settings (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  revision integer NOT NULL CHECK (revision > 0),
  base_url text NOT NULL CHECK (length(base_url) BETWEEN 1 AND 2048),
  model text NOT NULL CHECK (length(btrim(model)) BETWEEN 1 AND 200),
  key_configured boolean NOT NULL,
  key_action text NOT NULL CHECK (key_action IN ('keep','replace','clear')),
  changed_by uuid NOT NULL REFERENCES app_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, revision)
);
CREATE TRIGGER organization_ai_settings_append_only BEFORE UPDATE OR DELETE ON organization_ai_settings
  FOR EACH ROW EXECUTE FUNCTION deny_work_audit_change();
-- Only the currently active secret is retained. Replacement/clear do not retain old ciphertext.
CREATE TABLE organization_ai_secrets (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  key_ciphertext text NOT NULL
);
ALTER TABLE report_ai_policies ADD COLUMN settings_fingerprint text;
ALTER TABLE report_ai_policies DROP CONSTRAINT report_ai_policies_provider_check;
ALTER TABLE report_analysis_runs DROP CONSTRAINT report_analysis_runs_provider_check;
ALTER TABLE report_ai_policies ADD CONSTRAINT report_ai_policies_provider_check
  CHECK (provider LIKE 'https://%' AND length(provider) <= 2080);
ALTER TABLE report_analysis_runs ADD CONSTRAINT report_analysis_runs_provider_check
  CHECK (provider LIKE 'https://%' AND length(provider) <= 2080);
