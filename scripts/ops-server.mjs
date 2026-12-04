import { createServer } from "node:http";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createCloudflareAccessVerifier, OpsAccessError } from "../src/server/ops/cloudflare-access.ts";
import { operationPath, runOperation } from "./ops-actions.mjs";
import { config, operationsFiles, OpsError } from "./ops-state.mjs";

function json(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(payload));
}

async function readPayload(request) {
  if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json")
    throw new OpsError(415, "JSON_REQUIRED", "请提交 JSON。");
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 2048) { request.resume(); throw new OpsError(413, "PAYLOAD_TOO_LARGE", "请求太大。"); }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new OpsError(400, "INVALID_UPGRADE"); }
}

export async function startOperationsServer(directory, dependencies) {
  const files = operationsFiles(directory);
  const settings = await config(files);
  let permissions = settings.services;
  const authorize = createCloudflareAccessVerifier({
    teamDomain: settings.teamDomain, audience: settings.audience,
    permissionsFor: (id) => new Set(permissions[id] ?? []),
  }, dependencies);
  const base = "/v1";
  const server = createServer({ requestTimeout: 12_000, headersTimeout: 8000, maxHeaderSize: 16_384 }, async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      const path = operationPath(url, base);
      const upgrade = path === "/upgrades" && request.method === "POST";
      permissions = (await config(files)).services;
      const { clientId } = await authorize(request.headers["cf-access-jwt-assertion"] ?? null, upgrade ? "deploy:write" : "diagnostics:read");
      response.once("finish", () => {
        const route = path?.startsWith("/upgrades/") ? "/upgrades/:id" : path ?? "unknown";
        console.info(JSON.stringify({ time: new Date().toISOString(), actor: clientId, route, status: response.statusCode }));
      });
      const { status, value } = await runOperation(files, {
        url, method: request.method, base, actor: clientId, instanceId: settings.instanceId,
        idempotencyKey: request.headers["idempotency-key"], readInput: () => readPayload(request),
      });
      return json(response, status, value);
    } catch (error) {
      if (error instanceof OpsError || error instanceof OpsAccessError)
        return json(response, error.status, { error: error.message, ...(error instanceof OpsError ? { code: error.code } : {}) });
      return json(response, 503, { error: "维护服务暂不可用。", code: "OPS_UNAVAILABLE" });
    }
  });
  server.listen(settings.port, "127.0.0.1");
  await once(server, "listening");
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await startOperationsServer(process.argv[2] ?? "/ops"); }
  catch { console.error("无法启动 DeptFlow 回环维护服务。"); process.exitCode = 1; }
}
