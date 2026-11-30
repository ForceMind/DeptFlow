import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import pg from "pg";

const migration = spawnSync(process.execPath, ["scripts/migrate.mjs"], { stdio: "inherit", env: process.env });
if (migration.status !== 0) process.exit(migration.status || 1);
const client = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL, connectionTimeoutMillis: 8000 });
try {
  await client.connect();
  await client.query(await readFile(new URL("../db/runtime-grants.sql", import.meta.url), "utf8"));
  console.log("运行角色授权已同步。");
} catch {
  console.error("运行角色授权失败；应用未启动，请核对迁移与角色。");
  process.exitCode = 1;
} finally { await client.end(); }
