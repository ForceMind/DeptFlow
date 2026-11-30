import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { transaction } from "../db";
import { HttpError, readJson } from "../http";
import { planWeek } from "./plans";
import { orgRole, workspaceAccess } from "./service";
import { validId } from "./validation";

const body = z.string().trim().min(1).max(6000);
const submit = z.object({ body }).strict();
const review = z.object({
  decision: z.enum(["accepted", "returned"]),
  note: z.string().trim().max(2000),
}).strict().refine((input) => input.decision !== "returned" || input.note !== "");
const summarize = z.object({
  body,
  sourceIds: z.array(z.string().uuid()).min(1).max(500),
  managerContribution: z.string().trim().max(4000).default(""),
  confirmationToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
const reportKind = z.enum(["department", "manager"]);

type Revision = {
  id: string;
  authorId: string;
  authorName: string;
  version: number;
  body: string;
  importBatchId: string | null;
  importRow: number | null;
};
type Reviewed = Revision & {
  decision: "accepted" | "returned" | null;
  note: string | null;
  createdAt: Date;
  reviewedAt: Date | null;
};
type Summary = {
  id: string;
  version: number;
  body: string;
  createdAt: Date;
  sources: Revision[];
  kind: "department" | "manager";
  managerContribution: string;
  analysisSnapshot: object[];
};
const historyScope = "organization_id=$1 AND workspace_id=$2 AND week_start=$3";
const revisionFields = `r.id,r.author_id AS "authorId",r.author_name AS "authorName",r.version,r.body,
  r.import_batch_id AS "importBatchId",r.import_row AS "importRow"`;

export async function reports(request: Request, actor: string, org: string, path: string[]) {
  const workspace = path[1];
  const id = path[3];
  if (path.length > 4 || !validId(workspace) || (id && !validId(id)))
    throw new HttpError(404, "未找到资源。");
  const method = request.method;
  if (id ? method !== "PATCH" : !["GET","POST"].includes(method))
    throw new HttpError(405, "此资源不支持该操作。");
  const raw = method === "GET" ? null : await readJson(request);
  const submitted = method === "POST" ? submit.parse(raw) : null;
  const reviewed = method === "PATCH" ? review.parse(raw) : null;
  const scope = [org, workspace, planWeek(request)];

  return transaction(async (db) => {
    const role = await orgRole(db, org, actor);
    const { access } = await workspaceAccess(db, org, workspace, actor, role, method !== "GET");
    if (reviewed && role !== "admin") throw new HttpError(403, "仅组织管理员可审核周报。");
    if (submitted && access === "viewer") throw new HttpError(403, "当前空间为只读。");
    const result = await db.query<Reviewed>(
      `SELECT ${revisionFields},r.created_at AS "createdAt",d.decision,d.note,d.reviewed_at AS "reviewedAt"
      FROM report_revisions r LEFT JOIN report_reviews d ON d.report_id=r.id
      WHERE r.organization_id=$1 AND r.workspace_id=$2 AND r.week_start=$3
        AND ($5 OR r.author_id=$4) ORDER BY r.author_name,r.author_id,r.version DESC`,
      [...scope, actor, role === "admin" && !submitted],
    );
    const latestOwn = result.rows.find((row) => row.authorId === actor);
    const canSubmit = access !== "viewer" && (!latestOwn || latestOwn.decision !== null);
    if (method === "GET")
      return { items: result.rows, userId: actor, canSubmit, canReview: role === "admin" };
    if (submitted) {
      if (!canSubmit) throw new HttpError(409, "当前周报仍在审核中。");
      if (latestOwn?.decision === "accepted" && latestOwn.body === submitted.body)
        throw new HttpError(409, "周报内容与已审核版本一致。");
      return (await db.query(
        `INSERT INTO report_revisions(id,organization_id,workspace_id,week_start,author_id,author_name,version,body)
        SELECT $4,$1,$2,$3,u.id,u.name,$6,$7 FROM app_users u WHERE u.id=$5 RETURNING id,version`,
        [...scope, randomUUID(), actor, (latestOwn?.version ?? 0) + 1, submitted.body],
      )).rows[0];
    }
    const target = result.rows.find((row) => row.id === id);
    if (!target) throw new HttpError(404, "未找到周报版本。");
    if (target.decision || result.rows.find((row) => row.authorId === target.authorId)?.id !== id)
      throw new HttpError(409, "该周报版本已审核或已有新修订。");
    await db.query(
      "INSERT INTO report_reviews(organization_id,workspace_id,week_start,report_id,decision,note,reviewed_by) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [...scope, id, reviewed!.decision, reviewed!.note, actor],
    );
    return { id, decision: reviewed!.decision };
  });
}

export async function reportSummaries(request: Request, actor: string, org: string, path: string[]) {
  const workspace = path[1];
  if (path.length !== 3 || !validId(workspace)) throw new HttpError(404, "未找到资源。");
  if (!["GET","POST"].includes(request.method)) throw new HttpError(405, "此资源不支持该操作。");
  const kind = reportKind.parse(new URL(request.url).searchParams.get("kind") ?? "department");
  const input = request.method === "POST" ? summarize.parse(await readJson(request, 96 * 1024)) : null;
  if (input && kind === "manager" && !input.managerContribution)
    throw new HttpError(400, "负责人个人周报须单独记录本人履责与贡献。");
  if (input && kind === "department" && input.managerContribution)
    throw new HttpError(400, "请在负责人个人周报中记录本人贡献。");
  const scope = [org, workspace, planWeek(request)];
  return transaction(async (db) => {
    const role = await orgRole(db, org, actor);
    await workspaceAccess(db, org, workspace, actor, role, Boolean(input));
    if (role !== "admin") throw new HttpError(403, "仅组织管理员可查看和维护周汇总。");
    const eligible = (await db.query<Revision>(
      `WITH latest AS (
        SELECT DISTINCT ON (author_id) * FROM report_revisions WHERE ${historyScope}
        ORDER BY author_id,version DESC
      ) SELECT ${revisionFields} FROM latest r JOIN report_reviews d ON d.report_id=r.id
      WHERE d.decision='accepted' ORDER BY r.author_name,r.author_id`,
      scope,
    )).rows;
    const sourceIds = eligible.map((report) => report.id);
    const analysisSnapshot = (await db.query<{ items: object[] }>(
      `SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'sourceId',i.report_id,'itemId',i.id,'summary',i.summary,'evidence',i.evidence,
        'promptVersion',r.prompt_version,'model',r.model,'decisionId',d.id,'decisionVersion',d.version,
        'decision',d.decision,'taskId',d.task_id,'taskName',d.task_name,'taskVersion',d.task_version,
        'decidedBy',d.decided_by,'decidedAt',d.created_at
      ) ORDER BY i.report_id,i.ordinal,i.id),'[]'::jsonb) AS items
      FROM report_analysis_items i JOIN report_analysis_runs r ON r.id=i.run_id
      JOIN LATERAL (
        SELECT * FROM report_analysis_decisions WHERE item_id=i.id ORDER BY version DESC LIMIT 1
      ) d ON true
      WHERE i.organization_id=$1 AND i.workspace_id=$2 AND i.week_start=$3 AND i.report_id=ANY($4::uuid[])`,
      [...scope, sourceIds],
    )).rows[0].items;
    const snapshotText = JSON.stringify(analysisSnapshot);
    const confirmationToken = createHash("sha256").update(JSON.stringify([sourceIds, analysisSnapshot])).digest("hex");
    const history = (await db.query<Summary>(
      `SELECT s.id,s.version,s.body,s.kind,s.manager_contribution AS "managerContribution",
        s.analysis_snapshot AS "analysisSnapshot",s.created_at AS "createdAt",sources.items AS sources
      FROM report_summaries s CROSS JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('id',r.id,'authorId',r.author_id,'authorName',r.author_name,
          'version',r.version,'body',r.body,'importBatchId',r.import_batch_id,'importRow',r.import_row) ORDER BY r.author_name,r.author_id) AS items
        FROM report_summary_sources f JOIN report_revisions r ON r.id=f.report_id WHERE f.summary_id=s.id
      ) sources
      WHERE s.organization_id=$1 AND s.workspace_id=$2 AND s.week_start=$3 AND s.kind=$4
        AND (s.kind='department' OR s.created_by=$5) ORDER BY s.version DESC`,
      [...scope, kind, actor],
    )).rows;
    if (!input) return { items: history, eligible, analysisSnapshot, confirmationToken };
    const selected = new Set(input.sourceIds);
    if (!eligible.length || selected.size !== input.sourceIds.length || eligible.length !== selected.size ||
      eligible.some((report) => !selected.has(report.id)))
      throw new HttpError(409, "获准纳入汇总的周报已变化，请刷新并核对来源。");
    if ((input.confirmationToken || analysisSnapshot.length) && input.confirmationToken !== confirmationToken)
      throw new HttpError(409, "人工关联决定已变化，请刷新核对后保存。");
    const current = history[0];
    if (current?.body === input.body && current.sources.length === selected.size &&
      current.managerContribution === input.managerContribution &&
      JSON.stringify(current.analysisSnapshot) === snapshotText &&
      current.sources.every((source) => selected.has(source.id)))
      throw new HttpError(409, "汇总内容及来源与最新版本一致。");
    const summary = (await db.query<Summary>(
      `INSERT INTO report_summaries(id,organization_id,workspace_id,week_start,version,body,created_by,kind,manager_contribution,analysis_snapshot)
      VALUES($4,$1,$2,$3,$5,$6,$7,$8,$9,$10)
      RETURNING id,version,body,kind,manager_contribution AS "managerContribution",analysis_snapshot AS "analysisSnapshot",created_at AS "createdAt"`,
      [...scope, randomUUID(), (current?.version ?? 0) + 1, input.body, actor, kind, input.managerContribution, snapshotText],
    )).rows[0];
    await db.query(
      `INSERT INTO report_summary_sources(organization_id,workspace_id,week_start,summary_id,report_id)
      SELECT $1,$2,$3,$4,selected.id FROM unnest($5::uuid[]) AS selected(id)`,
      [...scope, summary.id, [...selected]],
    );
    return { ...summary, sources: eligible };
  });
}
