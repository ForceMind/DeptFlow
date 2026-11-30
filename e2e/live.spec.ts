import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const suffix = randomBytes(8).toString("hex");
const email = `ui-${suffix}@example.test`;
const password = `Ui-${randomBytes(18).toString("hex")}`;

test.describe("真实工作台", () => {
  test.skip(!process.env.DATABASE_URL, "需要已迁移的临时 PostgreSQL 数据库");
  test.beforeAll(() => {
    execFileSync(
      process.execPath,
      [
        "scripts/account.mjs",
        "bootstrap",
        "--email",
        email,
        "--name",
        "浏览器验收",
        "--organization",
        "UI 验收",
      ],
      {
        env: { ...process.env, ACCOUNT_PASSWORD: password },
        stdio: "pipe",
      },
    );
  });

  test("登录、层级 CRUD、跨标签冲突与重新读取", async ({ page, context }) => {
    const create = async (label: string, name: string) => {
      await page.getByRole("button", { name: `新建${label}` }).click();
      await page.getByLabel("名称", { exact: true }).fill(name);
      await page.getByLabel("描述", { exact: true }).fill(`${name}描述`);
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "保存成功" }),
      ).toBeVisible();
      await expect(
        page.getByRole("row").filter({ hasText: name }),
      ).toBeVisible();
    };
    const enter = async (target: Page, name: string) => {
      await target
        .getByRole("row")
        .filter({ hasText: name })
        .getByRole("button", { name: "进入" })
        .click();
    };
    await page.goto("/");
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill("incorrect-test-password");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const message = page.getByRole("main").getByRole("alert");
    await expect(message).toContainText("邮箱或密码不正确");
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "工作空间", exact: true }),
    ).toBeVisible();
    await create("工作空间", "验收空间");
    await page
      .getByRole("navigation", { name: "层级导航" })
      .getByRole("button", { name: "工作空间", exact: true })
      .click();
    await enter(page, "验收空间");
    await create("项目", "验收项目");
    await enter(page, "验收项目");
    await create("任务", "验收任务");
    const taskRow = page.getByRole("row").filter({ hasText: "验收任务" });
    await taskRow.getByRole("button", { name: "详情" }).click();
    await expect(page.getByRole("heading", { name: "验收任务" })).toBeVisible();
    await expect(taskRow).toBeVisible();
    await page
      .getByRole("row")
      .filter({ hasText: "验收任务" })
      .getByRole("button", { name: "编辑" })
      .click();
    await page
      .getByLabel("状态", { exact: true })
      .selectOption({ label: "进行中" });
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByRole("row").filter({ hasText: "验收任务" }),
    ).toContainText("进行中");

    await page.reload();
    await enter(page, "验收空间");
    await enter(page, "验收项目");
    await expect(
      page.getByRole("row").filter({ hasText: "验收任务" }),
    ).toContainText("进行中");
    await page
      .getByRole("row")
      .filter({ hasText: "验收任务" })
      .getByRole("button", { name: "编辑" })
      .click();
    await page.getByLabel("描述", { exact: true }).fill("本标签尚未保存的内容");

    const other = await context.newPage();
    await other.goto("/");
    await enter(other, "验收空间");
    await enter(other, "验收项目");
    await other
      .getByRole("row")
      .filter({ hasText: "验收任务" })
      .getByRole("button", { name: "编辑" })
      .click();
    await other
      .getByLabel("状态", { exact: true })
      .selectOption({ label: "已完成" });
    await other.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      other.getByRole("row").filter({ hasText: "验收任务" }),
    ).toContainText("已完成");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(message).toContainText("数据已发生变化");
    await expect(page.getByLabel("描述", { exact: true })).toHaveValue(
      "本标签尚未保存的内容",
    );
    await page.getByRole("button", { name: "重新加载" }).click();
    await expect(
      page.getByRole("row").filter({ hasText: "验收任务" }),
    ).toContainText("已完成");
    await page
      .getByRole("row")
      .filter({ hasText: "验收任务" })
      .getByRole("button", { name: "删除" })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "确认删除" })
      .click();
    await expect(
      page.getByRole("row").filter({ hasText: "验收任务" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "退出" }).click();
    await expect(
      page.getByRole("heading", { name: "登录工作空间" }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "登录工作空间" }),
    ).toBeVisible();
    await other.close();
  });
});
