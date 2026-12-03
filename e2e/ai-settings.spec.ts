import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";

test("管理员保存兼容服务、保留密钥和确认清除", async ({ page }) => {
  test.skip(!process.env.DATABASE_URL || process.env.DEPTFLOW_ACTIONS_AI_FIXTURE !== "1");
  const email = `ai-settings-${randomBytes(8).toString("hex")}@example.test`;
  const password = randomBytes(22).toString("hex");
  execFileSync(process.execPath, [
    "scripts/account.mjs", "bootstrap", "--email", email, "--name", "配置管理员",
    "--organization", "兼容 AI 配置验收",
  ], { env: { ...process.env, ACCOUNT_PASSWORD: password }, encoding: "utf8" });
  await page.goto("/");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  const open = async () => {
    await page.getByRole("navigation", { name: "层级导航" })
      .getByRole("button", { name: "AI 配置", exact: true }).click();
    await page.getByText("管理原有单配置", { exact: true }).click();
  };
  await open();
  const baseUrl = page.getByLabel("OpenAI 兼容地址");
  const model = page.getByLabel("模型 ID");
  const key = page.getByLabel("API Key");
  const save = page.getByRole("button", { name: "保存配置", exact: true });
  const clear = page.getByRole("button", { name: "清除密钥", exact: true });
  await baseUrl.fill("https://provider.example.test/v1");
  await model.fill("compatible-model");
  await key.fill("synthetic-key-only-for-ci");
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: /版本.*1/ })).toBeVisible();
  await expect(key).toHaveValue("");

  await page.reload();
  await open();
  await expect(baseUrl).toHaveValue("https://provider.example.test/v1");
  await expect(key).toHaveValue("");
  await model.fill("compatible-model-2");
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: /版本.*2/ })).toBeVisible();
  await clear.click();
  const dialog = page.getByRole("dialog", { name: "确认清除密钥？" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "确认清除密钥", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: /版本.*3/ })).toBeVisible();
  await expect(page.getByText("密钥未设置", { exact: true })).toBeVisible();
  await expect(clear).toBeDisabled();
  await key.fill("replacement-key-only-for-ci");
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: /版本.*4/ })).toBeVisible();
  await expect(key).toHaveValue("");
});

test("组织管理员可获取模型、测试、保存并分配给周报", async ({ page }) => {
  test.skip(!process.env.DATABASE_URL || process.env.DEPTFLOW_ACTIONS_AI_FIXTURE !== "1");
  const email = `ai-profiles-${randomBytes(8).toString("hex")}@example.test`;
  const password = randomBytes(22).toString("hex");
  execFileSync(process.execPath, ["scripts/account.mjs", "bootstrap", "--email", email, "--name", "配置管理员", "--organization", "模型分配验收"], {
    env: { ...process.env, ACCOUNT_PASSWORD: password }, stdio: "pipe",
  });
  await page.route("**/api/orgs/*/ai/model-list", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ baseUrl: "https://provider.example.test/v1", apiKey: "synthetic-ui-key" });
    await route.fulfill({ json: { modelIds: ["compatible-mini"], profileRevision: null } });
  });
  await page.route("**/api/orgs/*/ai/model-test", async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ modelId: "compatible-mini" });
    await route.fulfill({ json: { ok: true, modelId: "compatible-mini", latencyMs: 12, profileRevision: null } });
  });
  await page.goto("/");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  const aiNav = page.getByRole("navigation", { name: "层级导航" }).getByRole("button", { name: "AI 配置", exact: true });
  await aiNav.click();
  await page.getByRole("button", { name: "添加配置", exact: true }).click();
  const form = page.getByRole("region", { name: "连接详情" });
  await form.getByLabel("配置名称").fill("报告模型连接");
  await form.getByLabel("OpenAI 兼容地址").fill("https://provider.example.test/v1");
  await form.getByLabel("API Key").fill("synthetic-ui-key");
  await form.getByRole("button", { name: "获取模型列表" }).click();
  await form.getByRole("button", { name: "compatible-mini", exact: true }).click();
  await form.getByLabel("模型 ID", { exact: true }).fill("manual-model");
  await form.getByRole("button", { name: "添加模型" }).click();
  await form.getByRole("button", { name: "测试连接" }).click();
  await expect(form.getByRole("status").filter({ hasText: "测试通过" })).toBeVisible();
  await form.getByRole("button", { name: "保存配置" }).click();
  await expect(page.getByRole("status").filter({ hasText: "配置已保存" })).toBeVisible();
  await expect(form.getByLabel("API Key")).toHaveValue("");
  const assignment = page.getByRole("region", { name: "功能分配" });
  await assignment.getByLabel("周报使用的配置").selectOption({ label: "报告模型连接" });
  await assignment.getByLabel("周报使用的模型").selectOption("manual-model");
  await assignment.getByRole("button", { name: "保存功能分配" }).click();
  await expect(assignment.getByText("待在周报中授权")).toBeVisible();
  await page.reload();
  await aiNav.click();
  await expect(assignment.getByLabel("周报使用的模型")).toHaveValue("manual-model");
});
