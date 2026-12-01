import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeBaseUrl, publicAddress, publicHttpsPost, validatedAddresses } from "./ai-egress";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("node:https", () => ({ request: (...args: unknown[]) => mocks.request(...args) }));
afterEach(() => { mocks.request.mockReset(); vi.useRealTimers(); });

describe("自定义 AI 的公网 HTTPS 出站边界", () => {
  it.each([
    "https://127.0.0.1/v1", "https://2130706433/v1", "https://0x7f000001/v1", "https://[::1]/v1",
    "https://[::ffff:127.0.0.1]/v1", "https://localhost/v1", "https://api.localhost/v1", "http://api.example.com/v1",
    "https://user:password@api.example.com/v1", "https://@api.example.com/v1", "https://api.example.com/v1?key=x",
    "https://api.example.com/v1#fragment", "https://api.example.com/v1?", "https://api.example.com/v1#", "https://api.example.com./v1",
    "https://169.254.169.254/v1", "https://192.168.1.1/v1", "https://100.100.100.200/v1", "https://[2001:db8::1]/v1",
  ])("拒绝本地、保留、含账户或其他无效 URL：%s", (value) => {
    expect(() => normalizeBaseUrl(value)).toThrow();
  });
  it.each([
    "0.0.0.0", "10.0.0.1", "127.0.0.1", "100.64.0.1", "169.254.1.1", "172.16.0.1", "172.31.255.255",
    "192.0.0.1", "192.0.2.1", "192.88.99.1", "192.168.1.1", "198.18.0.1", "198.19.1.1", "198.51.100.1",
    "203.0.113.1", "224.0.0.1", "255.255.255.255", "::1", "::", "fc00::1", "fe80::1", "ff02::1",
    "::ffff:8.8.8.8", "::ffff:0808:0808", "2001::1", "2001:db8::1", "2002:0808:0808::1", "3fff::1",
  ])("拒绝特殊用途 IP：%s", (value) => expect(publicAddress(value)).toBe(false));
  it("规范化路径并接受公网 IP；DNS 混合公私网记录时整体拒绝", async () => {
    expect(normalizeBaseUrl("https://API.example.com/v1/")).toBe("https://api.example.com/v1");
    expect(publicAddress("8.8.8.8")).toBe(true);
    expect(publicAddress("2606:4700:4700::1111")).toBe(true);
    await expect(validatedAddresses(new URL("https://api.example.com/v1"), async () => [
      { address: "8.8.8.8", family: 4 }, { address: "127.0.0.1", family: 4 },
    ])).rejects.toMatchObject({ status: 400 });
    await expect(validatedAddresses(new URL("https://api.example.com/v1"), async () => [])).rejects.toMatchObject({ status: 400 });
  });
  it("连接仅使用预先验证的 DNS IP，保留原始 HTTPS 主机并禁用连接池", async () => {
    const resolver = vi.fn().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    mocks.request.mockImplementation((_url: URL, _options: unknown, callback: (response: EventEmitter & { statusCode: number }) => void) => {
      const response = Object.assign(new EventEmitter(), { statusCode: 200 });
      queueMicrotask(() => { callback(response); response.emit("data", Buffer.from("ok")); response.emit("end"); });
      return { on: vi.fn().mockReturnThis(), end: vi.fn() };
    });
    const target = new URL("https://api.example.com/v1/chat/completions");
    expect(await (await publicHttpsPost(target, { body: "{}" }, resolver)).text()).toBe("ok");
    expect(resolver).toHaveBeenCalledTimes(1);
    const [url, options] = mocks.request.mock.calls[0] as [URL, { agent: boolean; family: number; lookup: (name: string, options: unknown, callback: (error: Error | null, address: string, family: number) => void) => void }];
    expect(url.hostname).toBe("api.example.com");
    expect(options).toMatchObject({ agent: false, family: 4 });
    const callback = vi.fn();
    options.lookup("api.example.com", {}, callback);
    expect(callback).toHaveBeenCalledWith(null, "8.8.8.8", 4);
  });
  it("慢 DNS 可被取消，不打开连接", async () => {
    const controller = new AbortController();
    const promise = publicHttpsPost(new URL("https://api.example.com/v1"), { signal: controller.signal }, () => new Promise(() => {}));
    controller.abort();
    await expect(promise).rejects.toThrow("aborted");
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it("拒绝重定向，不跟随响应 Location", async () => {
    const destroy = vi.fn();
    mocks.request.mockImplementation((_url: URL, _options: unknown, callback: (response: unknown) => void) => {
      queueMicrotask(() => callback({ statusCode: 302, destroy, headers: { location: "https://127.0.0.1/" } }));
      return { on: vi.fn().mockReturnThis(), end: vi.fn() };
    });
    await expect(publicHttpsPost(new URL("https://api.example.com/v1"), {}, async () => [{ address: "8.8.8.8", family: 4 }])).rejects.toThrow("provider status");
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledOnce();
  });
});
