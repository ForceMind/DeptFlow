import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { transaction } from "../db";
import { HttpError, readJson } from "../http";
import { planWeek, readPlanItems } from "./plans";
import { orgRole, workspaceAccess } from "./service";
import { validId } from "./validation";

const publish = z.object({ draftToken: z.string().regex(/^[a-f0-9]{64}$/) }).strict();

export async function planVersions(request: Request, actor: string, org: string, path: string[]) {
  const workspace = path[1];
  const id = path[3];
  if (path.length > 4 || !validId(workspace) || (id && !validId(id)))
    throw new HttpError(404, "未找到资源。");
  const write = request.method === "POST";
  if (request.method !== "GET" && (!write || id)) throw new HttpError(405, "此资源不支持该操作。");
  const input = write ? publish.parse(await readJson(request)) : null;
  const scope = [org, workspace, planWeek(request)];
  const filter = "organization_id=$1 AND workspace_id=$2 AND week_start=$3";
  return transaction(async (db) => {
    const role = await orgRole(db, org, actor);
    await workspaceAccess(db, org, workspace, actor, role, write);
    if (write && role !== "admin") throw new HttpError(403, "仅组织管理员可发布周计划。");
    if (id) {
      const result = await db.query(
        `SELECT id,version,created_at AS "createdAt",items FROM plan_versions WHERE ${filter} AND id=$4`,
        [...scope, id],
      );
      if (!result.rowCount) throw new HttpError(404, "未找到发布版本。");
      return result.rows[0];
    }
    const versions = await db.query<{ id: string; version: number; createdAt: Date; draft_token: string }>(
      `SELECT id,version,created_at AS "createdAt",draft_token FROM plan_versions WHERE ${filter} ORDER BY version DESC`,
      scope,
    );
    const current = versions.rows[0];
    const items = role === "admin" ? await readPlanItems(db, scope) : [];
    const encoded = JSON.stringify(items);
    const draftToken = items.length ? createHash("sha256").update(encoded).digest("hex") : null;
    if (!input) return {
      items: versions.rows.map(({ id, version, createdAt }) => ({ id, version, createdAt })),
      canPublish: role === "admin",
      draftToken: draftToken === current?.draft_token ? null : draftToken,
    };
    if (!draftToken || input.draftToken !== draftToken)
      throw new HttpError(409, "计划草稿已变化，请刷新核对后发布。");
    if (current?.draft_token === draftToken)
      throw new HttpError(409, "该计划已经发布，草稿暂无新变化。");
    return (await db.query(
      `INSERT INTO plan_versions(id,organization_id,workspace_id,week_start,version,draft_token,items,created_by)
      VALUES($4,$1,$2,$3,$5,$6,$7,$8) RETURNING id,version,created_at AS "createdAt",items`,
      [...scope, randomUUID(), (current?.version ?? 0) + 1, draftToken, encoded, actor],
    )).rows[0];
  });
}
