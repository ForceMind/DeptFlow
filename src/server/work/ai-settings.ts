import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "../db";
import { HttpError, readJson } from "../http";
import { normalizeBaseUrl } from "./ai-egress";
import { analysisConfig, analysisEndpoint, type AnalysisConfig } from "./report-analysis-provider";
import { orgRole } from "./service";

const defaultBaseUrl = "https://api.openai.com/v1";
const inputSchema = z.object({
  baseUrl: z.string().trim().min(1).max(2048), model: z.string().trim().min(1).max(200),
  key: z.string().max(8192).optional(), clearKey: z.literal(true).optional(),
  revision: z.number().int().min(0).max(2147483646),
}).strict().refine((value) => !(value.clearKey && value.key?.trim()));
type SettingsRow = { revision: number; baseUrl: string; model: string; keyCiphertext: string | null };
export type SettingsView = { baseUrl: string; model: string; keyConfigured: boolean; revision: number; source: "custom" | "environment" | "none" };
type Env = Readonly<Record<string, string | undefined>>;

function encryptionKey(env: Env): Buffer {
  const encoded = env.DEPTFLOW_AI_ENCRYPTION_KEY;
  if (!encoded || !/^[0-9a-f]{64}$/i.test(encoded)) throw new HttpError(503, "服务器尚未配置有效的 AI 配置加密密钥。");
  return Buffer.from(encoded, "hex");
}
export function encryptAiKey(key: string, org: string, baseUrl: string, env: Env = process.env): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(env), nonce);
  cipher.setAAD(Buffer.from(JSON.stringify([org, baseUrl])));
  const encrypted = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return ["v1", nonce.toString("hex"), cipher.getAuthTag().toString("hex"), encrypted.toString("hex")].join(":");
}
export function decryptAiKey(value: string, org: string, baseUrl: string, env: Env = process.env): string {
  const key = encryptionKey(env);
  try {
    const [version, nonce, tag, ciphertext, extra] = value.split(":");
    if (version !== "v1" || extra !== undefined || !/^[0-9a-f]{24}$/.test(nonce) || !/^[0-9a-f]{32}$/.test(tag)
      || !/^(?:[0-9a-f]{2})+$/.test(ciphertext)) throw new Error("invalid encrypted key");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "hex"));
    decipher.setAAD(Buffer.from(JSON.stringify([org, baseUrl])));
    decipher.setAuthTag(Buffer.from(tag, "hex"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "hex")), decipher.final()]).toString("utf8");
  } catch { throw new HttpError(503, "AI 配置密钥无法读取，请组织管理员重新保存密钥。"); }
}
async function latestSettings(db: PoolClient, org: string): Promise<SettingsRow | null> {
  return (await db.query<SettingsRow>(`SELECT s.revision,s.base_url AS "baseUrl",s.model,k.key_ciphertext AS "keyCiphertext"
    FROM organization_ai_settings s LEFT JOIN organization_ai_secrets k USING (organization_id)
    WHERE s.organization_id=$1 ORDER BY s.revision DESC LIMIT 1`, [org])).rows[0] ?? null;
}
function view(row: SettingsRow | null, env: Env = process.env): SettingsView {
  if (row) return { baseUrl: row.baseUrl, model: row.model, keyConfigured: Boolean(row.keyCiphertext), revision: row.revision, source: "custom" };
  const configured = analysisConfig(env);
  return { baseUrl: defaultBaseUrl, model: configured?.model ?? "", keyConfigured: Boolean(configured), revision: 0, source: configured ? "environment" : "none" };
}
export async function legacyAiSettingsView(db: PoolClient, org: string): Promise<SettingsView> {
  return view(await latestSettings(db, org));
}
export async function resolvedAiSettings(db: PoolClient, org: string) {
  const row = await latestSettings(db, org);
  const visible = view(row);
  const config: AnalysisConfig | null = row
    ? (row.keyCiphertext ? { baseUrl: row.baseUrl, model: row.model, key: decryptAiKey(row.keyCiphertext, org, row.baseUrl) } : null)
    : analysisConfig();
  const fingerprint = config ? createHash("sha256").update(JSON.stringify(row
    ? [org, row.revision, analysisEndpoint(config), config.model]
    : [analysisEndpoint(config), config.model, config.key])).digest("hex") : null;
  return { visible, config, fingerprint };
}

export async function aiSettings(request: Request, actor: string, org: string): Promise<SettingsView> {
  if (!["GET", "PATCH"].includes(request.method)) throw new HttpError(405, "此资源不支持该操作。");
  const input = request.method === "PATCH" ? inputSchema.parse(await readJson(request)) : null;
  const baseUrl = input ? normalizeBaseUrl(input.baseUrl) : null;
  const replacement = input?.key?.trim();
  if (replacement && /[\r\n\x00-\x1f\x7f]/.test(replacement)) throw new HttpError(400, "API key 包含无效字符。");
  return transaction(async (db) => {
    // Use the same organization lock as authorization and extraction commits.
    if (request.method === "PATCH") await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`report-ai:${org}`]);
    if (await orgRole(db, org, actor) !== "admin") throw new HttpError(403, "仅组织管理员可管理 AI 配置。");
    const previous = await latestSettings(db, org);
    if (!input || !baseUrl) return view(previous);
    if (input.revision !== (previous?.revision ?? 0)) throw new HttpError(409, "AI 配置已变化，请刷新后重新核对。");
    const visible = view(previous);
    if (baseUrl !== visible.baseUrl && visible.keyConfigured && !replacement && !input.clearKey)
      throw new HttpError(400, "更换 Base URL 时必须输入新 API key，或明确清除密钥以保持关闭。");
    const key = input.clearKey ? null : replacement || (!previous ? analysisConfig()?.key : null);
    const saved: SettingsRow = { revision: input.revision + 1, baseUrl, model: input.model,
      keyCiphertext: input.clearKey ? null : key ? encryptAiKey(key, org, baseUrl) : previous?.keyCiphertext ?? null };
    if (input.clearKey) await db.query("DELETE FROM organization_ai_secrets WHERE organization_id=$1", [org]);
    else if (key) await db.query(`INSERT INTO organization_ai_secrets(organization_id,key_ciphertext) VALUES($1,$2)
      ON CONFLICT (organization_id) DO UPDATE SET key_ciphertext=EXCLUDED.key_ciphertext`, [org, saved.keyCiphertext]);
    await db.query(`INSERT INTO organization_ai_settings(organization_id,revision,base_url,model,key_configured,key_action,changed_by)
      VALUES($1,$2,$3,$4,$5,$6,$7)`, [org, saved.revision, saved.baseUrl, saved.model, Boolean(saved.keyCiphertext), input.clearKey ? "clear" : key ? "replace" : "keep", actor]);
    return view(saved);
  });
}
