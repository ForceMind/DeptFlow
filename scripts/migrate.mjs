import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import pg from "pg";

const directory = new URL("../db/migrations/", import.meta.url);
const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
if (!url) throw new Error("请设置 MIGRATION_DATABASE_URL 或 DATABASE_URL。");
const client = new pg.Client({
  connectionString: url,
  connectionTimeoutMillis: 8000,
});
try {
  await client.connect();
  // Serialize deployments across app instances before checking migration history.
  await client.query("SELECT pg_advisory_lock(142801, 1)");
  await client.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const files = (await readdir(directory))
    .filter((name) => /^\d+[-_][\w-]+\.sql$/.test(name))
    .sort();
  if (!files.length) throw new Error("未找到迁移文件。");
  const history = await client.query(
    "SELECT name, checksum FROM schema_migrations ORDER BY name",
  );
  if (history.rows.some((row, index) => row.name !== files[index]))
    throw new Error("数据库迁移历史与代码不一致。");
  for (const [index, name] of files.entries()) {
    const sql = (await readFile(new URL(name, directory), "utf8")).replace(
      /\r\n/g,
      "\n",
    );
    const checksum = createHash("sha256").update(sql).digest("hex");
    if (history.rows[index]) {
      if (history.rows[index].checksum !== checksum)
        throw new Error("已执行迁移的内容发生变化：" + name);
      continue;
    }
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations(name,checksum) VALUES ($1,$2)",
        [name, checksum],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    console.log("已执行", name);
  }
  console.log("迁移已同步，共", files.length, "项。");
} finally {
  await client.end();
}
