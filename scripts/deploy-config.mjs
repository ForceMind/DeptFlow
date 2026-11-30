import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const file = "/state/deploy.env";
const ci = process.argv.includes("--ci-loopback");
const originValid = (value, port) => {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const dnsName = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(url.hostname);
  if (url.origin !== value || url.username || url.password ||
      (ci ? !(url.protocol === "http:" && loopback && url.port === port)
          : !(url.protocol === "https:" && !loopback && dnsName)))
    throw new Error("生产 APP_ORIGIN 须为真实域名的 HTTPS origin；CI 仅允许显式回环 HTTP origin。");
};
try {
  let existing;
  try { existing = await readFile(file, "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (existing !== undefined) {
    const saved = Object.fromEntries(existing.trim().split("\n").map((line) => {
      const index = line.indexOf("=");
      return [line.slice(0, index), line.slice(index + 1)];
    }));
    originValid(saved.APP_ORIGIN, saved.APP_PORT);
    const inputs = {
      APP_ORIGIN: process.env.APP_ORIGIN,
      APP_PORT: process.env.APP_PORT,
      DEPLOY_PROJECT: process.env.DEPLOY_PROJECT,
      DEPLOY_IMAGE: process.env.DEPLOY_IMAGE,
      ADMIN_EMAIL_B64: process.env.ADMIN_EMAIL?.trim().toLowerCase() && Buffer.from(process.env.ADMIN_EMAIL.trim().toLowerCase()).toString("base64"),
      ADMIN_NAME_B64: process.env.ADMIN_NAME && Buffer.from(process.env.ADMIN_NAME.trim()).toString("base64"),
      ORGANIZATION_NAME_B64: process.env.ORGANIZATION_NAME && Buffer.from(process.env.ORGANIZATION_NAME.trim()).toString("base64"),
    };
    for (const [key, value] of Object.entries(inputs))
      if (value && value !== saved[key]) throw new Error(`已有配置 ${key} 与本次输入不同；为避免覆盖部署，已停止。`);
    console.log("沿用已有部署配置；未生成或轮换凭据。");
  } else {
    const port = process.env.APP_PORT || "3000";
    if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
      throw new Error("APP_PORT 须为 1024–65535。");
    const origin = process.env.APP_ORIGIN;
    originValid(origin, port);
    const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new Error("首次部署须提供有效 ADMIN_EMAIL。");
    const encodeName = (key) => {
      const value = process.env[key]?.trim();
      if (!value || value.length > 120) throw new Error(`${key} 须为 1–120 字符。`);
      return Buffer.from(value).toString("base64");
    };
    const migrationPassword = randomBytes(32).toString("hex");
    const appPassword = randomBytes(32).toString("hex");
    const project = process.env.DEPLOY_PROJECT || "deptflow";
    const image = process.env.DEPLOY_IMAGE || "deptflow:local";
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(project) || !/^[a-zA-Z0-9][a-zA-Z0-9/_.:-]*$/.test(image))
      throw new Error("DEPLOY_PROJECT 或 DEPLOY_IMAGE 格式无效。");
    const values = {
      DEPLOY_PROJECT: project, DEPLOY_IMAGE: image, APP_PORT: port, APP_ORIGIN: origin,
      SESSION_ALLOW_INSECURE_LOOPBACK: ci ? "true" : "false",
      TRUST_HTTPS_PROXY: ci ? "false" : "true",
      POSTGRES_PASSWORD: randomBytes(32).toString("hex"),
      MIGRATION_PASSWORD: migrationPassword, APP_PASSWORD: appPassword,
      MIGRATION_DATABASE_URL: `postgresql://deptflow_migrate:${migrationPassword}@db:5432/deptflow`,
      DATABASE_URL: `postgresql://deptflow_app:${appPassword}@db:5432/deptflow`,
      ADMIN_EMAIL_B64: Buffer.from(email).toString("base64"),
      ADMIN_NAME_B64: encodeName("ADMIN_NAME"), ORGANIZATION_NAME_B64: encodeName("ORGANIZATION_NAME"),
    };
    await writeFile(file, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(""), { flag: "wx", mode: 0o600 });
    console.log("部署配置已创建（0600）；数据库凭据未输出。");
  }
} catch (error) {
  console.error(error instanceof TypeError ? "APP_ORIGIN 无效或缺失。" : error.message);
  process.exitCode = 1;
}
