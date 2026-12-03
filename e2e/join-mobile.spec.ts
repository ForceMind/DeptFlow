import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const mobile = { width: 390, height: 844 };

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
}

function makeAdmin(name: string) {
  const email = `mobile-${randomBytes(8).toString("hex")}@example.test`;
  const password = randomBytes(22).toString("hex");
  execFileSync(process.execPath, ["scripts/account.mjs", "bootstrap", "--email", email, "--name", "核验管理员", "--organization", name], {
    env: { ...process.env, ACCOUNT_PASSWORD: password }, stdio: "pipe",
  });
  return { email, password };
}

async function navigate(page: Page, label: string) {
  await page.getByRole("button", { name: "打开导航" }).click();
  await page.getByRole("navigation", { name: "层级导航" }).getByRole("button", { name: label, exact: true }).click();
  await expect(page.getByRole("button", { name: "打开导航" })).toBeFocused();
}

test("手机完成申请、核验发链接、激活和登录", async ({ page, browser, baseURL }) => {
  test.skip(!process.env.DATABASE_URL);
  const admin = makeAdmin("移动审批验收");
  const email = `new-${randomBytes(8).toString("hex")}@example.test`;
  const password = randomBytes(22).toString("hex");
  await page.setViewportSize(mobile);
  const applicantContext = await browser.newContext({ viewport: mobile, baseURL });
  try {
    const applicant = await applicantContext.newPage();
    await signIn(page, admin.email, admin.password);
    await navigate(page, "成员管理");
    await page.getByRole("button", { name: "加入审批", exact: true }).click();
    await page.getByRole("button", { name: "组织申请链接" }).click();
    await page.getByRole("button", { name: "生成 7 天申请链接" }).click();
    const joinUrl = page.getByLabel("申请链接", { exact: true });
    await expect(joinUrl).toHaveValue(/\/join#[\w-]+$/);
    await applicant.goto(await joinUrl.inputValue());
    await applicant.getByLabel("姓名").fill("手机新成员");
    await applicant.getByLabel("邮箱").fill(email);
    await applicant.getByRole("button", { name: "提交申请" }).click();
    await expect(applicant.getByRole("status").filter({ hasText: "等待管理员审核" })).toBeVisible();
    await page.getByRole("button", { name: "刷新申请" }).click();
    const application = page.getByRole("article", { name: "手机新成员的加入申请" });
    await expect(application.getByRole("button", { name: "批准加入" })).toBeDisabled();
    await application.getByLabel("我已核验申请人邮箱归属").check();
    await application.getByRole("button", { name: "批准加入" }).click();
    const activationUrl = page.getByLabel("激活链接", { exact: true });
    await expect(activationUrl).toHaveValue(/\/join\/activate#[\w-]+$/);
    await applicant.getByRole("button", { name: "查询申请状态" }).click();
    await expect(applicant.getByRole("status").filter({ hasText: "已批准" })).toBeVisible();
    await applicant.goto(await activationUrl.inputValue());
    await applicant.getByLabel("新密码", { exact: true }).fill(password);
    await applicant.getByLabel("确认新密码").fill(password);
    await applicant.getByRole("button", { name: "激活账号" }).click();
    await expect(applicant.getByRole("status")).toContainText("账号已激活");
    await signIn(applicant, email, password);
    await expect(applicant.getByRole("heading", { name: "工作空间", exact: true })).toBeVisible();
    await applicant.getByRole("button", { name: "打开导航" }).click();
    await expect(applicant.getByRole("dialog", { name: "工作台导航" })).toContainText(`v${version}`);
    await expect(applicant.getByRole("button", { name: "成员管理" })).toHaveCount(0);
    await applicant.keyboard.press("Escape");
    await expect(applicant.getByRole("button", { name: "打开导航" })).toBeFocused();
  } finally { await applicantContext.close(); }
});

test("手机进入项目、编辑任务并回到工作空间周报", async ({ page }) => {
  test.skip(!process.env.DATABASE_URL);
  const admin = makeAdmin("移动工作台验收");
  await page.setViewportSize(mobile);
  await signIn(page, admin.email, admin.password);
  async function create(label: string, name: string) {
    await page.getByRole("button", { name: `新建${label}` }).click();
    await page.getByLabel("名称", { exact: true }).fill(name);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "保存成功" })).toBeVisible();
  }
  await create("工作空间", "手机版空间");
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await create("项目", "手机版项目");
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await create("任务", "手机版任务");
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByLabel("状态", { exact: true }).selectOption({ label: "进行中" });
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".live-record-list")).toContainText("进行中");
  await navigate(page, "周报");
  await expect(page.getByRole("heading", { name: "周报中心", exact: true })).toBeVisible();
  const sizing = await page.locator("body").evaluate((body) => ({ width: body.scrollWidth, viewport: window.innerWidth }));
  expect(sizing.width).toBeLessThanOrEqual(sizing.viewport);
});
