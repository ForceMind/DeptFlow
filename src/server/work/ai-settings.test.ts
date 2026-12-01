import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiSettings, decryptAiKey, encryptAiKey, resolvedAiSettings } from "./ai-settings";
import type { PoolClient } from "pg";

const mock = vi.hoisted(() => ({ query: vi.fn(), role: vi.fn() }));
vi.mock("../db", () => ({ transaction: (work: (db: unknown) => unknown) => work({ query: mock.query }) }));
vi.mock("./service", () => ({ orgRole: (...args: unknown[]) => mock.role(...args) }));
const baseUrl = "https://gateway.example.com/v1";
const org = "organization-one";
const actor = "administrator";
const env = { DEPTFLOW_AI_ENCRYPTION_KEY: "12".repeat(32) };
let row: { revision: number; baseUrl: string; model: string; keyCiphertext: string | null } | null;
let ciphertext: string | null;
afterEach(() => { vi.unstubAllEnvs(); });
function patch(input: Record<string, unknown>) {
  return new Request("https://app.example.com/api/orgs/org/ai-settings", { method: "PATCH",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ baseUrl, model: "model-one", revision: 0, ...input }) });
}
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("DEPTFLOW_AI_ENCRYPTION_KEY", env.DEPTFLOW_AI_ENCRYPTION_KEY);
  vi.stubEnv("DEPTFLOW_OPENAI_API_KEY", "");
  vi.stubEnv("DEPTFLOW_OPENAI_MODEL", "");
  row = null;
  ciphertext = null;
  mock.role.mockReset().mockResolvedValue("admin");
  mock.query.mockReset().mockImplementation(async (sql: string, values?: unknown[]) => {
    if (sql.includes("SELECT s.revision")) return { rows: row ? [{ ...row, keyCiphertext: ciphertext }] : [] };
    if (sql.includes("INSERT INTO organization_ai_secrets")) ciphertext = values![1] as string;
    if (sql.includes("DELETE FROM organization_ai_secrets")) ciphertext = null;
    if (sql.includes("INSERT INTO organization_ai_settings")) {
      row = { revision: values![1] as number, baseUrl: values![2] as string, model: values![3] as string, keyCiphertext: ciphertext };
    }
    return { rows: [] };
  });
});

describe("组织 AI 配置：加密、管理员权限和保存后的显式授权边界", () => {
  it("AES-GCM 使用随机 nonce，绑定组织与实际 Base URL，拒绝篡改", () => {
    const value = encryptAiKey("secret-one", org, baseUrl, env);
    expect(value).not.toContain("secret-one");
    expect(encryptAiKey("secret-one", org, baseUrl, env)).not.toBe(value);
    expect(decryptAiKey(value, org, baseUrl, env)).toBe("secret-one");
    expect(() => decryptAiKey(value, "another-org", baseUrl, env)).toThrow("无法读取");
    expect(() => decryptAiKey(value, org, "https://other.example.com/v1", env)).toThrow("无法读取");
    const changed = value.slice(0, -2) + (value.endsWith("ff") ? "00" : "ff");
    expect(() => decryptAiKey(changed, org, baseUrl, env)).toThrow("无法读取");
    expect(() => encryptAiKey("secret-one", org, baseUrl, {})).toThrow("加密密钥");
  });
  it("保存后返回配置状态，密钥只以密文进入数据库", async () => {
    const result = await aiSettings(patch({ key: "secret-one" }), actor, org);
    expect(result).toEqual({ baseUrl, model: "model-one", keyConfigured: true, revision: 1, source: "custom" });
    expect(JSON.stringify(mock.query.mock.calls)).not.toContain("secret-one");
    expect(mock.query.mock.calls[0][1]).toEqual([`report-ai:${org}`]);
    expect(row?.keyCiphertext).toMatch(/^v1:/);
    const audit = mock.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO organization_ai_settings"));
    expect(JSON.stringify(audit)).not.toContain("v1:");
    expect(audit?.[1]).toEqual([org, 1, baseUrl, "model-one", true, "replace", actor]);
  });
  it("空白 key 保留旧密钥；更换地址必须新 key 或明确清除", async () => {
    await aiSettings(patch({ key: "secret-one" }), actor, org);
    const before = ciphertext;
    await aiSettings(patch({ revision: 1, key: "   ", model: "model-two" }), actor, org);
    expect(ciphertext).toBe(before);
    expect(decryptAiKey(row!.keyCiphertext!, org, baseUrl)).toBe("secret-one");
    await expect(aiSettings(patch({ revision: 2, baseUrl: "https://other.example.com/v1" }), actor, org)).rejects.toMatchObject({ status: 400 });
    await aiSettings(patch({ revision: 2, baseUrl: "https://other.example.com/v1", key: "replacement" }), actor, org);
    expect(decryptAiKey(row!.keyCiphertext!, org, "https://other.example.com/v1")).toBe("replacement");
    expect(ciphertext).not.toBe(before);
  });
  it("清除环境密钥后不回退，即使环境仍保留旧 key", async () => {
    vi.stubEnv("DEPTFLOW_OPENAI_API_KEY", "environment-secret");
    vi.stubEnv("DEPTFLOW_OPENAI_MODEL", "environment-model");
    const request = new Request("https://app.example.com/api/orgs/org/ai-settings");
    expect(await aiSettings(request, actor, org)).toMatchObject({ source: "environment", keyConfigured: true, revision: 0 });
    await aiSettings(patch({ clearKey: true }), actor, org);
    const resolved = await resolvedAiSettings({ query: mock.query } as unknown as PoolClient, org);
    expect(resolved.config).toBeNull();
    expect(resolved.visible).toMatchObject({ source: "custom", keyConfigured: false, revision: 1 });
    await aiSettings(patch({ revision: 1, key: "" }), actor, org);
    expect(row!.keyCiphertext).toBeNull();
  });
  it("自定义授权指纹绑定修订；环境配置指纹跟随实际 Key 变化", async () => {
    const db = { query: mock.query } as unknown as PoolClient;
    vi.stubEnv("DEPTFLOW_OPENAI_API_KEY", "environment-secret");
    vi.stubEnv("DEPTFLOW_OPENAI_MODEL", "environment-model");
    const initial = await resolvedAiSettings(db, org);
    vi.stubEnv("DEPTFLOW_OPENAI_API_KEY", "changed-environment-secret");
    expect((await resolvedAiSettings(db, org)).fingerprint).not.toBe(initial.fingerprint);
    await aiSettings(patch({ key: "custom-secret" }), actor, org);
    const first = await resolvedAiSettings(db, org);
    const retainedCiphertext = ciphertext;
    await aiSettings(patch({ revision: 1, key: " " }), actor, org);
    expect(ciphertext).toBe(retainedCiphertext);
    expect((await resolvedAiSettings(db, org)).fingerprint).not.toBe(first.fingerprint);
    expect(JSON.stringify(first.visible)).not.toContain("custom-secret");
  });
  it("版本冲突、未授权和无效 key 均不写入", async () => {
    await expect(aiSettings(patch({ revision: 2, key: "secret" }), actor, org)).rejects.toMatchObject({ status: 409 });
    await expect(aiSettings(patch({ key: "secret\nheader" }), actor, org)).rejects.toMatchObject({ status: 400 });
    mock.role.mockResolvedValue("member");
    await expect(aiSettings(patch({ key: "secret" }), actor, org)).rejects.toMatchObject({ status: 403 });
    expect(mock.query.mock.calls.some(([sql]) => String(sql).includes("INSERT"))).toBe(false);
  });
});
