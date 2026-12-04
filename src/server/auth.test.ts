import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(), transactionQuery: vi.fn() }));
const passwords = vi.hoisted(() => ({ compare: vi.fn(), hash: vi.fn() }));
vi.mock("./db", () => ({
  pool: () => ({ query: db.query }),
  transaction: (fn: (client: unknown) => Promise<unknown>) =>
    fn({ query: db.transactionQuery }),
}));
vi.mock("bcryptjs", () => ({ default: passwords }));
import {
  cookieHeader,
  insecureLoopbackAllowed,
  login,
  logout,
  requireUser,
  sessionToken,
  tokenDigest,
  trustedProxyHttps,
} from "./auth";
import { DELETE, GET, POST } from "../app/api/session/route";

const token = "a".repeat(64);
const windowId = "36492205-e734-400b-91d2-b5c60006cddd";
const request = (origin = "https://deptflow.test", cookie = "") =>
  new Request(`${origin}/api/session`, {
    headers: { origin, ...(cookie ? { cookie } : {}) },
  });
const proxyRequest = (headers: HeadersInit) => {
  const proxyHeaders = new Headers(headers);
  proxyHeaders.set("host", "deptflow.test");
  proxyHeaders.set("origin", "https://deptflow.test");
  proxyHeaders.set("x-forwarded-host", "deptflow.test");
  proxyHeaders.set("x-forwarded-proto", "https");
  return new Request("http://127.0.0.1:3000/api/session", { headers: proxyHeaders });
};

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("TRUST_HTTPS_PROXY", "false");
  vi.stubEnv("DEPTFLOW_LOGIN_IP_HEADER", "none");
  db.query.mockReset();
  db.transactionQuery.mockReset();
  passwords.compare.mockReset();
  passwords.hash.mockResolvedValue("dummy-hash");
});

describe("安全会话和显式开发 HTTP", () => {
  it("反代模式要求可信 HTTPS 原点、主机和协议同时匹配", async () => {
    vi.stubEnv("APP_ORIGIN", "https://deptflow.test");
    vi.stubEnv("TRUST_HTTPS_PROXY", "true");
    const headers = {
      host: "deptflow.test",
      origin: "https://deptflow.test",
      "x-forwarded-host": "deptflow.test",
      "x-forwarded-proto": "https",
    };
    expect(trustedProxyHttps(new Request("http://127.0.0.1:3000/api/session", { headers }))).toBe(true);
    await expect(login(new Request("https://deptflow.test/api/session", {
      headers: { ...headers, "x-forwarded-host": "elsewhere.test" },
    }), "user@example.test", "test-password")).rejects.toMatchObject({ status: 503 });
    expect(db.query).not.toHaveBeenCalled();
  });
  it("默认 HTTPS cookie 保护和注销清理标志完整", () => {
    const value = cookieHeader(request(), token);
    expect(value).toContain("HttpOnly; SameSite=Strict");
    expect(value).toContain("; Secure");
    expect(value).toContain("Max-Age=43200");
    expect(cookieHeader(request(), "", true)).toContain(
      "Max-Age=0; Secure; Expires=Thu, 01 Jan 1970",
    );
    expect(tokenDigest(token)).not.toBe(token);
  });
  it("只有显式配置的回环来源可用 HTTP，包括生产构建本地测试", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_ORIGIN", "");
    vi.stubEnv("SESSION_ALLOW_INSECURE_LOOPBACK", "true");
    expect(insecureLoopbackAllowed(request("http://127.0.0.1:3100"))).toBe(
      false,
    );
    vi.stubEnv("APP_ORIGIN", "http://127.0.0.1:3100");
    // Next.js can normalize the internal URL to localhost while preserving Host.
    const normalized = new Request("http://localhost:3100/api/session", {
      headers: { host: "127.0.0.1:3100", origin: "http://127.0.0.1:3100" },
    });
    expect(insecureLoopbackAllowed(normalized)).toBe(true);
    const boundToContainer = new Request("http://0.0.0.0:3100/api/session", {
      headers: { host: "127.0.0.1:3100", origin: "http://127.0.0.1:3100" },
    });
    expect(insecureLoopbackAllowed(boundToContainer)).toBe(true);
    expect(insecureLoopbackAllowed(new Request("http://0.0.0.0:3100/api/session", {
      headers: { host: "elsewhere.test", origin: "http://127.0.0.1:3100" },
    }))).toBe(false);
    expect(insecureLoopbackAllowed(request("http://127.0.0.1:3100"))).toBe(
      true,
    );
    expect(cookieHeader(request("http://127.0.0.1:3100"), token)).not.toContain(
      "; Secure",
    );
    expect(insecureLoopbackAllowed(request("http://127.0.0.1:3200"))).toBe(
      false,
    );
    vi.stubEnv("APP_ORIGIN", "http://public.test");
    expect(insecureLoopbackAllowed(request("http://public.test"))).toBe(false);
  });
  it("拒绝缺失、重复及异常令牌；过期或撤销会话不返回身份", async () => {
    expect(sessionToken(request())).toBeNull();
    expect(
      sessionToken(
        request(
          "https://deptflow.test",
          `deptflow_session=${token}; deptflow_session=${token}`,
        ),
      ),
    ).toBeNull();
    expect(
      sessionToken(request("https://deptflow.test", "deptflow_session=bad")),
    ).toBeNull();
    await expect(requireUser(request())).rejects.toMatchObject({ status: 401 });
    expect(db.query).not.toHaveBeenCalled();
    db.query.mockResolvedValue({ rows: [] });
    await expect(
      requireUser(
        request("https://deptflow.test", `deptflow_session=${token}`),
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(db.query.mock.calls[0]![1]).toEqual([tokenDigest(token)]);
  });
  it("注销只撤销当前摘要，重复或无会话注销安全返回", async () => {
    await logout(request());
    expect(db.query).not.toHaveBeenCalled();
    db.query.mockResolvedValue({ rows: [] });
    await logout(request("https://deptflow.test", `deptflow_session=${token}`));
    expect(db.query.mock.calls[0]![1]).toEqual([tokenDigest(token)]);
  });
});

describe("登录拒绝、限速和密码重置竞态", () => {
  it("数据库原子预占超过限额后不再进行密码比较", async () => {
    db.query.mockResolvedValue({ rows: [] });
    await expect(
      login(request(), "USER@example.test", "test-password"),
    ).rejects.toMatchObject({ status: 429 });
    expect(passwords.compare).not.toHaveBeenCalled();
    expect(db.query.mock.calls[0]![1]).toEqual([
      tokenDigest("user@example.test"),
      "0".repeat(64),
      10,
    ]);
  });
  it("默认忽略客户端来源头，启用后只接受已选代理提供的单个地址", async () => {
    vi.stubEnv("APP_ORIGIN", "https://deptflow.test");
    vi.stubEnv("TRUST_HTTPS_PROXY", "true");
    db.query.mockResolvedValue({ rows: [] });
    db.transactionQuery.mockResolvedValue({ rows: [] });
    const headers = {
      "x-forwarded-for": "192.0.2.11",
      "x-deptflow-client-ip": "192.0.2.12",
      "cf-connecting-ip": "192.0.2.13",
    };
    const attempt = (input: Request) => login(input, "user@example.test", "test-password");
    await expect(attempt(proxyRequest(headers))).rejects.toMatchObject({ status: 429 });
    expect(db.query.mock.calls[0]![1][1]).toBe("0".repeat(64));

    vi.stubEnv("DEPTFLOW_LOGIN_IP_HEADER", "cf-connecting-ip");
    await expect(attempt(proxyRequest(headers))).rejects.toMatchObject({ status: 429 });
    expect(db.transactionQuery.mock.calls[0]![1]).toEqual(["0".repeat(64), tokenDigest("192.0.2.13"), 50]);
    for (const supplied of ["", "garbage", "192.0.2.13, 192.0.2.14", "fe80::1%test"]) {
      await expect(attempt(proxyRequest({ ...headers, "cf-connecting-ip": supplied })))
        .rejects.toMatchObject({ status: 503, code: "LOGIN_SOURCE_UNAVAILABLE" });
    }
    await expect(attempt(proxyRequest({ "x-deptflow-client-ip": "192.0.2.12" })))
      .rejects.toMatchObject({ status: 503, code: "LOGIN_SOURCE_UNAVAILABLE" });
    vi.stubEnv("TRUST_HTTPS_PROXY", "false");
    await expect(attempt(new Request("https://deptflow.test/api/session", { headers })))
      .rejects.toMatchObject({ status: 503, code: "LOGIN_SOURCE_UNAVAILABLE" });
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.transactionQuery).toHaveBeenCalledTimes(1);
  });
  it("相同 IP 的不同写法使用同一来源窗口", async () => {
    vi.stubEnv("APP_ORIGIN", "https://deptflow.test");
    vi.stubEnv("TRUST_HTTPS_PROXY", "true");
    vi.stubEnv("DEPTFLOW_LOGIN_IP_HEADER", "x-deptflow-client-ip");
    db.transactionQuery.mockResolvedValue({ rows: [] });
    const addresses = ["2001:DB8:0:0:0:0:0:1", "2001:db8::1", "192.0.2.10", "::ffff:192.0.2.10"];
    for (const address of addresses) {
      await expect(login(proxyRequest({ "x-deptflow-client-ip": address }), "user@example.test", "test-password"))
        .rejects.toMatchObject({ status: 429 });
    }
    expect(db.transactionQuery.mock.calls.map(([, params]) => params[1])).toEqual([
      tokenDigest("2001:db8::1"), tokenDigest("2001:db8::1"), tokenDigest("192.0.2.10"), tokenDigest("192.0.2.10"),
    ]);
  });
  it("未知账号与密码错误具有相同错误且都执行 bcrypt 比较", async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ window_id: windowId }] })
      .mockResolvedValueOnce({ rows: [] });
    passwords.compare.mockResolvedValue(false);
    await expect(
      login(request(), "unknown@example.test", "test-password"),
    ).rejects.toMatchObject({ status: 401, message: "邮箱或密码不正确。" });
    db.query
      .mockResolvedValueOnce({ rows: [{ window_id: windowId }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: "u",
            email: "user@example.test",
            name: "用户",
            password_hash: "stored",
          },
        ],
      });
    await expect(
      login(request(), "user@example.test", "wrong-password"),
    ).rejects.toMatchObject({ status: 401, message: "邮箱或密码不正确。" });
    expect(passwords.compare).toHaveBeenCalledTimes(2);
  });
  it("bcrypt 比较后若密码已经重置，不创建旧密码会话", async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ window_id: windowId }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: "u",
            email: "user@example.test",
            name: "用户",
            password_hash: "old-hash",
          },
        ],
      });
    passwords.compare.mockResolvedValue(true);
    db.transactionQuery.mockResolvedValueOnce({
      rows: [{ password_hash: "new-hash" }],
    });
    await expect(
      login(request(), "user@example.test", "test-password"),
    ).rejects.toMatchObject({ status: 401 });
    expect(db.transactionQuery).toHaveBeenCalledTimes(1);
  });
  it("成功登录返回公开身份，只把安全随机令牌的摘要写入会话表", async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ window_id: windowId }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: "u",
            email: "user@example.test",
            name: "用户",
            password_hash: "current-hash",
          },
        ],
      });
    passwords.compare.mockResolvedValue(true);
    db.transactionQuery
      .mockResolvedValueOnce({ rows: [{ password_hash: "current-hash" }] })
      .mockResolvedValueOnce({ rows: [] });
    const result = await login(request(), "user@example.test", "test-password");
    expect(result.user).toEqual({
      id: "u",
      email: "user@example.test",
      name: "用户",
    });
    expect(result.token).toMatch(/^[a-f0-9]{64}$/);
    expect(db.transactionQuery.mock.calls[1]![1]).toEqual([
      tokenDigest(result.token),
      "u",
    ]);
    expect(db.transactionQuery.mock.calls[2]![1]).toEqual([
      tokenDigest("user@example.test"), "0".repeat(64), windowId,
    ]);
    expect(JSON.stringify(db.transactionQuery.mock.calls)).not.toContain(
      result.token,
    );
  });
  it("可信来源按固定顺序预留和释放各一次，释放匹配原窗口", async () => {
    vi.stubEnv("APP_ORIGIN", "https://deptflow.test");
    vi.stubEnv("TRUST_HTTPS_PROXY", "true");
    vi.stubEnv("DEPTFLOW_LOGIN_IP_HEADER", "cf-connecting-ip");
    const known = { id: "u", email: "user@example.test", name: "用户", password_hash: "hash" };
    db.query.mockResolvedValueOnce({ rows: [known] });
    db.transactionQuery
      .mockResolvedValueOnce({ rows: [{ window_id: "source-window" }] })
      .mockResolvedValueOnce({ rows: [{ window_id: "account-window" }] })
      .mockResolvedValueOnce({ rows: [{ password_hash: known.password_hash }] })
      .mockResolvedValue({ rows: [] });
    passwords.compare.mockResolvedValue(true);
    const source = ["0".repeat(64), tokenDigest("192.0.2.13")];
    const account = [tokenDigest(known.email), source[1]];
    await login(proxyRequest({ "cf-connecting-ip": "192.0.2.13" }), known.email, "test-password");
    expect(db.transactionQuery.mock.calls.map(([, params]) => params).filter((params) => params.length === 3)).toEqual([
      [...source, 50], [...account, 10], [...source, "source-window"], [...account, "account-window"],
    ]);
    expect(db.transactionQuery.mock.calls[4]![0]).toContain("SET attempts=attempts-1");
    expect(db.transactionQuery.mock.calls[4]![0]).toContain("window_id=$3");
  });
  it("拒绝未配置的 HTTP，长口令不能利用 bcrypt 截断登录", async () => {
    await expect(
      login(
        request("http://localhost:3100"),
        "user@example.test",
        "test-password",
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(db.query).not.toHaveBeenCalled();
    db.query
      .mockResolvedValueOnce({ rows: [{ window_id: windowId }] })
      .mockResolvedValueOnce({ rows: [{ id: "u", password_hash: "hash" }] });
    passwords.compare.mockResolvedValue(true);
    await expect(
      login(request(), "user@example.test", "界".repeat(25)),
    ).rejects.toMatchObject({ status: 401 });
    expect(db.transactionQuery).not.toHaveBeenCalled();
  });
});

describe("会话路由边界", () => {
  it("无会话 GET 返回 401，变更请求拒绝非同源来源", async () => {
    vi.stubEnv("APP_ORIGIN", "https://deptflow.test");
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const denied = await DELETE(
      new Request("https://deptflow.test/api/session", {
        method: "DELETE",
        headers: { origin: "https://other.test" },
      }),
    );
    expect(denied.status).toBe(403);
    expect(db.query).not.toHaveBeenCalled();
  });
  it("登录拒绝未知字段，不接受浏览器传入的身份或组织", async () => {
    vi.stubEnv("APP_ORIGIN", "https://deptflow.test");
    const response = await POST(
      new Request("https://deptflow.test/api/session", {
        method: "POST",
        headers: {
          origin: "https://deptflow.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "user@example.test",
          password: "test-password",
          userId: "forged",
        }),
      }),
    );
    expect(response.status).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });
});
