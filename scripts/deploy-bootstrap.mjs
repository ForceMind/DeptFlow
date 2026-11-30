import { spawn } from "node:child_process";
import pg from "pg";

const decode = (key) => Buffer.from(process.env[key] || "", "base64").toString("utf8");
const email = decode("ADMIN_EMAIL_B64");
const name = decode("ADMIN_NAME_B64");
const organization = decode("ORGANIZATION_NAME_B64");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 8000 });
try {
  await client.connect();
  await client.query("SELECT pg_advisory_lock(142801, 2)");
  const existing = await client.query(`SELECT u.id, EXISTS (
    SELECT 1 FROM org_members m JOIN organizations o ON o.id=m.organization_id
    WHERE m.user_id=u.id AND m.role='admin' AND o.name=$2
  ) AS expected_admin FROM app_users u WHERE u.email=$1`, [email, organization]);
  if (existing.rows[0]?.expected_admin) {
    console.log("首管理员已存在；跳过初始化，未读取或修改口令。");
  } else {
    if (existing.rowCount) throw new Error("配置邮箱已存在但不是目标组织管理员；已停止，未修改任何账号。");
    const org = await client.query("SELECT 1 FROM organizations WHERE name=$1", [organization]);
    if (org.rowCount) throw new Error("同名组织已存在；已停止，避免重复组织，请受控核对恢复状态。");
    const status = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["scripts/account.mjs", "bootstrap", "--email", email, "--name", name, "--organization", organization], { stdio: "inherit", env: process.env });
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
    if (status !== 0) process.exitCode = status;
  }
} catch (error) {
  console.error(error.code ? "首管理员检查失败；请核对数据库连接和迁移。" : error.message);
  process.exitCode = 1;
} finally { await client.end(); }
