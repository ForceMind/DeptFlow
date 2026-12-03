import { beforeEach, describe, expect, it, vi } from "vitest";
import type { publicHttpsRequest } from "./ai-egress";
import { aiProbe } from "./ai-probes";

const mocks = vi.hoisted(() => ({ role: vi.fn(), settings: vi.fn() }));
vi.mock("../db", () => ({ transaction: (work: (db: unknown) => unknown) => work({}) }));
vi.mock("./service", () => ({ orgRole: (...args: unknown[]) => mocks.role(...args) }));
vi.mock("./ai-settings", () => ({ resolvedAiSettings: (...args: unknown[]) => mocks.settings(...args) }));

const draft = { baseUrl: "https://api.example.com/v1/", apiKey: "fixture-only-key" };
const transport = vi.fn<typeof publicHttpsRequest>();
function probe(action: "model-list" | "model-test", input: unknown) {
  return aiProbe(new Request(`https://deptflow.example.test/api/orgs/org/ai/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  }), "actor", "org", action, transport);
}

beforeEach(() => {
  mocks.role.mockReset().mockResolvedValue("admin");
  mocks.settings.mockReset().mockResolvedValue({
    visible: { source: "custom", baseUrl: "https://saved.example.com/v1", revision: 3 },
    config: { key: "saved-fixture-key" },
  });
  transport.mockReset();
});

describe("AI 连接主动测试", () => {
  it("按兼容协议 GET /models，仅返回安全、去重后的模型 ID", async () => {
    transport.mockResolvedValue(Response.json({ data: [{ id: "model-a", other: draft.apiKey }, { id: "model-a" }, { id: draft.apiKey }, { id: "provider/model-b" }] }));
    await expect(probe("model-list", draft)).resolves.toEqual({ modelIds: ["model-a", "provider/model-b"], profileRevision: null });
    expect(transport).toHaveBeenCalledWith(new URL("https://api.example.com/v1/models"), expect.objectContaining({
      method: "GET", headers: expect.objectContaining({ Authorization: `Bearer ${draft.apiKey}` }),
    }));
  });

  it("仅发送合成文本，核对 JSON 输出，且不在响应回显供应商内容", async () => {
    transport.mockResolvedValue(Response.json({ choices: [{ message: { content: '{"items":[{"summary":"OK","evidence":"DeptFlow synthetic test"}]}' } }] }));
    const result = await probe("model-test", { profileId: "legacy", revision: 3, modelId: "selected-model" });
    expect(result).toEqual({ ok: true, modelId: "selected-model", profileRevision: 3, latencyMs: expect.any(Number) });
    const [url, options] = transport.mock.calls[0];
    expect(url.href).toBe("https://saved.example.com/v1/chat/completions");
    expect(JSON.parse(String(options.body))).toMatchObject({ model: "selected-model", store: false,
      response_format: { type: "json_object" }, messages: [{ role: "user", content: expect.stringContaining("synthetic test") }] });
    expect(JSON.stringify(result)).not.toContain("saved-fixture-key");
    expect(JSON.stringify(result)).not.toContain("synthetic test");
  });

  it("在联网前拒绝越权、旧版本、私网及试图覆盖保存地址的输入", async () => {
    await expect(probe("model-list", { profileId: "legacy", revision: 2 })).rejects.toMatchObject({ status: 409 });
    await expect(probe("model-list", { ...draft, baseUrl: "https://127.0.0.1/v1" })).rejects.toMatchObject({ status: 400 });
    await expect(probe("model-list", { profileId: "legacy", revision: 3, baseUrl: draft.baseUrl })).rejects.toMatchObject({ name: "ZodError" });
    mocks.role.mockResolvedValue("member");
    await expect(probe("model-list", draft)).rejects.toMatchObject({ status: 403 });
    expect(transport).not.toHaveBeenCalled();
  });

  it("提供手填与安全重试所需的错误码，隐藏供应商响应原文", async () => {
    transport.mockResolvedValueOnce(new Response(draft.apiKey, { status: 404 }));
    await expect(probe("model-list", draft)).rejects.toMatchObject({ status: 422, code: "MODELS_UNSUPPORTED" });
    transport.mockResolvedValueOnce(new Response(draft.apiKey, { status: 401 }));
    await expect(probe("model-test", { ...draft, modelId: "model-a" })).rejects.toMatchObject({ status: 422, code: "PROVIDER_CREDENTIALS_REJECTED" });
    transport.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: draft.apiKey } }] }));
    await expect(probe("model-test", { ...draft, modelId: "model-a" })).rejects.toMatchObject({ status: 502, code: "PROVIDER_UNAVAILABLE" });
  });
});
