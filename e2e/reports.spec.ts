import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

async function downloadMarkdown(page: Page): Promise<string> {
  const pending = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "导出 Markdown", exact: true })
    .click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(
    /DeptFlow-W48-department-v\d+\.md/,
  );
  const path = await download.path();
  expect(path).not.toBeNull();
  return readFile(path!, "utf8");
}

test("成员原文修订、人工核对与三类报告独立审核导出", async ({ page }) => {
  await page.goto("/demo#reports");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("周报中心");
  await page.getByRole("button", { name: "录入成员周报", exact: true }).click();
  await expect(page).toHaveURL(/#reports$/);
  await page.getByLabel("报告成员", { exact: true }).selectOption("江澈");
  await page
    .getByLabel("成员原文（每个非空行为一段）", { exact: true })
    .fill(
      "本周交付：登录联调测试清单已更新，示例修订 R2。\n阻塞与协调：登录联调环境仍未开放，需要协调开放时间。\n下周计划：补齐登录与重连验证。",
    );
  await page
    .getByRole("button", { name: "保存原文并提取", exact: true })
    .click();
  await expect(page.locator("main").getByRole("status")).toContainText("新版本");
  const review = page.getByRole("region", { name: "成员周报核对" });
  await expect(
    review.getByText("B002 · 原稿 v2", { exact: true }),
  ).toBeVisible();
  await review.getByLabel("原文版本", { exact: true }).selectOption("江澈-v1");
  await expect(
    review.getByText("历史原文仅供追溯。请切回最新版本核对。"),
  ).toBeVisible();
  await review.getByLabel("原文版本", { exact: true }).selectOption("latest");
  await page
    .getByRole("button", { name: "生成此报告草稿", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "人工审核当前版本", exact: true }),
  ).toBeDisabled();
  await expect(page.getByText(/尚有 7 项未核对/)).toBeVisible();

  const findings = review.locator(".report-finding");
  await expect(findings).toHaveCount(3);
  await findings
    .nth(0)
    .getByLabel("段落 1 关联任务", { exact: true })
    .selectOption("login");
  await findings
    .nth(0)
    .getByRole("button", { name: "确认关联", exact: true })
    .click();
  await findings
    .nth(1)
    .getByRole("button", { name: "暂缓处理", exact: true })
    .click();
  await expect(findings.nth(1).locator(".badge")).toHaveText("暂缓处理");
  await findings
    .nth(2)
    .getByRole("button", { name: "确认关联", exact: true })
    .click();
  await page
    .locator(".report-members")
    .getByRole("button", { name: /林禾/ })
    .click();
  await expect(findings).toHaveCount(2);
  await findings
    .nth(0)
    .getByRole("button", { name: "确认关联", exact: true })
    .click();
  await findings
    .nth(1)
    .getByRole("button", { name: "确认关联", exact: true })
    .click();
  await page
    .locator(".report-members")
    .getByRole("button", { name: /宋遥/ })
    .click();
  await expect(findings).toHaveCount(2);
  await findings
    .nth(0)
    .getByRole("button", { name: "确认关联", exact: true })
    .click();
  await findings
    .nth(1)
    .getByRole("button", { name: "确认关联", exact: true })
    .click();

  await page
    .getByRole("button", { name: "重新生成此报告草稿", exact: true })
    .click();
  const editor = page.getByLabel(/^部门工作周报 · 当前草稿 v/);
  const generated = await editor.inputValue();
  expect(generated).toContain("江澈周报 v2 · 段落 02");
  expect(generated).toContain("[暂缓核实]");
  await editor.fill(`${generated}\n\n人工补充：示例审核说明 VERIFIED-R48。`);
  await page.getByRole("button", { name: "保存编辑", exact: true }).click();
  await page.getByRole("checkbox", { name: /我已核对来源/ }).check();
  await page
    .getByRole("button", { name: "人工审核当前版本", exact: true })
    .click();
  const approved = await downloadMarkdown(page);
  expect(approved).toContain("VERIFIED-R48");
  expect(approved).toContain("已人工审核");
  expect(approved).toContain("登录联调环境仍未开放");
  expect(approved).toContain("[暂缓核实]");

  await editor.fill(`${await editor.inputValue()}\n未审核草稿 ONLY-DRAFT。`);
  await page.getByRole("button", { name: "保存编辑", exact: true }).click();
  const oldSnapshot = await downloadMarkdown(page);
  expect(oldSnapshot).toContain("VERIFIED-R48");
  expect(oldSnapshot).not.toContain("ONLY-DRAFT");

  await page
    .getByRole("button", { name: "负责人个人周报", exact: true })
    .click();
  await page
    .getByRole("button", { name: "生成此报告草稿", exact: true })
    .click();
  await expect(page.getByLabel(/^负责人个人周报 · 当前草稿 v/)).toHaveValue(
    /暂无独立贡献依据/,
  );
  await expect(
    page.getByRole("button", { name: "导出 Markdown", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "内部管理分析报告", exact: true })
    .click();
  await page
    .getByRole("button", { name: "生成此报告草稿", exact: true })
    .click();
  await expect(page.getByLabel(/^内部管理分析报告 · 当前草稿 v/)).toHaveValue(
    /核对接收范围/,
  );
  await expect(
    page.getByRole("button", { name: "导出 Markdown", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: /部门工作周报 · 已有审核版/ }).click();
  expect(await downloadMarkdown(page)).toBe(oldSnapshot);
});
