import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const suffix = randomBytes(8).toString("hex");
const ownerEmail = `manage-${suffix}@example.test`;
const memberEmail = `member-${suffix}@example.test`;
const password = randomBytes(22).toString("hex");

async function signIn(page: Page, email: string) {
  await page.goto("/");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "工作空间", exact: true }),
  ).toBeVisible();
}

test.describe("M1 成员与工作进度", () => {
  test.skip(!process.env.DATABASE_URL, "需要已迁移的临时 PostgreSQL 数据库");
  test.beforeAll(() => {
    execFileSync(
      process.execPath,
      [
        "scripts/account.mjs",
        "bootstrap",
        "--email",
        ownerEmail,
        "--name",
        "管理者",
        "--organization",
        "M1 进度验收",
      ],
      { env: { ...process.env, ACCOUNT_PASSWORD: password }, stdio: "pipe" },
    );
  });

  test("成员空间权限、里程碑和周计划在真实驾驶舱回读", async ({
    page,
    browser,
  }) => {
    const nav = page.getByRole("navigation", { name: "层级导航" });
    const row = (name: string) =>
      page.getByRole("row").filter({ hasText: name });
    async function create(label: string, title: string, dueOn?: string) {
      await page.getByRole("button", { name: "新建" + label }).click();
      await page.getByLabel("名称", { exact: true }).fill(title);
      if (dueOn) await page.getByLabel("到期日期").fill(dueOn);
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(row(title)).toBeVisible();
    }
    await signIn(page, ownerEmail);
    await create("工作空间", "协作空间");
    await create("工作空间", "内部空间");
    await row("协作空间").getByRole("button", { name: "进入" }).click();
    await create("项目", "版本研发");
    await row("版本研发").getByRole("button", { name: "里程碑" }).click();
    await create("里程碑", "版本验收", "2020-01-01");
    await nav.getByRole("button", { name: "任务", exact: true }).click();
    await create("任务", "验收演练");
    await row("验收演练")
      .getByRole("button", { name: "编辑", exact: true })
      .click();
    await page.getByLabel("状态", { exact: true }).selectOption("已完成");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(row("验收演练")).toContainText("已完成");

    await nav.getByRole("button", { name: "周计划", exact: true }).click();
    await page.getByRole("button", { name: "引用已有任务" }).click();
    await page
      .getByLabel("现有任务")
      .selectOption({ label: "版本研发 / 验收演练" });
    await page.getByLabel("预期交付").fill("对照正式发布清单");
    await page.getByRole("button", { name: "保存计划" }).click();
    await expect(row("验收演练")).toContainText("对照正式发布清单");

    await nav.getByRole("button", { name: "成员管理" }).click();
    await page.getByLabel("成员姓名").fill("空间观察员");
    await page.getByLabel("成员邮箱").fill(memberEmail);
    await page.getByLabel("初始口令").fill(password);
    await page.getByRole("button", { name: "创建成员" }).click();
    await expect(row("空间观察员")).toContainText("无空间授权");
    await page
      .getByLabel("选择成员")
      .selectOption({ label: `空间观察员（${memberEmail}）` });
    await page.getByLabel("选择工作空间").selectOption({ label: "协作空间" });
    await page.getByLabel("空间权限").selectOption("viewer");
    await page.getByRole("button", { name: "保存授权" }).click();
    await expect(row("空间观察员")).toContainText("协作空间 · 只读");

    const member = await browser.newPage();
    try {
      await signIn(member, memberEmail);
      await expect(
        member.getByRole("button", { name: "成员管理" }),
      ).toHaveCount(0);
      await member.getByRole("button", { name: "驾驶舱" }).click();
      const visible = member.getByRole("row").filter({ hasText: "协作空间" });
      await expect(visible).toContainText("1 / 1");
      await expect(visible).toContainText("1 项逾期");
      await expect(member.getByText("内部空间", { exact: true })).toHaveCount(
        0,
      );
      await visible.getByRole("button", { name: "查看周计划" }).click();
      await expect(
        member.getByRole("row").filter({ hasText: "验收演练" }),
      ).toContainText("对照正式发布清单");
      await expect(
        member.getByRole("button", { name: "引用已有任务" }),
      ).toHaveCount(0);
      await page.getByLabel("空间权限").selectOption("");
      await page.getByRole("button", { name: "保存授权" }).click();
      await expect(row("空间观察员")).toContainText("无空间授权");
      await member.getByRole("button", { name: "驾驶舱" }).click();
      await expect(
        member.getByRole("heading", { name: "暂无可见工作空间" }),
      ).toBeVisible();
    } finally {
      await member.close();
    }
  });
});
