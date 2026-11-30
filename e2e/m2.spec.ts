import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";

test("发布冻结版本并完成交付退回和补交验收", async ({ page }) => {
  test.skip(!process.env.DATABASE_URL, "需要已迁移的 PostgreSQL 验证库");
  const email = `m2-${randomBytes(8).toString("hex")}@example.test`;
  const password = randomBytes(22).toString("hex");
  const { organizationId } = JSON.parse(execFileSync(process.execPath, [
    "scripts/account.mjs", "bootstrap", "--email", email, "--name", "流程管理员", "--organization", "M2 流程验收",
  ], { env: { ...process.env, ACCOUNT_PASSWORD: password }, encoding: "utf8" }));
  await page.goto("/");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "工作空间", exact: true })).toBeVisible();

  async function create(path: string, data: Record<string, string>) {
    const response = await page.request.post(path, {
      data, headers: { Origin: "http://127.0.0.1:3100" },
    });
    expect(response.status()).toBe(201);
    return response.json();
  }
  const spaces = "/api/orgs/" + organizationId + "/workspaces";
  const space = await create(spaces, { name: "验收团队" });
  const projects = spaces + "/" + space.id + "/projects";
  const project = await create(projects, { name: "发布日期" });
  await create(projects + "/" + project.id + "/tasks", { name: "交付检查" });
  const nav = page.getByRole("navigation", { name: "层级导航" });
  await nav.getByRole("button", { name: "工作空间", exact: true }).click();
  await page.getByRole("row").filter({ hasText: "验收团队" }).getByRole("button", { name: "周计划" }).click();
  await page.getByRole("button", { name: "引用已有任务" }).click();
  await page.getByLabel("现有任务").selectOption({ label: "发布日期 / 交付检查" });
  await page.getByLabel("预期交付").fill("发布时的验收标准");
  await page.getByRole("button", { name: "保存计划" }).click();
  await page.getByRole("button", { name: "发布周计划" }).click();
  const history = page.getByRole("region", { name: "周计划发布与历史" });
  await history.getByRole("button", { name: "查看 v1" }).click();
  const snapshot = history.getByRole("region", { name: "周计划 v1 冻结快照" });
  await expect(snapshot).toContainText("发布时的验收标准");
  await page.getByRole("row").filter({ hasText: "交付检查" }).getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByLabel("预期交付").fill("工作草稿的新标准");
  await page.getByRole("button", { name: "保存计划" }).click();
  await history.getByRole("button", { name: "查看 v1" }).click();
  await expect(snapshot).toContainText("发布时的验收标准");

  await nav.getByRole("button", { name: "项目", exact: true }).click();
  await page.getByRole("row").filter({ hasText: "发布日期" }).getByRole("button", { name: "进入" }).click();
  await page.getByRole("row").filter({ hasText: "交付检查" }).getByRole("button", { name: "详情" }).click();
  const deliveries = page.getByRole("region", { name: "任务交付与验收" });
  await deliveries.getByLabel("交付说明").fill("首次交付记录");
  await deliveries.getByLabel("交付凭据").fill("接口日志第一版");
  await deliveries.getByRole("button", { name: "提交交付", exact: true }).click();
  await deliveries.getByLabel(/审核意见/).fill("请增加状态回读凭据");
  await deliveries.getByRole("button", { name: "退回交付" }).click();
  await deliveries.getByLabel("交付说明").fill("已补充回读");
  await deliveries.getByLabel("交付凭据").fill("接口日志第二版");
  await deliveries.getByRole("button", { name: "补交并重新提交" }).click();
  await deliveries.getByRole("checkbox", { name: "我已核对交付凭据" }).check();
  await deliveries.getByRole("button", { name: "验收通过" }).click();
  await expect(deliveries.getByRole("article", { name: "交付 v2" })).toContainText("已验收");
  await expect(deliveries.getByRole("article", { name: "交付 v1" })).toContainText("请增加状态回读凭据");
});
