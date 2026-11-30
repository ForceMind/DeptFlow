import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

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

test("成员提交和修订周报，管理员审核并冻结汇总来源", async ({ page, browser }) => {
  test.skip(!process.env.DATABASE_URL, "需要已迁移的 PostgreSQL 验证库");
  const suffix = randomBytes(8).toString("hex");
  const admin = `summaries-${suffix}@example.test`;
  const member = `author-${suffix}@example.test`;
  const password = randomBytes(22).toString("hex");
  const fixture = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [
    "scripts/account.mjs", ...args,
  ], { env: { ...process.env, ACCOUNT_PASSWORD: password }, encoding: "utf8" }));
  const { organizationId } = fixture("bootstrap", "--email", admin, "--name", "周报审核人", "--organization", "周报流程验收");
  async function signIn(target: Page, email: string) {
    await target.goto("/");
    await target.getByLabel("邮箱").fill(email);
    await target.getByLabel("密码").fill(password);
    await target.getByRole("button", { name: "登录", exact: true }).click();
    await expect(target.getByRole("heading", { name: "工作空间", exact: true })).toBeVisible();
  }
  await signIn(page, admin);
  const workspace = await page.request.post("/api/orgs/" + organizationId + "/workspaces", {
    data: { name: "周报验收团队" }, headers: { Origin: "http://127.0.0.1:3100" },
  });
  expect(workspace.status()).toBe(201);
  fixture("member", "--email", member, "--name", "提交成员",
    "--organization", organizationId, "--role", "editor", "--workspace", (await workspace.json()).id);
  const author = await browser.newPage();
  try {
    await signIn(author, member);
    const openReports = (target: Page) => target.getByRole("row").filter({ hasText: "周报验收团队" })
      .getByRole("button", { name: "周报", exact: true }).click();
    await openReports(author);
    await author.getByLabel("周报正文", { exact: true }).fill("第一版成果原文");
    await author.getByRole("button", { name: "提交周报", exact: true }).click();
    await expect(author.getByRole("article", { name: "提交成员 周报 v1" })).toContainText("第一版成果原文");
    await expect(author.getByRole("region", { name: "固定来源周报" })).toHaveCount(0);

    await page.getByRole("navigation", { name: "层级导航" }).getByRole("button", { name: "工作空间", exact: true }).click();
    await openReports(page);
    const first = page.getByRole("article", { name: "提交成员 周报 v1" });
    await first.getByRole("button", { name: "审核周报" }).click();
    await page.getByLabel("审核意见（退回必填）", { exact: true }).fill("补充成果对应版本");
    await page.getByRole("button", { name: "退回周报", exact: true }).click();
    await expect(first).toContainText("补充成果对应版本");
    await author.reload();
    await openReports(author);
    await author.getByLabel("周报正文", { exact: true }).fill("第二版成果原文，已补充");
    await author.getByRole("button", { name: "提交周报修订" }).click();
    await expect(author.getByRole("article", { name: "提交成员 周报 v2" })).toContainText("第二版成果原文");

    await page.reload();
    await openReports(page);
    const second = page.getByRole("article", { name: "提交成员 周报 v2" });
    await second.getByRole("button", { name: "审核周报" }).click();
    await page.getByRole("button", { name: "审核通过", exact: true }).click();
    await page.getByLabel("部门周报正文", { exact: true }).fill("汇总采用成员第二版成果");
    await page.getByRole("button", { name: "保存部门工作周报" }).click();
    const summary = page.getByRole("article", { name: "部门工作周报 v1" });
    await expect(summary).toContainText("汇总采用成员第二版成果");
    await summary.getByText("查看固定来源（1）", { exact: true }).click();
    await expect(summary.getByText("第二版成果原文，已补充", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "负责人个人周报", exact: true }).click();
    await page.getByLabel("团队进展与下周安排", { exact: true }).fill("团队交付已回读");
    await page.getByLabel("本人履责与贡献", { exact: true }).fill("协调验收时段并核对版本");
    await page.getByRole("button", { name: "保存负责人个人周报" }).click();
    const personal = page.getByRole("article", { name: "负责人个人周报 v1" });
    await expect(personal).toContainText("协调验收时段并核对版本");
    await expect(personal).toContainText("团队交付已回读");
    await page.getByRole("button", { name: "部门工作周报", exact: true }).click();
    await expect(summary).toContainText("汇总采用成员第二版成果");
    await expect(summary).not.toContainText("协调验收时段并核对版本");
  } finally {
    await author.close();
  }
});
