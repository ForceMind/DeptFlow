import { expect, test } from "@playwright/test";

test("大厅原型从已有任务进入周计划，退回补交验收并回读成果归属", async ({
  page,
}) => {
  await page.goto("/demo#planning");
  await expect(
    page.getByRole("heading", { name: "周计划管理", exact: true }),
  ).toBeVisible();
  await page.getByLabel("选择已有任务").selectOption("lobby");
  await page.getByRole("button", { name: "引用任务", exact: true }).click();
  const draftRow = page.locator('tr[data-task-id="lobby"]');
  await expect(draftRow).toContainText("林禾");
  await page
    .getByLabel("大厅入口原型评审预期交付", { exact: true })
    .fill("大厅入口评审稿 v1");
  await page
    .getByLabel("大厅入口原型评审验收标准", { exact: true })
    .fill("有签认的大厅入口评审记录");
  await page
    .getByLabel("大厅入口原型评审计划截止日期", { exact: true })
    .fill("2026-11-26");
  await page
    .getByRole("button", { name: "发布周计划 v1", exact: true })
    .click();
  await expect(page.locator("main").getByRole("status")).toContainText("已发布并冻结快照");
  await page.getByRole("button", { name: "引用任务", exact: true }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("已引用");
  await page
    .getByRole("button", { name: "历史快照（1）", exact: true })
    .click();
  const snapshotRow = page
    .getByRole("row")
    .filter({ hasText: "大厅入口原型评审" });
  await expect(snapshotRow).toContainText("进行中");
  await expect(snapshotRow).toContainText("2026-11-26");
  await expect(snapshotRow).toContainText("有签认的大厅入口评审记录");
  await page.getByRole("button", { name: "查看交付验收", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "任务看板", exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("交付说明", { exact: true })
    .fill("大厅入口原型已提交评审");
  await page.getByRole("button", { name: "提交交付", exact: true }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("交付凭据");
  await expect(page.getByLabel("交付说明", { exact: true })).toHaveValue(
    "大厅入口原型已提交评审",
  );
  await page
    .getByLabel("交付凭据", { exact: true })
    .fill("示例原型评审稿 v1，尚缺签认");
  await page.getByRole("button", { name: "提交交付", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "许知远 · 待人工验收", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "退回交付", exact: true }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("退回理由");
  await page
    .getByLabel("退回理由", { exact: true })
    .fill("缺少评审签认，请补交签认记录");
  await page.getByRole("button", { name: "退回交付", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "补交交付", exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("交付说明", { exact: true })
    .fill("大厅入口原型评审完成，补齐签认");
  await page
    .getByLabel("交付凭据", { exact: true })
    .fill("示例大厅入口签认评审记录 v2，评审人已签认");
  await page
    .getByRole("button", { name: "补交并重新提交", exact: true })
    .click();
  await page.getByRole("button", { name: "验收通过", exact: true }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("勾选确认");
  await page.getByLabel("我已对照验收标准核对凭据", { exact: true }).check();
  await page.getByRole("button", { name: "验收通过", exact: true }).click();
  await expect(page.locator("main").getByRole("status")).toContainText("交付归属林禾");
  await expect(
    page.getByRole("heading", {
      name: "交付与审核记录 · 2 个版本",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("退回理由：缺少评审签认，请补交签认记录", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "查看周计划与实际", exact: true })
    .click();
  const comparison = page.getByRole("region", {
    name: "计划与实际",
    exact: true,
  });
  const actualRow = comparison
    .getByRole("row")
    .filter({ hasText: "大厅入口原型评审" });
  await expect(actualRow).toContainText("按期验收");
  await expect(actualRow).toContainText("示例大厅入口签认评审记录 v2");
  await page
    .getByRole("button", { name: "历史快照（1）", exact: true })
    .click();
  await expect(
    page.getByRole("row").filter({ hasText: "大厅入口原型评审" }),
  ).toContainText("进行中");
  await page.getByRole("link", { name: "驾驶舱", exact: true }).click();
  const delivery = page
    .getByRole("link")
    .filter({ hasText: "大厅入口原型评审" });
  await expect(delivery).toContainText("林禾");
  await expect(delivery).toContainText("示例大厅入口签认评审记录 v2");
});

test("未验收依赖不能开始，错误保留任务状态", async ({ page }) => {
  await page.goto("/demo#tasks/fallback");
  await expect(
    page.getByRole("heading", { name: "复核异常回退记录", exact: true }),
  ).toBeVisible();
  await page.getByLabel("更改状态", { exact: true }).selectOption("进行中");
  await page.getByRole("button", { name: "保存任务状态", exact: true }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("前置任务尚未验收");
  const detail = page.getByRole("region", {
    name: "复核异常回退记录",
    exact: true,
  });
  await expect(
    detail.locator(".badge").filter({ hasText: /^待开始$/ }),
  ).toBeVisible();
});
