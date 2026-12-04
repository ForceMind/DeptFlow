import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseState, saveState, validPort } from "./deploy-state.mjs";

const file = "/state/deploy.env";
const ci = process.argv.includes("--ci-loopback");
const releaseImage = process.env.DEPLOY_RELEASE_IMAGE;
function loginIpHeader(saved, trustHttpsProxy) {
  const header = process.env.DEPTFLOW_LOGIN_IP_HEADER || saved || "none";
  if (!["none", "cf-connecting-ip", "x-deptflow-client-ip"].includes(header))
    throw new Error("DEPTFLOW_LOGIN_IP_HEADER 须为 none、cf-connecting-ip 或 x-deptflow-client-ip。");
  if (header !== "none" && trustHttpsProxy !== "true")
    throw new Error("按来源限流需要可信 HTTPS 反向代理。");
  return header;
}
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
    const saved = parseState(existing);
    if (saved.APP_PORT && !validPort(saved.APP_PORT)) throw new Error("已有 APP_PORT 无效。");
    if (saved.DEPLOY_CHECKOUT_ID && saved.DEPLOY_CHECKOUT_ID !== process.env.DEPLOY_CHECKOUT_ID)
      throw new Error("部署配置属于其他 checkout；已停止。");
    if (process.argv.includes("--save-port")) {
      const port = process.env.DEPLOY_SELECTED_PORT;
      if (!validPort(port) || (saved.APP_PORT && saved.APP_PORT !== port))
        throw new Error("实际端口与已有配置冲突；已停止，未改用其他端口。");
      saved.APP_PORT = port;
      await saveState(file, saved);
      console.log(`部署上游端口已保存：127.0.0.1:${port}`);
      process.exit(0);
    }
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
    saved.DEPLOY_CHECKOUT_ID ||= process.env.DEPLOY_CHECKOUT_ID;
    saved.DEPLOY_OWNED_RESOURCES ||= "false";
    saved.DEPTFLOW_AI_ENCRYPTION_KEY ||= randomBytes(32).toString("hex");
    saved.DEPTFLOW_LOGIN_IP_HEADER = loginIpHeader(saved.DEPTFLOW_LOGIN_IP_HEADER, saved.TRUST_HTTPS_PROXY);
    if (!["true", "false"].includes(saved.DEPLOY_OWNED_RESOURCES)) throw new Error("部署资源归属标记无效。");
    if (!/^[0-9a-f]{64}$/.test(saved.DEPTFLOW_AI_ENCRYPTION_KEY)) throw new Error("已有 AI 加密密钥格式无效。");
    if (!/^[0-9a-f]{64}$/.test(saved.DEPLOY_CHECKOUT_ID)) throw new Error("缺少 checkout 标识。");
    if (releaseImage) saved.DEPLOY_RELEASE_IMAGE = releaseImage;
    await saveState(file, saved);
    console.log("沿用已有部署配置；保留数据库凭据与现有 AI 密钥，仅补齐缺失的部署元数据。");
  } else {
    if (process.argv.includes("--save-port")) throw new Error("端口保存前须先创建部署配置。");
    // Production leaves published=0 for Docker's atomic allocation. The CI-only
    // HTTP origin already fixes its own port and remains backward compatible.
    const port = process.env.APP_PORT || (ci ? new URL(process.env.APP_ORIGIN).port : "");
    if ((port && !validPort(port)) || (ci && !port))
      throw new Error("APP_PORT 须为 1024–65535。");
    const origin = process.env.APP_ORIGIN;
    originValid(origin, port);
    const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new Error("首次部署须提供有效 ADMIN_EMAIL。");
    const encodeName = (key) => {
      const value = process.env[key]?.trim();
      if (!value || [...value].length > 120) throw new Error(`${key} 须为 1–120 字符。`);
      return Buffer.from(value).toString("base64");
    };
    const migrationPassword = randomBytes(32).toString("hex");
    const appPassword = randomBytes(32).toString("hex");
    const checkout = process.env.DEPLOY_CHECKOUT_ID;
    if (!/^[0-9a-f]{64}$/.test(checkout)) throw new Error("缺少 checkout 标识。");
    const project = process.env.DEPLOY_PROJECT || `deptflow-${checkout.slice(0, 12)}`;
    const image = process.env.DEPLOY_IMAGE || `deptflow-${checkout.slice(0, 12)}:local`;
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(project) || !/^[a-zA-Z0-9][a-zA-Z0-9/_.:-]*$/.test(image))
      throw new Error("DEPLOY_PROJECT 或 DEPLOY_IMAGE 格式无效。");
    const values = {
      DEPLOY_PROJECT: project, DEPLOY_IMAGE: image, DEPLOY_CHECKOUT_ID: checkout, APP_PORT: port, APP_ORIGIN: origin,
      DEPLOY_OWNED_RESOURCES: "true",
      DEPTFLOW_AI_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
      SESSION_ALLOW_INSECURE_LOOPBACK: ci ? "true" : "false",
      TRUST_HTTPS_PROXY: ci ? "false" : "true",
      DEPTFLOW_LOGIN_IP_HEADER: loginIpHeader(undefined, ci ? "false" : "true"),
      POSTGRES_PASSWORD: randomBytes(32).toString("hex"),
      MIGRATION_PASSWORD: migrationPassword, APP_PASSWORD: appPassword,
      MIGRATION_DATABASE_URL: `postgresql://deptflow_migrate:${migrationPassword}@db:5432/deptflow`,
      DATABASE_URL: `postgresql://deptflow_app:${appPassword}@db:5432/deptflow`,
      ADMIN_EMAIL_B64: Buffer.from(email).toString("base64"),
      ADMIN_NAME_B64: encodeName("ADMIN_NAME"), ORGANIZATION_NAME_B64: encodeName("ORGANIZATION_NAME"),
    };
    if (releaseImage) values.DEPLOY_RELEASE_IMAGE = releaseImage;
    await saveState(file, values);
    console.log("部署配置已创建（0600）；数据库凭据未输出。");
  }
} catch (error) {
  console.error(error instanceof TypeError ? "APP_ORIGIN 无效或缺失。" : error.message);
  process.exitCode = 1;
}
