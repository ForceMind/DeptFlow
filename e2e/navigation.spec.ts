import { expect, test } from "@playwright/test";

test("项目筛选、详情和历史导航保留上下文", async ({ page }) => {
  await page.goto("/demo#projects");
  await page.getByLabel("项目名称", { exact: true }).fill("游戏中心");
  await page
    .locator("main")
    .getByRole("link", { name: /游戏中心.*江澈/ })
    .click();
  await expect(
    page.getByRole("heading", { name: "游戏中心", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel("项目名称", { exact: true })).toHaveValue(
    "游戏中心",
  );
  await page.goForward();
  await expect(
    page.getByRole("heading", { name: "游戏中心", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "切换深色主题" }).click();
  await expect(page.locator(".workspace")).toHaveAttribute(
    "data-theme",
    "dark",
  );
});

test("九个入口可独立访问，窄屏导航可操作", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [route, title] of [
    ["dashboard", "管理驾驶舱"],
    ["projects", "项目列表"],
    ["project/center", "游戏中心"],
    ["tasks", "任务看板"],
    ["planning", "周计划管理"],
    ["reports", "周报中心"],
    ["member", "成员详情"],
    ["copilot", "AI 管理助手"],
    ["risks", "风险与问题"],
  ]) {
    await page.goto("/demo#" + route);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
  }
  await page.getByRole("button", { name: "打开导航" }).click();
  await page
    .getByRole("navigation", { name: "全局导航" })
    .getByRole("link", { name: "驾驶舱" })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "管理驾驶舱",
  );
});
