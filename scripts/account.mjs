import { createHash, randomUUID } from "node:crypto";
import { stdin, stdout } from "node:process";
import { parseArgs } from "node:util";
import bcrypt from "bcryptjs";
import pg from "pg";

const usage = `账号管理（只输出 ID，不输出口令）
  node scripts/account.mjs bootstrap --email EMAIL --name NAME --organization ORGANIZATION_NAME
  node scripts/account.mjs member --email EMAIL --name NAME --organization ORGANIZATION_ID --role member
  node scripts/account.mjs member --email EMAIL --name NAME --organization ORGANIZATION_ID --role editor|viewer --workspace WORKSPACE_ID
  node scripts/account.mjs reset-password --email EMAIL
必需环境：DATABASE_URL。新账号与重置口令通过 ACCOUNT_PASSWORD 或安全终端输入。
口令 12 字符以上、UTF-8 最多 72 字节。已有账号添加成员时不读取或修改口令及姓名。
member 角色只加入组织；editor/viewer 必须明确指定同一组织内的工作空间。
密码重置将撤销该账号全部会话。`;

async function passwordInput() {
  if (process.env.ACCOUNT_PASSWORD !== undefined) {
    const password = process.env.ACCOUNT_PASSWORD;
    delete process.env.ACCOUNT_PASSWORD;
    return validatePassword(password);
  }
  if (!stdin.isTTY || !stdout.isTTY || typeof stdin.setRawMode !== "function")
    throw new Error(
      "非交互环境须通过 ACCOUNT_PASSWORD 传入口令，禁止通过命令参数传入口令。",
    );
  stdout.write("请输入口令（不回显）：");
  return new Promise((resolve, reject) => {
    let password = "";
    const previousRaw = stdin.isRaw;
    const finish = (error) => {
      stdin.off("data", onData);
      stdin.setRawMode(previousRaw);
      stdin.pause();
      stdout.write("\n");
      if (error) reject(error);
      else {
        try {
          resolve(validatePassword(password));
        } catch (cause) {
          reject(cause);
        }
      }
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\u0003") {
          finish(new Error("已取消。"));
          return;
        }
        if (char === "\r" || char === "\n") {
          finish();
          return;
        }
        if (char === "\u007f" || char === "\b")
          password = password.slice(0, -1);
        else if (char >= " ") password += char;
        if (Buffer.byteLength(password, "utf8") > 1024) {
          finish(new Error("口令过长。"));
          return;
        }
      }
    };
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}
function validatePassword(password) {
  if ([...password].length < 12 || Buffer.byteLength(password, "utf8") > 72)
    throw new Error("口令至少 12 个字符，UTF-8 编码不超过 72 字节。");
  return password;
}
function text(value, name) {
  if (!value?.trim() || value.trim().length > 120)
    throw new Error(`${name}须为 1–120 个字符。`);
  return value.trim();
}
function uuid(value, name) {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      value ?? "",
    )
  )
    throw new Error(`${name}须为 UUID。`);
  return value;
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      email: { type: "string" },
      name: { type: "string" },
      organization: { type: "string" },
      role: { type: "string" },
      workspace: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    stdout.write(`${usage}\n`);
    return;
  }
  if (
    positionals.length !== 1 ||
    !["bootstrap", "member", "reset-password"].includes(positionals[0])
  )
    throw new Error(
      "请选择 bootstrap、member 或 reset-password 操作；使用 --help 查看契约。",
    );
  const operation = positionals[0];
  const email = values.email?.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new Error("请输入有效邮箱。");
  if (!process.env.DATABASE_URL?.trim())
    throw new Error("必须显式设置 DATABASE_URL，不会使用默认或示例数据库。");
  const allowed =
    operation === "bootstrap"
      ? ["email", "name", "organization"]
      : operation === "member"
        ? ["email", "name", "organization", "role", "workspace"]
        : ["email"];
  if (Object.keys(values).some((key) => !allowed.includes(key)))
    throw new Error("该操作含有不支持的参数；使用 --help 查看契约。");
  const role = values.role ?? "member";
  if (operation === "member" && !["member", "editor", "viewer"].includes(role))
    throw new Error("role 仅支持 member、editor 或 viewer。");
  if (
    operation === "member" &&
    ((role === "member" && values.workspace) ||
      (role !== "member" && !values.workspace))
  )
    throw new Error(
      "member 不接受 workspace；editor/viewer 必须指定 workspace。",
    );
  const organizationId =
    operation === "bootstrap"
      ? randomUUID()
      : operation === "member"
        ? uuid(values.organization, "organization")
        : undefined;
  const workspaceId = values.workspace
    ? uuid(values.workspace, "workspace")
    : undefined;
  const db = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
  });
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(
      "SELECT id FROM app_users WHERE email=$1 FOR UPDATE",
      [email],
    );
    let userId = existing.rows[0]?.id;
    if (operation === "reset-password") {
      if (!userId) throw new Error("账号不存在。");
      const hash = await bcrypt.hash(await passwordInput(), 12);
      await client.query("UPDATE app_users SET password_hash=$1 WHERE id=$2", [
        hash,
        userId,
      ]);
      await client.query(
        "UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1",
        [userId],
      );
      await client.query("DELETE FROM auth_login_limits WHERE key=$1", [
        createHash("sha256").update(email).digest("hex"),
      ]);
    } else {
      if (operation === "bootstrap") {
        if (userId)
          throw new Error(
            "该邮箱已有账号；bootstrap 不会更改已有账号权限或口令。",
          );
        await client.query("INSERT INTO organizations(id,name) VALUES($1,$2)", [
          organizationId,
          text(values.organization, "organization"),
        ]);
      } else {
        const org = await client.query(
          "SELECT id FROM organizations WHERE id=$1 FOR KEY SHARE",
          [organizationId],
        );
        if (!org.rowCount) throw new Error("组织不存在。");
        if (workspaceId) {
          const workspace = await client.query(
            "SELECT id FROM workspaces WHERE organization_id=$1 AND id=$2 AND deleted_at IS NULL FOR KEY SHARE",
            [organizationId, workspaceId],
          );
          if (!workspace.rowCount)
            throw new Error("工作空间不存在，或不属于指定组织。");
        }
      }
      if (!userId) {
        const name = text(values.name, "name");
        const hash = await bcrypt.hash(await passwordInput(), 12);
        userId = randomUUID();
        await client.query(
          "INSERT INTO app_users(id,email,name,password_hash) VALUES($1,$2,$3,$4)",
          [userId, email, name, hash],
        );
      }
      const member = await client.query(
        "SELECT role FROM org_members WHERE organization_id=$1 AND user_id=$2",
        [organizationId, userId],
      );
      if (!member.rowCount)
        await client.query(
          "INSERT INTO org_members(organization_id,user_id,role) VALUES($1,$2,$3)",
          [
            organizationId,
            userId,
            operation === "bootstrap" ? "admin" : "member",
          ],
        );
      if (workspaceId) {
        // Explicitly target this workspace; never change other grants or org roles.
        await client.query(
          `INSERT INTO workspace_members(organization_id,workspace_id,user_id,role) VALUES($1,$2,$3,$4)
          ON CONFLICT(organization_id,workspace_id,user_id) DO UPDATE SET role=EXCLUDED.role`,
          [organizationId, workspaceId, userId, role],
        );
      }
    }
    await client.query("COMMIT");
    stdout.write(
      `${JSON.stringify({ userId, ...(organizationId ? { organizationId } : {}), ...(workspaceId ? { workspaceId } : {}) })}\n`,
    );
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await db.end();
  }
}
main().catch((error) => {
  // PostgreSQL details may contain user data. Only controlled messages are shown.
  const message =
    error && !error.code && error.message
      ? error.message
      : "账号操作失败；请检查数据库连接、迁移和参数。";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
