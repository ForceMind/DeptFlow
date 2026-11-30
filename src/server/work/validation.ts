import { z } from "zod";
import { HttpError } from "../http";

export const projectStages = ["待立项", "开发", "测试", "已完成"] as const;
export const taskStatuses = ["待开始", "进行中", "已完成"] as const;
const name = z
  .string()
  .trim()
  .min(1, "名称不能为空")
  .max(160, "名称最多 160 字");
const description = z.string().trim().max(10000, "描述最多 10000 字");
export const version = z.number().int().positive().max(2147483647);
export const date = z.iso
  .date()
  .refine((value) => value.slice(0, 4) !== "0000", "日期超出范围");
const createBase = { name, description: description.default("") };
const patchBase = { name, description, version };
export const createSchemas = {
  workspace: z.object(createBase).strict(),
  project: z
    .object({ ...createBase, stage: z.enum(projectStages).default("待立项") })
    .strict(),
  task: z
    .object({ ...createBase, status: z.enum(taskStatuses).default("待开始") })
    .strict(),
  milestone: z
    .object({
      ...createBase,
      dueOn: date,
      status: z.enum(taskStatuses).default("待开始"),
    })
    .strict(),
};
export const patchSchemas = {
  workspace: z.object(patchBase).strict(),
  project: z
    .object({ ...patchBase, stage: z.enum(projectStages).optional() })
    .strict(),
  task: z
    .object({ ...patchBase, status: z.enum(taskStatuses).optional() })
    .strict(),
  milestone: z
    .object({ ...patchBase, dueOn: date, status: z.enum(taskStatuses) })
    .strict(),
};
export const deleteSchema = z.object({ version }).strict();
export type Entity = keyof typeof createSchemas;
export interface WorkInput {
  name?: string;
  description?: string;
  version?: number;
  stage?: (typeof projectStages)[number];
  status?: (typeof taskStatuses)[number];
  dueOn?: string;
}
export function parseInput(
  entity: Entity,
  method: string,
  value: unknown,
): WorkInput {
  const schema =
    method === "POST"
      ? createSchemas[entity]
      : method === "PATCH"
        ? patchSchemas[entity]
        : deleteSchema;
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new HttpError(400, parsed.error.issues[0]?.message ?? "输入无效");
  return parsed.data;
}
export function validId(value: string) {
  return z.string().uuid().safeParse(value).success;
}
export interface WorkPath {
  entity: Entity;
  collection: boolean;
  workspaceId?: string;
  projectId?: string;
  id?: string;
}
export function parseWorkPath(segments: string[]): WorkPath {
  if (
    segments[0] !== "workspaces" ||
    ![1, 2, 3, 4, 5, 6].includes(segments.length)
  )
    throw new HttpError(404, "未找到资源");
  if (segments.length >= 3 && segments[2] !== "projects")
    throw new HttpError(404, "未找到资源");
  if (segments.length >= 5 && !["tasks", "milestones"].includes(segments[4]))
    throw new HttpError(404, "未找到资源");
  for (const index of [1, 3, 5])
    if (segments[index] !== undefined && !validId(segments[index]))
      throw new HttpError(404, "未找到资源");
  const entity =
    segments.length >= 5
      ? segments[4] === "milestones"
        ? "milestone"
        : "task"
      : segments.length >= 3
        ? "project"
        : "workspace";
  const collection = segments.length % 2 === 1;
  return {
    entity,
    collection,
    workspaceId: segments[1],
    projectId: segments[3],
    id: collection ? undefined : segments.at(-1),
  };
}
