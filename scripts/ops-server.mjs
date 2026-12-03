import { createServer } from "node:http";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createCloudflareAccessVerifier, OpsAccessError } from "../src/server/ops/cloudflare-access.ts";
import { catalog, config, finalStates, hash, hashPattern, idPattern, operationsFiles, OpsError, queued, readJson, readPhase, recentStatus, savedJobs, saveJson } from "./ops-state.mjs";

const activeStatus = "升级请求已存在。";
const labels = {
  succeeded: "已确认目标版本运行且健康。",
  BASELINE_CHANGED: "实际运行版本与请求基线不同。",
  RELEASE_UNAVAILABLE: "发布已移除或签名无法验证。",
  DEPLOYMENT_FAILED: "部署在进入迁移前失败。",
  RECOVERY_REQUIRED: "迁移或启动阶段未能确认成功，请检查恢复点。",
  INTERRUPTED: "执行器中断，已停止该次请求。",
};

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
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (Object.keys(input).length !== 2 || typeof input.releaseId !== "string" || typeof input.expectedCurrentReleaseId !== "string" ||
        !idPattern.test(input.releaseId) || !idPattern.test(input.expectedCurrentReleaseId)) throw new Error();
    return { releaseId: input.releaseId, expectedCurrentReleaseId: input.expectedCurrentReleaseId };
  } catch { throw new OpsError(400, "INVALID_UPGRADE", "需要发布标识和当前运行版本标识。"); }
}

function describe(job) {
  return {
    jobId: job.id, state: job.state ?? "queued", phase: job.phase ?? null,
    releaseId: job.releaseId, previousReleaseId: job.expectedCurrentReleaseId,
    updatedAt: job.updatedAt ?? job.queuedAt, statusUrl: `/v1/upgrades/${job.id}`,
    ...(job.error ? { error: { code: job.error, summary: labels[job.error] ?? "维护任务失败。" } } : {}),
  };
}

async function details(files, id) {
  const result = await readJson(files.job(id));
  if (result) return result.state === "running" ? { ...result, phase: await readPhase(files, id) ?? result.phase } : result;
  const waiting = await queued(files);
  if (waiting?.id === id) return waiting;
  return readJson(files.job(id));
}

async function requestUpgrade(files, request, actor) {
  const key = request.headers["idempotency-key"];
  if (typeof key !== "string" || !/^[A-Za-z0-9._-]{8,128}$/.test(key))
    throw new OpsError(400, "IDEMPOTENCY_KEY_REQUIRED", "请提供有效的 Idempotency-Key。");
  const input = await readPayload(request);
  const id = hash(`${actor}\0${key}`);
  const known = await details(files, id);
  function original(job) {
    if (job.releaseId !== input.releaseId || job.expectedCurrentReleaseId !== input.expectedCurrentReleaseId)
      throw new OpsError(409, "IDEMPOTENCY_CONFLICT", "此幂等键已用于其他升级请求。");
    return { status: finalStates.includes(job.state) ? 200 : 202, result: describe(job) };
  }
  if (known) return original(known);
  if (!(await catalog(files)).some((release) => release.id === input.releaseId))
    throw new OpsError(404, "RELEASE_UNAVAILABLE", "目标发布未获准部署或不适用于此实例。");
  const observed = await readJson(files.status);
  if (!recentStatus(observed) || !observed.activeRelease)
    throw new OpsError(503, "STATUS_UNAVAILABLE", "执行器尚未确认当前运行版本。");
  if (observed.recoveryRequired || await readJson(files.recovery)) throw new OpsError(409, "RECOVERY_REQUIRED", labels.RECOVERY_REQUIRED);
  if (observed.activeRelease.id !== input.expectedCurrentReleaseId)
    throw new OpsError(409, "BASELINE_CHANGED", labels.BASELINE_CHANGED);
  if (input.releaseId === input.expectedCurrentReleaseId)
    throw new OpsError(409, "RELEASE_ALREADY_ACTIVE", "目标发布已在运行。");
  const item = { id, ...input, actor, queuedAt: new Date().toISOString() };
  try { await saveJson(files.request, item, { exclusive: true }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    const existing = await queued(files);
    if (existing?.id === id) return original(existing);
    return { status: 409, result: { error: activeStatus, code: "UPGRADE_IN_PROGRESS", ...(existing ? describe(existing) : {}) } };
  }
  return { status: 202, result: describe(item) };
}

async function logs(files, parameters) {
  const limit = Number(parameters.get("limit") ?? 50);
  const cursor = parameters.get("cursor");
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || (cursor && !hashPattern.test(cursor)))
    throw new OpsError(400, "INVALID_LOG_CURSOR");
  const items = (await savedJobs(files)).filter((job) => finalStates.includes(job.state))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
  const at = cursor ? items.findIndex((job) => job.id === cursor) : -1;
  if (cursor && at === -1) throw new OpsError(400, "INVALID_LOG_CURSOR");
  const selected = items.slice(at + 1, at + 1 + limit);
  return { items: selected.map((job) => ({
    time: job.updatedAt, level: job.state === "succeeded" ? "info" : "error", source: "upgrade", code: job.error ?? job.state,
    summary: labels[job.error ?? job.state] ?? "维护任务结束。",
  })), nextCursor: items.length > at + 1 + limit ? selected.at(-1).id : null };
}

export async function startOperationsServer(directory, dependencies) {
  const files = operationsFiles(directory);
  const settings = await config(files);
  let permissions = settings.services;
  const authorize = createCloudflareAccessVerifier({
    teamDomain: settings.teamDomain, audience: settings.audience,
    permissionsFor: (id) => new Set(permissions[id] ?? []),
  }, dependencies);
  const server = createServer({ requestTimeout: 12_000, headersTimeout: 8000, maxHeaderSize: 16_384 }, async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      const pathname = url.pathname;
      const upgrade = pathname === "/v1/upgrades" && request.method === "POST";
      permissions = (await config(files)).services;
      const { clientId } = await authorize(request.headers["cf-access-jwt-assertion"] ?? null, upgrade ? "deploy:write" : "diagnostics:read");
      response.once("finish", () => {
        const route = ["/v1/status", "/v1/releases", "/v1/logs", "/v1/upgrades"].includes(pathname) ? pathname
          : /^\/v1\/upgrades\/[a-f0-9]{64}$/.test(pathname) ? "/v1/upgrades/:id" : "unknown";
        console.info(JSON.stringify({ time: new Date().toISOString(), actor: clientId, route, status: response.statusCode }));
      });
      if (upgrade) {
        const { status, result } = await requestUpgrade(files, request, clientId);
        return json(response, status, result);
      }
      if (request.method !== "GET") throw new OpsError(405, "METHOD_NOT_ALLOWED");
      if (pathname === "/v1/status") {
        const observed = await readJson(files.status);
        const waiting = await queued(files);
        const job = waiting ? await details(files, waiting.id) : null;
        const knownHealth = recentStatus(observed);
        return json(response, 200, {
          instanceId: settings.instanceId, observedAt: observed?.observedAt ?? null,
          activeRelease: observed?.activeRelease ?? null,
          health: knownHealth ? observed.health : { app: "unknown", database: "unknown" },
          activeUpgrade: job && !finalStates.includes(job.state) ? describe(job) : null,
          recoveryRequired: observed?.recoveryRequired ?? false,
        });
      }
      if (pathname === "/v1/logs") return json(response, 200, await logs(files, url.searchParams));
      if (pathname === "/v1/releases") return json(response, 200, { items: await catalog(files) });
      const id = /^\/v1\/upgrades\/([a-f0-9]{64})$/.exec(pathname)?.[1];
      const job = id ? await details(files, id) : null;
      if (job) return json(response, 200, describe(job));
      throw new OpsError(404, "NOT_FOUND");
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
