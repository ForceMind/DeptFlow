import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "../db";
import { HttpError, readJson } from "../http";
import { planWeek } from "./plans";
import { analysisEndpoint, analysisPromptVersion, analysisProvider, extractReport } from "./report-analysis-provider";
import { resolvedReportAiSettings } from "./ai-profiles";
import { orgRole, workspaceAccess } from "./service";
import { validId, version } from "./validation";

const actionInput = z.object({ action: z.enum(["authorize", "revoke", "extract"]) }).strict();
// Compose currently runs one application process. This is a process-local paid-call guard,
// not a distributed reservation; successful runs also have a database uniqueness constraint.
const extracting = new Set<string>();
const decisionInput = z.object({
  decision: z.enum(["confirmed", "deferred"]),
  taskId: z.string().uuid().nullable(), taskVersion: version.nullable(),
}).strict().refine((value) => value.decision === "confirmed"
  ? value.taskId !== null && value.taskVersion !== null
  : value.taskId === null && value.taskVersion === null);
type Policy = { id: string; version: number; enabled: boolean; provider: string; model: string; authorizedBy: string; createdAt: Date; settingsFingerprint: string | null };
type Task = { id: string; name: string; version: number; projectId: string; projectName: string };
type Decision = { id: string; version: number; decision: "confirmed" | "deferred"; taskId: string | null; taskName: string | null; taskVersion: number | null; decidedBy: string; createdAt: Date };
type Item = { id: string; summary: string; evidence: string; ordinal: number; decision: Decision | null; history: Decision[] };
const decisionFields = `d.id,d.version,d.decision,d.task_id AS "taskId",d.task_name AS "taskName",
  d.task_version AS "taskVersion",d.decided_by AS "decidedBy",d.created_at AS "createdAt"`;

async function authorize(db: PoolClient, org: string, workspace: string, actor: string, write: boolean) {
  // One organization lock serializes policy changes, extraction commits and manual decisions across spaces.
  if (write) await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`report-ai:${org}`]);
  const role = await orgRole(db, org, actor);
  if (role !== "admin") throw new HttpError(403, "仅组织管理员可查看和确认 AI 分析。");
  await workspaceAccess(db, org, workspace, actor, role, write);
}
async function policy(db: PoolClient, org: string): Promise<Policy | null> {
  return (await db.query<Policy>(`SELECT id,version,enabled,provider,model,authorized_by AS "authorizedBy",
    created_at AS "createdAt",settings_fingerprint AS "settingsFingerprint" FROM report_ai_policies WHERE organization_id=$1 ORDER BY version DESC LIMIT 1`, [org])).rows[0] ?? null;
}
function publicConfig(current: Policy | null, settings: Awaited<ReturnType<typeof resolvedReportAiSettings>>) {
  const configured = settings.config;
  const provider = configured ? analysisEndpoint(configured) : analysisProvider;
  const matchingFingerprint = current?.settingsFingerprint === settings.fingerprint
    || (current?.settingsFingerprint == null && settings.legacyEnvironmentFallback && settings.visible.source === "environment");
  const visiblePolicy = current ? { id: current.id, version: current.version, enabled: current.enabled,
    provider: current.provider, model: current.model, authorizedBy: current.authorizedBy, createdAt: current.createdAt } : null;
  return {
    configured: Boolean(configured), provider, model: configured?.model ?? null,
    enabled: Boolean(configured && current?.enabled && current.model === configured.model && current.provider === provider && matchingFingerprint),
    policy: visiblePolicy,
  };
}
async function source(db: PoolClient, scope: string[]) {
  const row = (await db.query<{ id: string; version: number; body: string }>(`SELECT id,version,body FROM report_revisions
    WHERE organization_id=$1 AND workspace_id=$2 AND week_start=$3 AND id=$4`, scope)).rows[0];
  if (!row) throw new HttpError(404, "未找到当前空间和周期的原文版本。");
  return row;
}
async function existingRun(db: PoolClient, scope: string[]) {
  return (await db.query<{ id: string; model: string; provider: string; promptVersion: string; createdAt: Date }>(`SELECT id,model,provider,prompt_version AS "promptVersion",created_at AS "createdAt"
    FROM report_analysis_runs WHERE organization_id=$1 AND workspace_id=$2 AND week_start=$3 AND report_id=$4`, scope)).rows[0] ?? null;
}
async function readAnalysis(db: PoolClient, scope: string[]) {
  const current = await policy(db, scope[0]);
  const original = await source(db, scope);
  const run = await existingRun(db, scope);
  const tasks = (await db.query<Task>(`SELECT t.id,t.name,t.version,t.project_id AS "projectId",p.name AS "projectName"
    FROM tasks t JOIN projects p ON (p.organization_id,p.workspace_id,p.id)=(t.organization_id,t.workspace_id,t.project_id)
    WHERE t.organization_id=$1 AND t.workspace_id=$2 AND t.deleted_at IS NULL AND p.deleted_at IS NULL ORDER BY p.name,t.name,t.id`, scope.slice(0, 2))).rows;
  const entries = (await db.query<Omit<Item, "decision" | "history">>(`SELECT id,summary,evidence,ordinal FROM report_analysis_items
    WHERE organization_id=$1 AND workspace_id=$2 AND week_start=$3 AND report_id=$4 ORDER BY ordinal`, scope)).rows;
  const decisions = (await db.query<Decision & { itemId: string }>(`SELECT ${decisionFields},d.item_id AS "itemId" FROM report_analysis_decisions d
    WHERE organization_id=$1 AND workspace_id=$2 AND week_start=$3 AND report_id=$4 ORDER BY d.version DESC`, scope)).rows;
  const items = entries.map((item) => {
    const history = decisions.filter((entry) => entry.itemId === item.id);
    const text = `${item.summary}\n${item.evidence}`.toLocaleLowerCase();
    const candidates = tasks.flatMap((task) => {
      const taskMatch = text.includes(task.name.toLocaleLowerCase());
      const projectMatch = text.includes(task.projectName.toLocaleLowerCase());
      return taskMatch || projectMatch ? [{ ...task,
        reason: taskMatch ? "条目包含任务名称；名称相同仍须核对原文。" : "条目包含项目名称；具体任务尚不确定。",
        uncertain: true,
      }] : [];
    });
    return { ...item, evidenceOffset: original.body.indexOf(item.evidence), history, decision: history[0] ?? null, candidates };
  });
  return { config: publicConfig(current, await resolvedReportAiSettings(db, scope[0])), source: original, run, items, tasks };
}

export async function reportAnalysis(request: Request, actor: string, org: string, path: string[]) {
  const workspace = path[1];
  const itemId = path[3];
  const reportId = new URL(request.url).searchParams.get("reportId");
  if ((path.length !== 3 && path.length !== 4) || !validId(workspace) || !validId(reportId ?? "") || (itemId && !validId(itemId)))
    throw new HttpError(404, "未找到资源。");
  if (itemId ? request.method !== "PATCH" : !["GET", "POST"].includes(request.method))
    throw new HttpError(405, "此资源不支持该操作。");
  const scope = [org, workspace, planWeek(request), reportId!];
  const input = request.method === "POST" ? actionInput.parse(await readJson(request)) : null;
  const decided = request.method === "PATCH" ? decisionInput.parse(await readJson(request)) : null;

  // Validate authorization before sending and again after receiving; network I/O holds no database locks.
  if (input?.action === "extract") {
    const extractionKey = scope.join(":");
    let reserved = false;
    try {
      const prepared = await transaction(async (db) => {
        await authorize(db, org, workspace, actor, true);
        const original = await source(db, scope);
        const current = await policy(db, org);
        const settings = await resolvedReportAiSettings(db, org);
        const config = settings.config;
        if (!config || !publicConfig(current, settings).enabled) throw new HttpError(409, "AI 提取默认关闭，请先配置服务并由组织管理员明确授权当前模型。");
        const run = await existingRun(db, scope);
        if (!run) {
          if (extracting.has(extractionKey)) throw new HttpError(409, "该原文正在提取，请稍后刷新；不会重复发起调用。");
          extracting.add(extractionKey);
          reserved = true;
        }
        return { original, current: current!, config, fingerprint: settings.fingerprint, existing: Boolean(run) };
      });
      if (prepared.existing) return transaction(async (db) => {
        await authorize(db, org, workspace, actor, false);
        return readAnalysis(db, scope);
      });
      const items = await extractReport(prepared.original.body, prepared.config);
      return await transaction(async (db) => {
        await authorize(db, org, workspace, actor, true);
        await source(db, scope);
        const current = await policy(db, org);
        const settings = await resolvedReportAiSettings(db, org);
        if (current?.id !== prepared.current.id || settings.fingerprint !== prepared.fingerprint || !publicConfig(current, settings).enabled)
          throw new HttpError(409, "组织授权或模型已变化，分析结果未保存，请重新核对。");
        if (!(await existingRun(db, scope))) {
          const runId = randomUUID();
          await db.query(`INSERT INTO report_analysis_runs(id,organization_id,workspace_id,week_start,report_id,policy_id,provider,model,created_by,prompt_version)
            VALUES($5,$1,$2,$3,$4,$6,$7,$8,$9,$10)`, [...scope, runId, current.id, analysisEndpoint(prepared.config), prepared.config.model, actor, analysisPromptVersion]);
          for (const [index, item] of items.entries()) await db.query(`INSERT INTO report_analysis_items
            (id,organization_id,workspace_id,week_start,report_id,run_id,ordinal,summary,evidence)
            VALUES($5,$1,$2,$3,$4,$6,$7,$8,$9)`, [...scope, randomUUID(), runId, index + 1, item.summary, item.evidence]);
        }
        return readAnalysis(db, scope);
      });
    } finally { if (reserved) extracting.delete(extractionKey); }
  }

  return transaction(async (db) => {
    await authorize(db, org, workspace, actor, request.method !== "GET");
    await source(db, scope);
    if (input) {
      const current = await policy(db, org);
      const settings = await resolvedReportAiSettings(db, org);
      const config = settings.config;
      if (input.action === "authorize" && !config) throw new HttpError(409, "服务尚未配置 API key 和模型；AI 保持关闭。");
      const model = config?.model ?? current?.model ?? "unconfigured";
      const provider = config ? analysisEndpoint(config) : current?.provider ?? analysisProvider;
      const enabled = input.action === "authorize";
      if (!current || current.enabled !== enabled || current.model !== model || current.provider !== provider
        || current.settingsFingerprint !== settings.fingerprint) await db.query(`INSERT INTO report_ai_policies
        (id,organization_id,version,enabled,provider,model,authorized_by,settings_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), org, (current?.version ?? 0) + 1, enabled, provider, model, actor, settings.fingerprint]);
    }
    if (decided) {
      const item = (await db.query(`SELECT id FROM report_analysis_items WHERE organization_id=$1 AND workspace_id=$2
        AND week_start=$3 AND report_id=$4 AND id=$5`, [...scope, itemId])).rows[0];
      if (!item) throw new HttpError(404, "未找到该原文的提取条目。");
      let task: Task | undefined;
      if (decided.taskId) {
        task = (await db.query<Task>(`SELECT t.id,t.name,t.version FROM tasks t JOIN projects p
          ON (p.organization_id,p.workspace_id,p.id)=(t.organization_id,t.workspace_id,t.project_id)
          WHERE t.organization_id=$1 AND t.workspace_id=$2 AND t.id=$3 AND t.deleted_at IS NULL AND p.deleted_at IS NULL
          FOR SHARE OF t,p`, [org, workspace, decided.taskId])).rows[0];
        if (!task || task.version !== decided.taskVersion) throw new HttpError(409, "任务不属于当前空间、已删除或版本已变化，请刷新核对。");
      }
      const previous = (await db.query<Decision>(`SELECT ${decisionFields} FROM report_analysis_decisions d
        WHERE d.item_id=$1 ORDER BY d.version DESC LIMIT 1`, [itemId])).rows[0];
      if (!previous || previous.decision !== decided.decision || previous.taskId !== decided.taskId || previous.taskVersion !== decided.taskVersion)
        await db.query(`INSERT INTO report_analysis_decisions
          (id,organization_id,workspace_id,week_start,report_id,item_id,version,decision,task_id,task_name,task_version,decided_by)
          VALUES($5,$1,$2,$3,$4,$6,$7,$8,$9,$10,$11,$12)`,
        [...scope, randomUUID(), itemId, (previous?.version ?? 0) + 1, decided.decision, task?.id ?? null, task?.name ?? null, task?.version ?? null, actor]);
    }
    return readAnalysis(db, scope);
  });
}
