import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { transaction } from "../db";
import { HttpError, readJson } from "../http";
import { planWeek } from "./plans";
import { orgRole, workspaceAccess } from "./service";
import { validId } from "./validation";

const importBatch = z.object({
  requestId: z.string().uuid(),
  rows: z.array(z.object({
    email: z.string().trim().toLowerCase().email().max(254),
    body: z.string().max(6000).refine((value) => value.trim().length > 0 && !value.includes("\0")),
  }).strict()).min(1).max(20),
}).strict();

export async function reportImports(request: Request, actor: string, org: string, path: string[]) {
  const workspace = path[1];
  if (path.length !== 3 || !validId(workspace)) throw new HttpError(404, "未找到工作空间。");
  if (request.method !== "POST") throw new HttpError(405, "此资源不支持该操作。");
  const data = importBatch.parse(await readJson(request, 768 * 1024));
  const emails = data.rows.map(({ email }) => email);
  if (new Set(emails).size !== emails.length) throw new HttpError(400, "同一批次不能包含重复邮箱。");
  const digest = createHash("sha256").update(JSON.stringify(data.rows)).digest("hex");
  const scope = [org, workspace, planWeek(request)];

  return transaction(async (db) => {
    const role = await orgRole(db, org, actor);
    await workspaceAccess(db, org, workspace, actor, role, false);
    if (role !== "admin") throw new HttpError(403, "仅组织管理员可批量导入周报。");

    async function replay() {
      const batch = (await db.query<{ id: string; request_digest: string }>(
        `SELECT id,request_digest FROM report_import_batches WHERE organization_id=$1 AND workspace_id=$2
          AND week_start=$3 AND imported_by=$4 AND request_id=$5`,
        [...scope, actor, data.requestId],
      )).rows[0];
      if (!batch) return null;
      if (batch.request_digest !== digest) throw new HttpError(409, "该批次已提交其他内容。");
      const saved = (await db.query<{ id: string; version: number; import_row: number }>(
        "SELECT id,version,import_row FROM report_revisions WHERE import_batch_id=$1 ORDER BY import_row",
        [batch.id],
      )).rows;
      return { items: saved.map(({ id, version, import_row }) => ({ id, version, email: emails[import_row - 1] })), replayed: true };
    }

    const earlier = await replay();
    if (earlier) return earlier;
    // Match membership mutations: lock organization members before the workspace.
    const authors = (await db.query<{ id: string; name: string; email: string; role: string }>(
      `SELECT u.id,u.name,u.email,m.role FROM org_members m JOIN app_users u ON u.id=m.user_id
      WHERE m.organization_id=$1 AND u.email=ANY($2::text[]) ORDER BY u.id FOR SHARE OF m`,
      [org, emails],
    )).rows;
    await workspaceAccess(db, org, workspace, actor, role, true);
    const concurrent = await replay();
    if (concurrent) return concurrent;
    const grants = new Set((await db.query<{ user_id: string }>(
      "SELECT user_id FROM workspace_members WHERE organization_id=$1 AND workspace_id=$2 AND user_id=ANY($3::uuid[])",
      [org, workspace, authors.map(({ id }) => id)],
    )).rows.map(({ user_id }) => user_id));
    const byEmail = new Map(authors.map((author) => [author.email, author]));
    const resolved = data.rows.map((row, index) => {
      const author = byEmail.get(row.email);
      if (!author || (author.role !== "admin" && !grants.has(author.id)))
        throw new HttpError(400, `第 ${index + 1} 条记录的邮箱不属于当前空间成员。`);
      return { author, body: row.body, line: index + 1 };
    });
    const latest = (await db.query<{ author_id: string; version: number; decision: string | null; body: string }>(
      `SELECT DISTINCT ON (r.author_id) r.author_id,r.version,r.body,d.decision
      FROM report_revisions r LEFT JOIN report_reviews d ON d.report_id=r.id
      WHERE r.organization_id=$1 AND r.workspace_id=$2 AND r.week_start=$3 AND r.author_id=ANY($4::uuid[])
      ORDER BY r.author_id,r.version DESC`,
      [...scope, authors.map(({ id }) => id)],
    )).rows;
    const latestByAuthor = new Map(latest.map((row) => [row.author_id, row]));
    for (const row of resolved) {
      const prior = latestByAuthor.get(row.author.id);
      if (prior?.decision === null) throw new HttpError(409, `第 ${row.line} 条记录已有待审原文，请先审核。`);
      if (prior?.decision === "accepted" && prior.body === row.body)
        throw new HttpError(409, `第 ${row.line} 条记录与已审版本相同。`);
    }
    const batch = randomUUID();
    await db.query(
      `INSERT INTO report_import_batches(id,organization_id,workspace_id,week_start,request_id,request_digest,imported_by)
        VALUES($4,$1,$2,$3,$5,$6,$7)`,
      [...scope, batch, data.requestId, digest, actor],
    );
    const items = [];
    for (const { author, body, line } of resolved) {
      const id = randomUUID();
      const version = (latestByAuthor.get(author.id)?.version ?? 0) + 1;
      await db.query(
        `INSERT INTO report_revisions(id,organization_id,workspace_id,week_start,author_id,author_name,version,body,import_batch_id,import_row)
          VALUES($4,$1,$2,$3,$5,$6,$7,$8,$9,$10)`,
        [...scope, id, author.id, author.name, version, body, batch, line],
      );
      items.push({ id, version, email: author.email });
    }
    return { items, replayed: false };
  });
}
