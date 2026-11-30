import { describe, expect, it } from "vitest";
import { parseInput, parseWorkPath } from "./validation";

const workspace = "a1111111-1111-4111-8111-111111111111";
const project = "b2222222-2222-4222-8222-222222222222";
const task = "c3333333-3333-4333-8333-333333333333";

describe("真实业务输入边界", () => {
  it("新建对象默认首个阶段和状态，并清理名称两端空白", () => {
    expect(parseInput("workspace", "POST", { name: " 研发工作区 " })).toEqual({
      name: "研发工作区",
      description: "",
    });
    expect(parseInput("project", "POST", { name: "项目" })).toMatchObject({
      stage: "待立项",
    });
    expect(parseInput("task", "POST", { name: "任务" })).toMatchObject({
      status: "待开始",
    });
  });
  it.each([
    "organizationId",
    "organization_id",
    "workspaceId",
    "projectId",
    "createdBy",
    "access",
    "role",
    "deletedAt",
    "id",
  ])("拒绝客户端越权字段 %s", (field) => {
    expect(() =>
      parseInput("workspace", "POST", { name: "工作区", [field]: workspace }),
    ).toThrow();
    expect(() =>
      parseInput("task", "PATCH", {
        name: "任务",
        description: "",
        version: 1,
        [field]: workspace,
      }),
    ).toThrow();
  });
  it("修改或删除需要正整数数字版本，拒绝跨实体状态字段", () => {
    for (const version of [undefined, 0, -1, 1.2, "1", 2147483648]) {
      expect(() =>
        parseInput("project", "PATCH", {
          name: "项目",
          description: "",
          version,
        }),
      ).toThrow();
      expect(() => parseInput("task", "DELETE", { version })).toThrow();
    }
    expect(() =>
      parseInput("workspace", "PATCH", {
        name: "工作区",
        description: "",
        version: 1,
        stage: "开发",
      }),
    ).toThrow();
    expect(() =>
      parseInput("project", "PATCH", {
        name: "项目",
        description: "",
        version: 1,
        status: "已完成",
      }),
    ).toThrow();
    expect(() =>
      parseInput("task", "DELETE", { version: 1, organizationId: workspace }),
    ).toThrow();
  });
  it("拒绝空名称、超长文本和未定义枚举", () => {
    expect(() => parseInput("task", "POST", { name: " " })).toThrow();
    expect(() =>
      parseInput("project", "POST", { name: "名".repeat(161) }),
    ).toThrow();
    expect(() =>
      parseInput("task", "POST", {
        name: "任务",
        description: "字".repeat(10001),
      }),
    ).toThrow();
    expect(() =>
      parseInput("project", "POST", { name: "项目", stage: "已上线" }),
    ).toThrow();
    expect(() =>
      parseInput("task", "POST", { name: "任务", status: "审核中" }),
    ).toThrow();
  });
});

describe("嵌套资源路径", () => {
  it("识别三层集合与单个对象，并保留完整父链", () => {
    expect(parseWorkPath(["workspaces"])).toEqual({
      entity: "workspace",
      collection: true,
    });
    expect(parseWorkPath(["workspaces", workspace])).toMatchObject({
      entity: "workspace",
      collection: false,
      id: workspace,
    });
    expect(parseWorkPath(["workspaces", workspace, "projects"])).toMatchObject({
      entity: "project",
      collection: true,
      workspaceId: workspace,
    });
    expect(
      parseWorkPath(["workspaces", workspace, "projects", project]),
    ).toMatchObject({ entity: "project", collection: false, id: project });
    expect(
      parseWorkPath(["workspaces", workspace, "projects", project, "tasks"]),
    ).toMatchObject({ entity: "task", collection: true, projectId: project });
    expect(
      parseWorkPath([
        "workspaces",
        workspace,
        "projects",
        project,
        "tasks",
        task,
      ]),
    ).toMatchObject({
      entity: "task",
      collection: false,
      workspaceId: workspace,
      projectId: project,
      id: task,
    });
  });
  it.each([
    [],
    ["projects"],
    ["workspaces", "not-a-uuid"],
    ["workspaces", workspace, "tasks"],
    ["workspaces", workspace, "projects", project, "members"],
    ["workspaces", workspace, "projects", task, "tasks", project, "extra"],
  ])("拒绝未定义路径：%j", (...segments) => {
    expect(() => parseWorkPath(segments)).toThrow();
  });
});
