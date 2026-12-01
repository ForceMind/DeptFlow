import { afterEach, describe, expect, it, vi } from "vitest";
import { analysisConfig, analysisProvider, extractReport } from "./report-analysis-provider";

const config = { key: "unit-test-key", model: "unit-test-model" };
function response(items: unknown, finish = "stop") {
  return Response.json({ choices: [{ finish_reason: finish, message: { content: JSON.stringify(items) } }] });
}
afterEach(() => { vi.useRealTimers(); });

describe("AI 提取 provider：只使用模拟 fetch，不发出付费调用", () => {
  it("默认关闭，只识别指定的两项配置", () => {
    expect(analysisConfig({})).toBeNull();
    expect(analysisConfig({ OPENAI_API_KEY: "ignored", OPENAI_MODEL: "ignored" })).toBeNull();
    expect(analysisConfig({ DEPTFLOW_OPENAI_API_KEY: "key" })).toBeNull();
    expect(analysisConfig({ DEPTFLOW_OPENAI_API_KEY: " key ", DEPTFLOW_OPENAI_MODEL: " model " })).toEqual({ key: "key", model: "model" });
  });

  it("固定 HTTPS 端点、拒绝重定向，仅把原文作为用户内容发送", async () => {
    const body = "空间编辑成员的原文。完成交付。";
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ items: [{ summary: "完成交付", evidence: "完成交付。" }] }));
    expect(await extractReport(body, config, fetcher)).toEqual([{ summary: "完成交付", evidence: "完成交付。" }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(analysisProvider);
    expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { Authorization: "Bearer unit-test-key" } });
    const payload = JSON.parse(init!.body as string) as { model: string; store: boolean; messages: { role: string; content: string }[] };
    expect(payload.model).toBe(config.model);
    expect(payload.store).toBe(false);
    expect(payload.messages.filter((entry) => entry.role === "user")).toEqual([{ role: "user", content: body }]);
    expect(Object.keys(payload).sort()).toEqual(["messages", "model", "response_format", "store"]);
  });

  it("自定义 Base URL 使用独立受控 transport，路径追加 chat/completions", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const transport = vi.fn().mockResolvedValue(response({ items: [{ summary: "交付", evidence: "完成交付" }] }));
    await expect(extractReport("完成交付", { ...config, baseUrl: "https://gateway.example.com/v1/" }, fetcher, transport))
      .resolves.toEqual([{ summary: "交付", evidence: "完成交付" }]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(transport.mock.calls[0][0].href).toBe("https://gateway.example.com/v1/chat/completions");
    expect(transport.mock.calls[0][1]).toMatchObject({ method: "POST", redirect: "error", headers: { Authorization: "Bearer unit-test-key" } });
  });

  it.each([
    { items: [{ summary: "不存在", evidence: "原文没有这个句子" }] },
    { items: [{ summary: "", evidence: "原文" }] },
    { items: [{ summary: "原文", evidence: "原文", taskId: "forbidden" }] },
    { items: [{ summary: "原文", evidence: "原文" }, { summary: "重复", evidence: "原文" }] },
    { items: [{ summary: "空白", evidence: " " }] },
    { items: Array.from({ length: 31 }, () => ({ summary: "原文", evidence: "原文" })) },
    { items: [], unexpected: true },
  ])("拒绝无逐字依据、重复或越界结构：%j", async (items) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(items));
    await expect(extractReport("原文", config, fetcher)).rejects.toMatchObject({ status: 502 });
  });

  it("接受没有条目的有效结果，拒绝截断输出", async () => {
    await expect(extractReport("原文", config, vi.fn<typeof fetch>().mockResolvedValue(response({ items: [] })))).resolves.toEqual([]);
    await expect(extractReport("原文", config, vi.fn<typeof fetch>().mockResolvedValue(response({ items: [] }, "length")))).rejects.toMatchObject({ status: 502 });
  });

  it("限制响应体并取消读取，不泄漏服务错误和密钥", async () => {
    const cancel = vi.fn();
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(128 * 1024 + 1)); }, cancel,
    });
    await expect(extractReport("原文", config, vi.fn<typeof fetch>().mockResolvedValue(new Response(oversized)))).rejects.toMatchObject({ status: 502 });
    expect(cancel).toHaveBeenCalledTimes(1);
    await expect(extractReport("原文", config, vi.fn<typeof fetch>().mockResolvedValue(new Response("private-provider-error", { status: 429 })))).rejects.toThrow("AI 服务未成功返回");
    await expect(extractReport("原文", config, vi.fn<typeof fetch>().mockRejectedValue(new Error("unit-test-key")))).rejects.toThrow("AI 分析超时或输出校验失败");
  });

  it("20 秒取消慢调用；失败可重新尝试", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }));
    const promise = extractReport("原文", config, fetcher);
    const assertion = expect(promise).rejects.toMatchObject({ status: 502 });
    await vi.advanceTimersByTimeAsync(20000);
    await assertion;
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await expect(extractReport("原文", config, vi.fn<typeof fetch>().mockResolvedValue(response({ items: [] })))).resolves.toEqual([]);
  });
});
