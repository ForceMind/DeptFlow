import { randomUUID } from "node:crypto";
import { z } from "zod";
import { transaction } from "../db";
import { HttpError, readJson } from "../http";
import { orgRole, workspaceAccess } from "./service";
import { validId } from "./validation";

const submission = z.object({
  description: z.string().trim().min(1).max(6000),
  evidence: z.string().trim().min(1).max(2000),
}).strict();
const review = z.object({
  decision: z.enum(["accepted", "returned"]),
  note: z.string().trim().max(2000),
}).strict().refine(({ decision, note }) => decision !== "returned" || note.length > 0);

export async function deliveries(request: Request, actor: string, org: string, path: string[]) {
  const [, workspace, , project, , task, , id] = path;
  if (path.length > 8 || ![workspace, project, task].every(validId) || (id && !validId(id)))
    throw new HttpError(404, "未找到资源。");
  const method = request.method;
  if (id ? method !== "PATCH" : !["GET","POST"].includes(method))
    throw new HttpError(405, "此资源不支持该操作。");
  const raw = method === "GET" ? null : await readJson(request);
  const submitted = method === "POST" ? submission.parse(raw) : null;
  const reviewed = method === "PATCH" ? review.parse(raw) : null;
  return transaction(async (db) => {
    const role = await orgRole(db, org, actor);
    const { access } = await workspaceAccess(db, org, workspace, actor, role, method !== "GET");
    const scope = [org, workspace, task];
    const target = await db.query(
      `SELECT t.id FROM tasks t JOIN projects p ON (p.organization_id,p.workspace_id,p.id)=(t.organization_id,t.workspace_id,t.project_id)
      WHERE t.organization_id=$1 AND t.workspace_id=$2 AND t.id=$3 AND t.project_id=$4 AND t.deleted_at IS NULL AND p.deleted_at IS NULL`,
      [...scope, project],
    );
    if (!target.rowCount) throw new HttpError(404, "未找到任务。");
    const result = await db.query<{ id: string; version: number; decision: "accepted" | "returned" | null }>(
      `SELECT d.id,d.version,d.description,d.evidence,author.name AS "submittedBy",d.created_at AS "createdAt",
          r.decision,r.note,reviewer.name AS "reviewedBy",r.reviewed_at AS "reviewedAt"
       FROM task_deliveries d JOIN app_users author ON author.id=d.submitted_by
       LEFT JOIN delivery_reviews r ON r.delivery_id=d.id LEFT JOIN app_users reviewer ON reviewer.id=r.reviewed_by
       WHERE d.organization_id=$1 AND d.workspace_id=$2 AND d.task_id=$3 ORDER BY d.version DESC`,
      scope,
    );
    const latest = result.rows[0];
    const canSubmit = access !== "viewer" && (!latest || latest.decision === "returned");
    if (method === "GET") return { items: result.rows, canSubmit, canReview: role === "admin" };
    if (submitted) {
      if (access === "viewer") throw new HttpError(403, "当前空间为只读。");
      if (!canSubmit) throw new HttpError(409, "已有待审核或已验收的交付。");
      return (await db.query(
        `INSERT INTO task_deliveries(id,organization_id,workspace_id,task_id,version,description,evidence,submitted_by)
        VALUES($4,$1,$2,$3,$5,$6,$7,$8) RETURNING id,version`,
        [...scope, randomUUID(), (latest?.version ?? 0) + 1, submitted.description, submitted.evidence, actor],
      )).rows[0];
    }
    if (role !== "admin") throw new HttpError(403, "仅组织管理员可审核交付。");
    if (!result.rows.some((row) => row.id === id)) throw new HttpError(404, "未找到交付记录。");
    if (latest.id !== id || latest.decision) throw new HttpError(409, "该次交付已经处理。");
    await db.query(
      `INSERT INTO delivery_reviews(organization_id,workspace_id,task_id,delivery_id,decision,note,reviewed_by)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [...scope, id, reviewed!.decision, reviewed!.note, actor],
    );
    return { id, decision: reviewed!.decision };
  });
}
