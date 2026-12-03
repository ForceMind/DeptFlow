// Run on the CI Docker host. --https-proxy simulates the trusted HTTPS proxy
// over the published upstream HTTP port; it does not test a real TLS endpoint.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { verifyOpsHost } from "./verify-ops-host.mjs";

const saved = Object.fromEntries((await readFile(new URL("../.local/server/deploy.env", import.meta.url), "utf8")).trim().split("\n").map((line) => {
  const at = line.indexOf("="); return [line.slice(0, at), line.slice(at + 1)];
}));
const origin = saved.APP_ORIGIN;
const url = new URL(origin);
const proxy = process.argv.includes("--https-proxy");
assert.match(saved.APP_PORT, /^\d+$/);
assert.ok(Number(saved.APP_PORT) >= 1024 && Number(saved.APP_PORT) <= 65535);
assert.match(saved.DEPTFLOW_AI_ENCRYPTION_KEY, /^[0-9a-f]{64}$/);
assert.equal(saved.SESSION_ALLOW_INSECURE_LOOPBACK, proxy ? "false" : "true");
assert.equal(saved.TRUST_HTTPS_PROXY, proxy ? "true" : "false");
assert.equal(url.protocol, proxy ? "https:" : "http:");
if (!proxy) assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
const upstream = proxy ? `http://127.0.0.1:${saved.APP_PORT}` : origin;
assert.ok(process.env.ACCOUNT_PASSWORD, "CI must supply its disposable ACCOUNT_PASSWORD");
const credentials = { email: Buffer.from(saved.ADMIN_EMAIL_B64, "base64").toString("utf8"), password: process.env.ACCOUNT_PASSWORD };
function request(method, body, cookie, requestOrigin = origin, overrides = {}) {
  // The HTTP client preserves the explicit upstream Host just as the proxy does.
  const headers = { Origin: requestOrigin, "Content-Type": "application/json",
    ...(cookie ? { Cookie: cookie } : {}),
    ...(proxy ? { Host: url.host, "X-Forwarded-Host": url.host, "X-Forwarded-Proto": "https" } : {}),
    ...overrides,
  };
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${upstream}/api/session`, { method, headers, signal: AbortSignal.timeout(15000) }, (reply) => {
      const chunks = [];
      reply.on("data", (chunk) => chunks.push(chunk));
      reply.on("error", reject);
      reply.on("end", () => {
        const responseHeaders = Object.entries(reply.headers).flatMap(([name, values]) =>
          [values].flat().map((value) => [name, value]));
        resolve(new Response(Buffer.concat(chunks), { status: reply.statusCode, headers: responseHeaders }));
      });
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
assert.equal((await request("GET")).status, 401);
assert.equal((await request("POST", credentials, undefined, "https://untrusted.example")).status, 403);
if (proxy) {
  assert.equal((await request("POST", credentials, undefined, origin, { "X-Forwarded-Proto": "http" })).status, 503);
  assert.equal((await request("POST", credentials, undefined, origin, { "X-Forwarded-Host": "untrusted.example" })).status, 503);
}
const rejected = await request("POST", { ...credentials, password: "wrong-password" });
assert.equal(rejected.status, 401, (await rejected.json()).error);
const login = await request("POST", credentials);
assert.equal(login.status, 200, login.ok ? "" : (await login.json()).error);
const session = await login.json();
assert.equal(session.user.email, credentials.email);
assert.equal(session.organizations.length, 1);
assert.equal(session.organizations[0].role, "admin");
const cookie = login.headers.get("set-cookie")?.split(";")[0];
assert.ok(cookie?.startsWith("deptflow_session="));
assert.equal(/; Secure(?:;|$)/.test(login.headers.get("set-cookie")), proxy);
assert.equal((await request("GET", undefined, cookie)).status, 200);
assert.equal((await request("DELETE", undefined, cookie)).status, 200);
assert.equal((await request("GET", undefined, cookie)).status, 401);
console.log("Docker deployment smoke passed: authentication, administrator membership, origin denial and session revocation.");
if (process.env.GITHUB_ACTIONS === "true" && !proxy) await verifyOpsHost(saved);
