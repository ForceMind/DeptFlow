import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { PoolClient } from "pg";
import { transaction } from "../db";
import { HttpError, readJson } from "../http";
import { orgRole, workspaceAccess } from "./service";
import { validId } from "./validation";

const createMember = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    name: z.string().trim().min(1).max(120),
    password: z
      .string()
      .refine(
        (value) =>
          [...value].length >= 12 && Buffer.byteLength(value, "utf8") <= 72,
        "初始口令至少 12 个字符，UTF-8 最多 72 字节。",
      ),
  })
  .strict();
const workspaceRole = z.enum(["editor", "viewer"]);
const grantInput = z
  .object({
    workspaceId: z.string().uuid(),
    role: workspaceRole.nullable(),
    previousRole: workspaceRole.nullable(),
  })
  .strict();

async function roster(db: PoolClient, organizationId: string) {
  const result = await db.query(
    `SELECT u.id, u.email, u.name, om.role, COALESCE((
      SELECT jsonb_agg(jsonb_build_object('workspaceId', w.id, 'role', wm.role) ORDER BY w.name,w.id)
      FROM workspace_members wm JOIN workspaces w ON (w.organization_id,w.id)=(wm.organization_id,wm.workspace_id)
      WHERE wm.organization_id=om.organization_id AND wm.user_id=om.user_id AND w.deleted_at IS NULL
    ),'[]'::jsonb) AS grants
    FROM org_members om JOIN app_users u ON u.id=om.user_id WHERE om.organization_id=$1 ORDER BY u.name,u.id`,
    [organizationId],
  );
  const workspaces = await db.query(
    "SELECT id,name FROM workspaces WHERE organization_id=$1 AND deleted_at IS NULL ORDER BY name,id",
    [organizationId],
  );
  return { items: result.rows, workspaces: workspaces.rows };
}

export async function members(
  request: Request,
  actor: string,
  org: string,
  path: string[],
) {
  const target = path[1];
  const method = request.method;
  if (path.length > 2 || (target && !validId(target)))
    throw new HttpError(404, "未找到资源");
  if (
    target
      ? !["PATCH", "DELETE"].includes(method)
      : !["GET", "POST"].includes(method)
  )
    throw new HttpError(405, "此资源不支持该操作");
  const raw =
    method === "POST" || method === "PATCH" ? await readJson(request) : null;

  return transaction(async (db) => {
    if ((await orgRole(db, org, actor)) !== "admin")
      throw new HttpError(403, "仅组织管理员可维护成员。");
    if (method === "GET") return roster(db, org);
    async function audit(
      user: string,
      action: string,
      workspace: string | null = null,
      before: string | null = null,
      after: string | null = null,
    ) {
      await db.query(
        "INSERT INTO member_audit(id,organization_id,actor_id,user_id,workspace_id,action,before_role,after_role) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [randomUUID(), org, actor, user, workspace, action, before, after],
      );
    }
    if (!target) {
      const input = createMember.safeParse(raw);
      if (!input.success)
        throw new HttpError(400, input.error.issues[0].message);
      const { email, name, password } = input.data;
      const user = randomUUID();
      const hash = await bcrypt.hash(password, 12);
      const created = await db.query(
        "INSERT INTO app_users(id,email,name,password_hash) VALUES($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING",
        [user, email, name, hash],
      );
      if (!created.rowCount)
        throw new HttpError(409, "无法使用该邮箱创建成员，请联系账号管理员。");
      await db.query(
        "INSERT INTO org_members(organization_id,user_id) VALUES($1,$2)",
        [org, user],
      );
      await audit(user, "add");
      return { id: user, email, name, role: "member", grants: [] };
    }

    const member = await db.query<{ role: string }>(
      "SELECT role FROM org_members WHERE organization_id=$1 AND user_id=$2 FOR UPDATE",
      [org, target],
    );
    if (!member.rowCount) throw new HttpError(404, "未找到成员。");
    if (member.rows[0].role === "admin")
      throw new HttpError(403, "组织管理员权限需由账号管理员维护。");
    if (method === "DELETE") {
      await db.query(
        "DELETE FROM workspace_members WHERE organization_id=$1 AND user_id=$2",
        [org, target],
      );
      await db.query(
        "DELETE FROM org_members WHERE organization_id=$1 AND user_id=$2",
        [org, target],
      );
      await audit(target, "remove");
      return { removed: true };
    }

    const { workspaceId, role, previousRole } = grantInput.parse(raw);
    await workspaceAccess(db, org, workspaceId, actor, "admin", true);
    const args = [org, workspaceId, target];
    const current = await db.query<{ role: string }>(
      "SELECT role FROM workspace_members WHERE organization_id=$1 AND workspace_id=$2 AND user_id=$3 FOR UPDATE",
      args,
    );
    if ((current.rows[0]?.role ?? null) !== previousRole)
      throw new HttpError(409, "授权已改变，请刷新后核对。");
    if (previousRole !== role) {
      if (role) {
        await db.query(
          `INSERT INTO workspace_members(organization_id,workspace_id,user_id,role)
          VALUES($1,$2,$3,$4) ON CONFLICT(organization_id,workspace_id,user_id) DO UPDATE SET role=EXCLUDED.role`,
          [...args, role],
        );
      } else {
        await db.query(
          "DELETE FROM workspace_members WHERE organization_id=$1 AND workspace_id=$2 AND user_id=$3",
          args,
        );
      }
      await audit(
        target,
        role ? "grant" : "revoke",
        workspaceId,
        previousRole,
        role,
      );
    }
    return { workspaceId, role };
  });
}
