import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";

test("批量导入、明确授权提取及人工关联已有任务", async ({ page }) => {
  test.skip(!process.env.DATABASE_URL || process.env.DEPTFLOW_ACTIONS_AI_FIXTURE !== "1");
  const email = `ai-${randomBytes(8).toString("hex")}@example.test`;
  const password = randomBytes(22).toString("hex");
  const { organizationId } = JSON.parse(execFileSync(process.execPath, [
    "scripts/account.mjs", "bootstrap", "--email", email, "--name", "AI 流程管理员", "--organization", "M2 导入验收",
  ], { env: { ...process.env, ACCOUNT_PASSWORD: password }, encoding: "utf8" }));
  await page.goto("/");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "工作空间", exact: true })).toBeVisible();
  async function create(path: string, name: string) {
    const response = await page.request.post(path, {
      data: { name }, headers: { Origin: "http://127.0.0.1:3100" },
    });
    expect(response.status()).toBe(201);
    return response.json();
  }
  const base = "/api/orgs/" + organizationId + "/workspaces";
  const workspace = await create(base, "批量周报团队");
  const projects = base + "/" + workspace.id + "/projects";
  const project = await create(projects, "打包项目");
  const task = await create(projects + "/" + project.id + "/tasks", "打包检查");
  await page.getByRole("navigation", { name: "层级导航" }).getByRole("button", { name: "工作空间", exact: true }).click();
  await page.getByRole("row").filter({ hasText: "批量周报团队" }).getByRole("button", { name: "周报", exact: true }).click();
  const importRegion = page.getByRole("region", { name: "批量导入周报" });
  await importRegion.getByLabel("CSV 内容").fill(`email,body\n${email},打包检查已验证，提交记录已归档。`);
  await importRegion.getByRole("button", { name: "预览导入" }).click();
  await importRegion.getByRole("checkbox", { name: `确认第 2 行：${email}` }).check();
  await importRegion.getByRole("button", { name: "确认导入周报" }).click();
  const report = page.getByRole("article", { name: "AI 流程管理员 周报 v1" });
  await expect(report).toContainText("CSV 导入");
  await report.getByRole("button", { name: "AI 提取与任务关联" }).click();
  const analysis = report.getByRole("region", { name: "AI 提取与人工关联" });
  await analysis.getByRole("checkbox", { name: /我以组织管理员身份同意/ }).check();
  await analysis.getByRole("button", { name: "授权当前模型" }).click();
  await analysis.getByRole("button", { name: "发送当前原文并提取" }).click();
  const item = analysis.getByRole("article", { name: "分析条目 打包检查" });
  await expect(item).toContainText("打包检查已验证，提交记录已归档。");
  await item.getByLabel("关联任务 · 打包检查").selectOption(task.id);
  await item.getByRole("button", { name: "确认关联" }).click();
  await expect(analysis.getByRole("status").filter({ hasText: "人工关联已确认" })).toBeVisible();
  const unchanged = await page.request.get(projects + "/" + project.id + "/tasks/" + task.id);
  expect(await unchanged.json()).toMatchObject({ version: task.version, status: "待开始" });
  await report.getByRole("button", { name: "审核周报", exact: true }).click();
  await report.getByRole("button", { name: "审核通过", exact: true }).click();
  await page.getByLabel("部门周报正文", { exact: true }).fill("打包检查已完成核对");
  await page.getByRole("button", { name: "保存部门工作周报", exact: true }).click();
  const summary = page.getByRole("article", { name: "部门工作周报 v1" });
  await summary.getByText("人工关联记录（1）", { exact: true }).click();
  await expect(summary.getByText("已关联 打包检查 · 任务 v1", { exact: true })).toBeVisible();
});
