import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { transaction } from "../db";
import { HttpError } from "../http";
import { type Entity, type WorkInput, type WorkPath } from "./validation";

type Access = "admin" | "editor" | "viewer";
interface Row {
  id: string;
  organization_id: string;
  workspace_id?: string;
  project_id?: string;
  name: string;
  description: string;
  version: number;
  stage?: string;
  status?: string;
  due_date?: string;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}
const tables = {
  workspace: "workspaces",
  project: "projects",
  task: "tasks",
  milestone: "milestones",
} as const;
const milestoneDate = "to_char(due_on, 'YYYY-MM-DD') AS due_date";
function visible(row: Row, access?: Access) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    version: row.version,
    organizationId: row.organization_id,
    ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
    ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.stage ? { stage: row.stage } : {}),
    ...(row.status ? { status: row.status } : {}),
    ...(row.due_date ? { dueOn: row.due_date } : {}),
    ...(access ? { access } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
function scope(
  path: WorkPath,
  organizationId: string,
  forCollection: boolean,
): { where: string; values: string[] } {
  const conditions = ["organization_id=$1", "deleted_at IS NULL"];
  const values = [organizationId];
  if (path.entity !== "workspace") {
    values.push(path.workspaceId!);
    conditions.push(`workspace_id=$${values.length}`);
  }
  if (path.entity === "task" || path.entity === "milestone") {
    values.push(path.projectId!);
    conditions.push(`project_id=$${values.length}`);
  }
  if (!forCollection) {
    values.push(path.id!);
    conditions.push(`id=$${values.length}`);
  }
  return { where: conditions.join(" AND "), values };
}
export async function orgRole(
  db: PoolClient,
  organizationId: string,
  userId: string,
): Promise<"admin" | "member"> {
  const result = await db.query<{ role: "admin" | "member" }>(
    "SELECT role FROM org_members WHERE organization_id=$1 AND user_id=$2 FOR SHARE",
    [organizationId, userId],
  );
  if (!result.rows[0]) throw new HttpError(404, "未找到资源");
  return result.rows[0].role;
}
export async function workspaceAccess(
  db: PoolClient,
  organizationId: string,
  workspaceId: string,
  userId: string,
  role: "admin" | "member",
  write: boolean,
): Promise<{ row: Row; access: Access }> {
  // 固定先锁工作空间，再锁项目/任务，父删除与子创建因此不能交错。
  const workspace = await db.query<Row>(
    `SELECT * FROM workspaces WHERE organization_id=$1 AND id=$2 AND deleted_at IS NULL${write ? " FOR UPDATE" : ""}`,
    [organizationId, workspaceId],
  );
  if (!workspace.rows[0]) throw new HttpError(404, "未找到资源");
  if (role === "admin") return { row: workspace.rows[0], access: "admin" };
  const membership = await db.query<{ role: "editor" | "viewer" }>(
    "SELECT role FROM workspace_members WHERE organization_id=$1 AND workspace_id=$2 AND user_id=$3 FOR SHARE",
    [organizationId, workspaceId, userId],
  );
  if (!membership.rows[0]) throw new HttpError(404, "未找到资源");
  return { row: workspace.rows[0], access: membership.rows[0].role };
}
async function audit(
  db: PoolClient,
  organizationId: string,
  workspaceId: string,
  userId: string,
  entity: Entity,
  action: "create" | "update" | "delete",
  after: Row,
  before?: Row,
) {
  // 不把描述正文重复复制到审计日志，仅记录标识、版本和非敏感状态。
  const summary = (row: Row) => ({
    id: row.id,
    version: row.version,
    ...(row.stage ? { stage: row.stage } : {}),
    ...(row.status ? { status: row.status } : {}),
    ...(row.due_date ? { dueOn: row.due_date } : {}),
    deletedAt: row.deleted_at,
  });
  await db.query(
    "INSERT INTO work_audit (id,organization_id,workspace_id,actor_id,entity_type,entity_id,action,before_data,after_data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [
      randomUUID(),
      organizationId,
      workspaceId,
      userId,
      entity,
      after.id,
      action,
      before ? JSON.stringify(summary(before)) : null,
      JSON.stringify(summary(after)),
    ],
  );
}
async function requireProject(
  db: PoolClient,
  organizationId: string,
  workspaceId: string,
  projectId: string,
  write: boolean,
): Promise<Row> {
  const result = await db.query<Row>(
    `SELECT * FROM projects WHERE organization_id=$1 AND workspace_id=$2 AND id=$3 AND deleted_at IS NULL${write ? " FOR UPDATE" : ""}`,
    [organizationId, workspaceId, projectId],
  );
  if (!result.rows[0]) throw new HttpError(404, "未找到资源");
  return result.rows[0];
}
function canWrite(access: Access, entity: Entity) {
  if (entity === "workspace" ? access !== "admin" : access === "viewer")
    throw new HttpError(403, "没有执行此操作的权限");
}

export async function executeWork(
  userId: string,
  organizationId: string,
  path: WorkPath,
  method: string,
  input: WorkInput = {},
): Promise<unknown> {
  return transaction(async (db) => {
    const write = method !== "GET";
    const role = await orgRole(db, organizationId, userId);
    if (path.entity === "workspace" && path.collection) {
      if (!write) {
        const rows = await db.query<Row & { access: Access }>(
          `SELECT w.*, CASE WHEN om.role='admin' THEN 'admin' ELSE wm.role END AS access FROM workspaces w JOIN org_members om ON om.organization_id=w.organization_id AND om.user_id=$2 LEFT JOIN workspace_members wm ON wm.organization_id=w.organization_id AND wm.workspace_id=w.id AND wm.user_id=$2 WHERE w.organization_id=$1 AND w.deleted_at IS NULL AND (om.role='admin' OR wm.user_id IS NOT NULL) ORDER BY w.created_at,w.id`,
          [organizationId, userId],
        );
        return { items: rows.rows.map((row) => visible(row, row.access)) };
      }
      canWrite(role === "admin" ? "admin" : "viewer", "workspace");
      const result = await db.query<Row>(
        "INSERT INTO workspaces (id,organization_id,name,description,created_by,updated_by) VALUES ($1,$2,$3,$4,$5,$5) RETURNING *",
        [randomUUID(), organizationId, input.name, input.description, userId],
      );
      const row = result.rows[0];
      await audit(
        db,
        organizationId,
        row.id,
        userId,
        "workspace",
        "create",
        row,
      );
      return visible(row, "admin");
    }

    const workspace = await workspaceAccess(
      db,
      organizationId,
      path.workspaceId!,
      userId,
      role,
      write,
    );
    let parent: Row | undefined;
    if (path.entity === "task" || path.entity === "milestone")
      parent = await requireProject(
        db,
        organizationId,
        path.workspaceId!,
        path.projectId!,
        write,
      );
    const filter = scope(path, organizationId, path.collection);
    const table = tables[path.entity]; // SQL 标识符只来自静态白名单。
    const fields = path.entity === "milestone" ? `*,${milestoneDate}` : "*";
    let existing: Row | undefined;
    if (!path.collection) {
      if (path.entity === "workspace") existing = workspace.row;
      else if (path.entity === "project")
        existing = await requireProject(
          db,
          organizationId,
          path.workspaceId!,
          path.id!,
          write,
        );
      else {
        const result = await db.query<Row>(
          `SELECT ${fields} FROM ${table} WHERE ${filter.where}${write ? " FOR UPDATE" : ""}`,
          filter.values,
        );
        existing = result.rows[0];
        if (!existing) throw new HttpError(404, "未找到资源");
      }
    }
    if (!write) {
      if (existing)
        return visible(
          existing,
          path.entity === "workspace" ? workspace.access : undefined,
        );
      const result = await db.query<Row>(
        `SELECT ${fields} FROM ${table} WHERE ${filter.where} ORDER BY ${path.entity === "milestone" ? "due_on" : "created_at"},id`,
        filter.values,
      );
      return { items: result.rows.map((row) => visible(row)) };
    }
    canWrite(workspace.access, path.entity);
    if (method === "POST") {
      const columns = [
        "id",
        "organization_id",
        "workspace_id",
        "name",
        "description",
        "created_by",
        "updated_by",
      ];
      const values: unknown[] = [
        randomUUID(),
        organizationId,
        path.workspaceId,
        input.name,
        input.description,
        userId,
        userId,
      ];
      if (path.entity === "project") {
        columns.push("stage");
        values.push(input.stage ?? "待立项");
      } else {
        columns.push("project_id", "status");
        values.push(parent!.id, input.status ?? "待开始");
        if (path.entity === "milestone") {
          columns.push("due_on");
          values.push(input.dueOn);
        }
      }
      const result = await db.query<Row>(
        `INSERT INTO ${table} (${columns.join(",")}) VALUES (${values.map((_, i) => `$${i + 1}`).join(",")}) RETURNING ${fields}`,
        values,
      );
      const row = result.rows[0];
      await audit(
        db,
        organizationId,
        workspace.row.id,
        userId,
        path.entity,
        "create",
        row,
      );
      return visible(row);
    }
    if (!existing) throw new HttpError(404, "未找到资源");
    if (existing.version !== input.version)
      throw new HttpError(409, "记录已被修改，请刷新并核对最新版本");
    if (method === "DELETE") {
      if (path.entity === "workspace") {
        const history = await db.query(
          "SELECT 1 FROM plan_versions WHERE organization_id=$1 AND workspace_id=$2 UNION ALL SELECT 1 FROM report_revisions WHERE organization_id=$1 AND workspace_id=$2 LIMIT 1",
          [organizationId, existing.id],
        );
        if (history.rowCount)
          throw new HttpError(409, "该工作空间已有发布或周报历史，须保留空间记录");
      }
      if (path.entity === "task") {
        const references = await db.query(
          "SELECT 1 FROM weekly_plan_items WHERE organization_id=$1 AND workspace_id=$2 AND task_id=$3 AND deleted_at IS NULL LIMIT 1",
          [organizationId, workspace.row.id, existing.id],
        );
        if (references.rowCount)
          throw new HttpError(409, "请先从周计划移除该任务");
        const deliveries = await db.query(
          "SELECT 1 FROM task_deliveries WHERE organization_id=$1 AND workspace_id=$2 AND task_id=$3 LIMIT 1",
          [organizationId, workspace.row.id, existing.id],
        );
        if (deliveries.rowCount) throw new HttpError(409, "该任务已有交付历史，须保留任务记录");
      }
      if (path.entity === "workspace" || path.entity === "project") {
        const childTable = path.entity === "workspace" ? "projects" : "tasks";
        const childKey =
          path.entity === "workspace" ? "workspace_id" : "project_id";
        const children = await db.query(
          `SELECT 1 FROM ${childTable} WHERE organization_id=$1 AND workspace_id=$2${childKey === "project_id" ? " AND project_id=$3" : ""} AND deleted_at IS NULL
           ${path.entity === "project" ? "UNION ALL SELECT 1 FROM milestones WHERE organization_id=$1 AND workspace_id=$2 AND project_id=$3 AND deleted_at IS NULL" : ""} LIMIT 1`,
          childKey === "project_id"
            ? [organizationId, workspace.row.id, existing.id]
            : [organizationId, existing.id],
        );
        if (children.rowCount)
          throw new HttpError(409, "请先删除父对象中的现有内容");
      }
      const deleted = await db.query<Row>(
        `UPDATE ${table} SET deleted_at=now(),updated_at=now(),updated_by=$${filter.values.length + 1},version=version+1 WHERE ${filter.where} RETURNING ${fields}`,
        [...filter.values, userId],
      );
      const row = deleted.rows[0];
      await audit(
        db,
        organizationId,
        workspace.row.id,
        userId,
        path.entity,
        "delete",
        row,
        existing,
      );
      return { id: row.id, version: row.version, deleted: true };
    }
    const values: unknown[] = [
      ...filter.values,
      input.name,
      input.description,
      userId,
    ];
    const offset = filter.values.length;
    const updates = [
      `name=$${offset + 1}`,
      `description=$${offset + 2}`,
      `updated_by=$${offset + 3}`,
      "updated_at=now()",
      "version=version+1",
    ];
    if (path.entity === "project" && input.stage !== undefined) {
      values.push(input.stage);
      updates.push(`stage=$${values.length}`);
    }
    if (
      (path.entity === "task" || path.entity === "milestone") &&
      input.status !== undefined
    ) {
      values.push(input.status);
      updates.push(`status=$${values.length}`);
    }
    if (path.entity === "milestone") {
      values.push(input.dueOn);
      updates.push(`due_on=$${values.length}`);
    }
    const updated = await db.query<Row>(
      `UPDATE ${table} SET ${updates.join(",")} WHERE ${filter.where} RETURNING ${fields}`,
      values,
    );
    const row = updated.rows[0];
    await audit(
      db,
      organizationId,
      workspace.row.id,
      userId,
      path.entity,
      "update",
      row,
      existing,
    );
    return visible(
      row,
      path.entity === "workspace" ? workspace.access : undefined,
    );
  });
}
