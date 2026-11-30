import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import { addDays, mondayOf, todayInShanghai } from "../../work-week";
import { transaction } from "../db";
import { HttpError, readJson } from "../http";
import { orgRole, workspaceAccess } from "./service";
import { date, validId, version } from "./validation";

const fields = {
  plannedOn: date,
  expectedDelivery: z.string().trim().max(10000),
};
const createInput = z.object({ ...fields, taskId: z.string().uuid() }).strict();
const updateInput = z.object({ ...fields, version }).strict();
const deleteInput = z.object({ version }).strict();
const planFields = `id, task_id AS "taskId", to_char(planned_on, 'YYYY-MM-DD') AS "plannedOn",
  expected_delivery AS "expectedDelivery", version`;

type Entry = {
  id: string;
  taskId: string;
  plannedOn: string;
  expectedDelivery: string;
  version: number;
};

export function planWeek(request: Request): string {
  const week = new URL(request.url).searchParams.get("week") ?? mondayOf(todayInShanghai());
  if (!date.safeParse(week).success || week !== mondayOf(week) || week > "9999-12-20")
    throw new HttpError(400, "周计划起始日须为有效周一。");
  return week;
}

export async function readPlanItems(db: PoolClient, scope: string[]) {
  return (await db.query(
    `SELECT pi.id, pi.task_id AS "taskId", to_char(pi.planned_on,'YYYY-MM-DD') AS "plannedOn",
      pi.expected_delivery AS "expectedDelivery", pi.version, t.name AS "taskName", t.status,
      p.name AS "projectName"
    FROM weekly_plan_items pi
    JOIN tasks t ON (t.organization_id,t.workspace_id,t.id)=(pi.organization_id,pi.workspace_id,pi.task_id)
    JOIN projects p ON (p.organization_id,p.workspace_id,p.id)=(t.organization_id,t.workspace_id,t.project_id)
    WHERE pi.organization_id=$1 AND pi.workspace_id=$2 AND pi.week_start=$3 AND pi.deleted_at IS NULL
      AND t.deleted_at IS NULL AND p.deleted_at IS NULL
    ORDER BY pi.planned_on,pi.created_at,pi.id`,
    scope,
  )).rows;
}

export async function plans(
  request: Request,
  actor: string,
  org: string,
  path: string[],
) {
  const workspace = path[1];
  const id = path[3];
  if (path.length > 4 || !validId(workspace) || (id && !validId(id)))
    throw new HttpError(404, "未找到资源");
  const method = request.method;
  if (
    id
      ? !["PATCH", "DELETE"].includes(method)
      : !["GET", "POST"].includes(method)
  )
    throw new HttpError(405, "此资源不支持该操作");

  const week = planWeek(request);
  const raw = method === "GET" ? null : await readJson(request);
  const create = method === "POST" ? createInput.parse(raw) : null;
  const update = method === "PATCH" ? updateInput.parse(raw) : null;
  const deletion = method === "DELETE" ? deleteInput.parse(raw) : null;
  const day = (create ?? update)?.plannedOn;
  if (day && (day < week || day > addDays(week, 6)))
    throw new HttpError(400, "计划日期须在所选周内。");

  return transaction(async (db) => {
    const role = await orgRole(db, org, actor);
    const { access } = await workspaceAccess(
      db,
      org,
      workspace,
      actor,
      role,
      method !== "GET",
    );
    const args = [org, workspace, week];
    if (method === "GET") {
      const items = await readPlanItems(db, args);
      const candidates =
        access === "viewer"
          ? []
          : (
              await db.query(
                `SELECT t.id,t.name,p.name AS "projectName" FROM tasks t
        JOIN projects p ON (p.organization_id,p.workspace_id,p.id)=(t.organization_id,t.workspace_id,t.project_id)
        WHERE t.organization_id=$1 AND t.workspace_id=$2 AND t.deleted_at IS NULL AND p.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM weekly_plan_items pi WHERE pi.organization_id=$1 AND pi.workspace_id=$2
            AND pi.week_start=$3 AND pi.task_id=t.id AND pi.deleted_at IS NULL)
        ORDER BY p.name,t.name,t.id`,
                args,
              )
            ).rows;
      return { items, candidates, access, weekStart: week };
    }
    if (access === "viewer") throw new HttpError(403, "当前空间为只读。");
    let prior: Entry | undefined;
    let next: Entry;
    if (create) {
      // All task mutations use the same workspace lock taken above.
      const task = await db.query(
        `SELECT t.id FROM tasks t JOIN projects p
          ON (p.organization_id,p.workspace_id,p.id)=(t.organization_id,t.workspace_id,t.project_id)
        WHERE t.organization_id=$1 AND t.workspace_id=$2 AND t.id=$3 AND t.deleted_at IS NULL AND p.deleted_at IS NULL`,
        [org, workspace, create.taskId],
      );
      if (!task.rowCount) throw new HttpError(404, "该任务不在当前工作空间。");
      const created = await db.query<Entry>(
        `INSERT INTO weekly_plan_items(id,organization_id,workspace_id,week_start,task_id,planned_on,expected_delivery,created_by,updated_by)
        VALUES($4,$1,$2,$3,$5,$6,$7,$8,$8)
        ON CONFLICT(organization_id,workspace_id,week_start,task_id) WHERE deleted_at IS NULL DO NOTHING RETURNING ${planFields}`,
        [
          ...args,
          randomUUID(),
          create.taskId,
          create.plannedOn,
          create.expectedDelivery,
          actor,
        ],
      );
      if (!created.rowCount) throw new HttpError(409, "该任务已加入本周计划。");
      next = created.rows[0];
    } else {
      const filter =
        "organization_id=$1 AND workspace_id=$2 AND week_start=$3 AND id=$4 AND deleted_at IS NULL";
      const params = [...args, id];
      prior = (
        await db.query<Entry>(
          `SELECT ${planFields} FROM weekly_plan_items WHERE ${filter} FOR UPDATE`,
          params,
        )
      ).rows[0];
      if (!prior) throw new HttpError(404, "未找到计划条目。");
      if (prior.version !== (update ?? deletion)?.version)
        throw new HttpError(409, "计划已修改，请刷新核对。");
      const changes = update
        ? "planned_on=$6,expected_delivery=$7"
        : "deleted_at=now()";
      const values = update
        ? [...params, actor, update.plannedOn, update.expectedDelivery]
        : [...params, actor];
      next = (
        await db.query<Entry>(
          `UPDATE weekly_plan_items SET updated_by=$5,updated_at=now(),version=version+1,${changes} WHERE ${filter} RETURNING ${planFields}`,
          values,
        )
      ).rows[0];
    }
    const audit = ({ taskId, plannedOn, version }: Entry) => ({
      taskId,
      plannedOn,
      version,
      weekStart: week,
    });
    await db.query(
      `INSERT INTO work_audit(id,organization_id,workspace_id,actor_id,entity_type,entity_id,action,before_data,after_data)
      VALUES($1,$2,$3,$4,'plan',$5,$6,$7,$8)`,
      [
        randomUUID(),
        org,
        workspace,
        actor,
        next.id,
        create ? "create" : update ? "update" : "delete",
        prior ? audit(prior) : null,
        audit(next),
      ],
    );
    return deletion
      ? { deleted: true, id: next.id, version: next.version }
      : next;
  });
}
