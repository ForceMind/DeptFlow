// CI verification using the application's actual runtime environment.
import assert from "node:assert/strict";
import pg from "pg";

assert.equal(process.env.MIGRATION_DATABASE_URL, undefined);
assert.equal(process.env.POSTGRES_PASSWORD, undefined);
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 8000 });
try {
  await client.connect();
  const { rows: [role] } = await client.query(`SELECT current_user AS name,
    has_database_privilege(current_database(),'CREATE') AS create_database_objects,
    has_schema_privilege('public','CREATE') AS create_schema_objects,
    has_column_privilege('app_users','password_hash','UPDATE') AS change_password,
    has_table_privilege('schema_migrations','UPDATE') AS change_migration_history,
    (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser`);
  assert.equal(role.name, "deptflow_app");
  for (const [key, value] of Object.entries(role)) if (key !== "name") assert.equal(value, false, key);
  const { rows: [ownership] } = await client.query(`SELECT count(*)::int AS owned
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)`);
  assert.equal(ownership.owned, 0);
  for (const sql of [
    "CREATE TABLE public.deptflow_forbidden_probe (id integer)",
    "UPDATE app_users SET password_hash=password_hash WHERE false",
  ]) {
    await client.query("BEGIN");
    try {
      await assert.rejects(client.query(sql), (error) => error.code === "42501");
    } finally { await client.query("ROLLBACK"); }
  }
  console.log("Runtime database privileges verified: isolated login, no ownership, schema changes, password writes or migration-history writes.");
} finally { await client.end(); }
