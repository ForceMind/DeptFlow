-- Run as the migration owner in the application database after creating the deptflow_app LOGIN role.
GRANT USAGE ON SCHEMA public TO deptflow_app;
GRANT SELECT ON organizations, app_users, org_members, workspace_members TO deptflow_app;
GRANT UPDATE (id), INSERT (id, email, name, password_hash) ON app_users TO deptflow_app;
GRANT UPDATE (user_id), INSERT (organization_id, user_id), DELETE ON org_members TO deptflow_app;
GRANT UPDATE (user_id, role), INSERT, DELETE ON workspace_members TO deptflow_app;
GRANT SELECT, INSERT, UPDATE ON workspaces, projects, tasks, milestones, weekly_plan_items,
  auth_sessions, auth_login_limits, auth_login_source_limits TO deptflow_app;
GRANT INSERT ON work_audit, member_audit TO deptflow_app;
GRANT SELECT, INSERT ON plan_versions, task_deliveries, delivery_reviews TO deptflow_app;
GRANT SELECT, INSERT ON report_revisions, report_reviews, report_summaries, report_summary_sources TO deptflow_app;
GRANT SELECT, INSERT ON report_import_batches TO deptflow_app;
GRANT SELECT, INSERT ON report_ai_policies, report_analysis_runs, report_analysis_items, report_analysis_decisions TO deptflow_app;
GRANT SELECT, INSERT ON organization_ai_settings TO deptflow_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON organization_ai_secrets TO deptflow_app;
GRANT SELECT, INSERT, UPDATE ON organization_ai_profiles, organization_ai_assignments TO deptflow_app;
GRANT INSERT ON organization_ai_profile_audit TO deptflow_app;
GRANT SELECT, INSERT ON organization_join_links, organization_join_applications TO deptflow_app;
GRANT UPDATE (revoked_by, revoked_at, submission_window, submission_count) ON organization_join_links TO deptflow_app;
GRANT UPDATE (status, decided_by, decided_at, revision) ON organization_join_applications TO deptflow_app;
GRANT SELECT, INSERT ON organization_join_activations TO deptflow_app;
GRANT UPDATE (retired_at, activated_user_id, attempt_window, attempts) ON organization_join_activations TO deptflow_app;
