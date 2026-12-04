import { beforeEach, describe, expect, it, vi } from "vitest";
import type { publicHttpsRequest } from "./ai-egress";
import { aiProbe } from "./ai-probes";
import { extractReport } from "./report-analysis-provider";

const mocks = vi.hoisted(() => ({ role: vi.fn(), settings: vi.fn() }));
vi.mock("../db", () => ({ transaction: (work: (db: unknown) => unknown) => work({}) }));
vi.mock("./service", () => ({ orgRole: (...args: unknown[]) => mocks.role(...args) }));
vi.mock("./ai-settings", () => ({ resolvedAiSettings: (...args: unknown[]) => mocks.settings(...args) }));

const draft = { baseUrl: "https://api.example.com/v1/", apiKey: "fixture-only-key" };
const modelTest = { ...draft, modelId: "selected-model" };
const analysisConfig = { key: draft.apiKey, model: modelTest.modelId };
const syntheticReport = "DeptFlow synthetic test：已完成模拟发布检查。";
const testItem = { summary: "已完成模拟发布检查", evidence: syntheticReport };
function completion(items: unknown = [testItem]) {
  return { finish_reason: "stop", message: { content: JSON.stringify({ items }) } };
}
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
    transport.mockResolvedValue(Response.json({ choices: [completion([{ ...testItem, summary: "saved-fixture-key" }])] }));
    const result = await probe("model-test", { profileId: "legacy", revision: 3, modelId: "selected-model" });
    expect(result).toEqual({ ok: true, modelId: "selected-model", profileRevision: 3, latencyMs: expect.any(Number) });
    const [url, options] = transport.mock.calls[0];
    expect(url.href).toBe("https://saved.example.com/v1/chat/completions");
    expect(options.headers).toMatchObject({ Authorization: "Bearer saved-fixture-key" });
    expect(JSON.parse(String(options.body))).toMatchObject({ model: "selected-model", store: false,
      response_format: { type: "json_object" },
      messages: [{ role: "system", content: expect.any(String) }, { role: "user", content: syntheticReport }] });
    expect(JSON.stringify(result)).not.toContain("saved-fixture-key");
    expect(JSON.stringify(result)).not.toContain("synthetic test");
  });

  it.each([
    { reason: "多个候选", makeResponse: () => Response.json({ choices: [completion(), completion()] }) },
    { reason: "缺少结束原因", makeResponse: () => Response.json({ choices: [{ message: completion().message }] }) },
    { reason: "截断结果", makeResponse: () => Response.json({ choices: [{ ...completion(), finish_reason: "length" }] }) },
    { reason: "无效外层 JSON", makeResponse: () => new Response(draft.apiKey) },
    { reason: "无效结果 JSON", makeResponse: () => Response.json({ choices: [{ ...completion(), message: { content: draft.apiKey } }] }) },
    { reason: "证据不在原文", makeResponse: () => Response.json({ choices: [completion([{ ...testItem, evidence: draft.apiKey }])] }) },
    { reason: "有未声明的结果字段", makeResponse: () => Response.json({ choices: [completion([{ ...testItem, taskId: "unverified" }])] }) },
    { reason: "超大响应", makeResponse: () => Response.json({ choices: [completion()], padding: "大".repeat(48 * 1024) }) },
  ])("两条路径均拒绝$reason，隐藏供应商内容", async ({ makeResponse }) => {
    transport.mockResolvedValue(makeResponse());
    await expect(probe("model-test", modelTest)).rejects.toMatchObject({
      status: 502, code: "PROVIDER_UNAVAILABLE", message: "AI 服务无法连接或输出格式不正确。",
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(makeResponse());
    await expect(extractReport(syntheticReport, analysisConfig, fetcher)).rejects.toMatchObject({
      status: 502, message: "AI 分析超时或输出校验失败；未保存分析，请核对配置后重试。",
    });
  });

  it.each([
    { reason: "空结果", items: [] },
    { reason: "部分原文证据", items: [{ ...testItem, evidence: "已完成模拟发布检查。" }] },
    { reason: "多个条目", items: [testItem, { ...testItem, evidence: "已完成模拟发布检查。" }] },
  ])("正式提取接受$reason，模型测试要求一条带完整原文证据的条目", async ({ items }) => {
    transport.mockResolvedValue(Response.json({ choices: [completion(items)] }));
    await expect(probe("model-test", modelTest)).rejects.toMatchObject({ status: 502, code: "PROVIDER_UNAVAILABLE" });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [completion(items)] }));
    await expect(extractReport(syntheticReport, analysisConfig, fetcher)).resolves.toEqual(items);
  });

  it("在联网前拒绝越权、旧版本、私网及试图覆盖保存地址的输入", async () => {
    await expect(probe("model-list", { profileId: "legacy", revision: 2 })).rejects.toMatchObject({ status: 409 });
    await expect(probe("model-list", { ...draft, baseUrl: "https://127.0.0.1/v1" })).rejects.toMatchObject({ status: 400 });
    await expect(probe("model-list", { profileId: "legacy", revision: 3, baseUrl: draft.baseUrl })).rejects.toMatchObject({ name: "ZodError" });
    mocks.role.mockResolvedValue("member");
    await expect(probe("model-list", draft)).rejects.toMatchObject({ status: 403 });
    expect(transport).not.toHaveBeenCalled();
  });

  it("拒绝在模型测试请求内传入周报原文", async () => {
    await expect(probe("model-test", { ...modelTest, body: "不会外发的周报原文" })).rejects.toMatchObject({ name: "ZodError" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("提供手填与安全重试所需的错误码，隐藏供应商响应原文", async () => {
    transport.mockResolvedValueOnce(new Response(draft.apiKey, { status: 404 }));
    await expect(probe("model-list", draft)).rejects.toMatchObject({ status: 422, code: "MODELS_UNSUPPORTED" });
    transport.mockResolvedValueOnce(new Response(draft.apiKey, { status: 401 }));
    await expect(probe("model-test", { ...draft, modelId: "model-a" })).rejects.toMatchObject({
      status: 422, code: "PROVIDER_CREDENTIALS_REJECTED", message: "供应商未接受密钥或权限不足。",
    });
  });
});
