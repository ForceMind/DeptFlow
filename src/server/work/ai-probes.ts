import { z } from "zod";
import { transaction } from "../db";
import { HttpError, readJson } from "../http";
import { normalizeBaseUrl, publicHttpsRequest } from "./ai-egress";
import { resolvedAiSettings } from "./ai-settings";
import { aiProfileReference, profileKey, storedAiProfile } from "./ai-profiles";
import { orgRole } from "./service";

const baseUrlField = z.string().trim().min(1).max(2048);
const modelField = z.string().trim().min(1).max(200).refine((value) => !/[\x00-\x1f\x7f]/.test(value));
const keyField = z.string().trim().min(1).max(8192).refine((value) => !/[\x00-\x1f\x7f]/.test(value));
const reference = { profileId: aiProfileReference, revision: z.number().int().min(0) };
const draft = { baseUrl: baseUrlField, apiKey: keyField };
const modelListInput = z.union([z.object(draft).strict(), z.object(reference).strict()]);
const modelTestInput = z.union([z.object({ ...draft, modelId: modelField }).strict(), z.object({ ...reference, modelId: modelField }).strict()]);
const modelsResponse = z.object({ data: z.array(z.object({ id: modelField })) });
const testResponse = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1) });
const syntheticPrompt = '只输出这个 JSON：{"items":[{"summary":"连接测试","evidence":"DeptFlow synthetic test"}]}';
const syntheticResult = z.object({ items: z.array(z.object({ summary: z.string().trim().min(1), evidence: z.literal("DeptFlow synthetic test") })).length(1) });
type ProbeAction = "model-list" | "model-test";
const activeProbes = new Set<string>();

function upstreamError(action: ProbeAction, status: number) {
  if (status === 401 || status === 403) return new HttpError(422, "供应商未接受密钥或权限不足。", "PROVIDER_CREDENTIALS_REJECTED");
  if (action === "model-list" && [404, 405, 501].includes(status)) return new HttpError(422, "供应商不提供模型列表，可手动填写 ID。", "MODELS_UNSUPPORTED");
  if (action === "model-test" && [400, 404, 422].includes(status)) return new HttpError(422, "模型不可用或不支持周报所需的 JSON 响应。", "MODEL_TEST_REJECTED");
  if (status === 429) return new HttpError(429, "供应商暂时限流，请稍后重试。", "PROVIDER_RATE_LIMIT");
  return new HttpError(502, "AI 服务暂不可用，请稍后重试。", "PROVIDER_UNAVAILABLE");
}

export async function aiProbe(request: Request, actor: string, org: string, action: ProbeAction,
  transport: typeof publicHttpsRequest = publicHttpsRequest) {
  if (request.method !== "POST") throw new HttpError(405, "此资源不支持该操作。");
  const args = await readJson(request);
  const input = action === "model-list" ? modelListInput.parse(args) : modelTestInput.parse(args);
  const destination = await transaction(async (db) => {
    if (await orgRole(db, org, actor) !== "admin") throw new HttpError(403, "仅组织管理员可测试 AI 连接。");
    if ("baseUrl" in input) return { baseUrl: normalizeBaseUrl(input.baseUrl), key: input.apiKey, profileRevision: null };
    if (input.profileId !== "legacy" && input.profileId !== "environment") {
      const profile = await storedAiProfile(db, org, input.profileId);
      if (!profile) throw new HttpError(404, "未找到当前组织的 AI 连接。");
      if (profile.revision !== input.revision)
        throw new HttpError(409, "配置已更新，请读取最新版本后重试。", "REVISION_CONFLICT");
      const key = profileKey(profile, org);
      if (!key) throw new HttpError(422, "该连接尚未设置密钥。", "PROVIDER_CREDENTIALS_REQUIRED");
      return { baseUrl: profile.baseUrl, key, profileRevision: profile.revision };
    }
    const saved = await resolvedAiSettings(db, org);
    const expected = input.profileId === "legacy" ? "custom" : "environment";
    if (saved.visible.source !== expected) throw new HttpError(404, "未找到当前组织的 AI 连接。");
    if (input.revision !== saved.visible.revision) throw new HttpError(409, "配置已更新，请读取最新版本后重试。", "REVISION_CONFLICT");
    if (!saved.config) throw new HttpError(422, "该连接尚未设置密钥。", "PROVIDER_CREDENTIALS_REQUIRED");
    return { baseUrl: saved.visible.baseUrl, key: saved.config.key, profileRevision: saved.visible.revision };
  });
  if (activeProbes.has(org)) throw new HttpError(429, "当前组织已有测试请求，请稍后重试。", "AI_PROBE_IN_PROGRESS");
  activeProbes.add(org);
  const started = performance.now();
  const signal = AbortSignal.timeout(12000);
  const modelId = "modelId" in input && typeof input.modelId === "string" ? input.modelId : null;
  try {
    const options = { headers: { Authorization: `Bearer ${destination.key}`, "Content-Type": "application/json" }, signal };
    const result = modelId === null
      ? await transport(new URL(`${destination.baseUrl}/models`), { ...options, method: "GET" })
      : await transport(new URL(`${destination.baseUrl}/chat/completions`), { ...options, method: "POST",
        body: JSON.stringify({ model: modelId, store: false, response_format: { type: "json_object" }, messages: [{ role: "user", content: syntheticPrompt }] }),
      });
    if (!result.ok) throw upstreamError(action, result.status);
    const supplied: unknown = await result.json();
    if (modelId === null) {
      const { data } = modelsResponse.parse(supplied);
      const modelIds = [...new Set(data.map(({ id }) => id).filter((id) => !id.includes(destination.key)))].slice(0, 500);
      return { modelIds, profileRevision: destination.profileRevision };
    }
    syntheticResult.parse(JSON.parse(testResponse.parse(supplied).choices[0].message.content));
    return { ok: true, modelId, latencyMs: Math.round(performance.now() - started), profileRevision: destination.profileRevision };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (signal.aborted) throw new HttpError(504, "AI 服务请求超时，请稍后重试。", "PROVIDER_TIMEOUT");
    throw new HttpError(502, "AI 服务无法连接或输出格式不正确。", "PROVIDER_UNAVAILABLE");
  } finally {
    activeProbes.delete(org);
  }
}
