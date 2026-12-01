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
  const open = () => page.getByRole("navigation", { name: "层级导航" })
    .getByRole("button", { name: "AI 配置", exact: true }).click();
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
