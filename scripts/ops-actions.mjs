import { backupChecks, catalog, finalStates, hash, hashPattern, idPattern, OpsError, queued, readJson, readPhase, recentStatus, savedJobs, saveJson, validMaintenanceAction } from "./ops-state.mjs";

const labels = {
  succeeded: "已确认目标版本运行且健康。",
  BASELINE_CHANGED: "实际运行版本与请求基线不同。",
  RELEASE_UNAVAILABLE: "发布已移除或签名无法验证。",
  DEPLOYMENT_FAILED: "部署在进入迁移前失败。",
  RECOVERY_REQUIRED: "迁移或启动阶段未能确认成功，请检查恢复点。",
  INTERRUPTED: "执行器中断，已停止该次请求。",
  REQUEST_UNAVAILABLE: "请求已过期或维护权限已撤销。",
  OPERATION_FAILED: "操作未达到预期状态，请检查当前服务状态。",
  BACKUP_INVALID: "备份不存在、归属不符或校验失败。",
  RESTORE_REHEARSAL_FAILED: "隔离恢复预演失败。",
};

const result = (value, status = 200) => ({ status, value });

function describe(job, base) {
  const backupId = job.backupId ?? (job.action === "backup" && job.state === "succeeded" ? job.id : undefined);
  return {
    jobId: job.id, state: job.state ?? "queued", phase: job.phase ?? null,
    ...(job.action ? { action: job.action } : { releaseId: job.releaseId, previousReleaseId: job.expectedCurrentReleaseId }),
    ...(backupId ? { backupId } : {}),
    updatedAt: job.updatedAt ?? job.queuedAt, statusUrl: `${base}/${job.action ? "jobs" : "upgrades"}/${job.id}`,
    ...(job.error ? { error: { code: job.error, summary: labels[job.error] ?? "维护任务失败。" } } : {}),
  };
}

async function requestAction(files, options) {
  const { actor, actorPattern, base, idempotencyKey, instanceId, readInput, signJob } = options;
  if (!signJob) throw new OpsError(403, "MAINTENANCE_DEPLOY_REQUIRED", "需要部署密钥才能提交维护操作。");
  if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._-]{8,128}$/.test(idempotencyKey))
    throw new OpsError(400, "IDEMPOTENCY_KEY_REQUIRED", "请提供有效的 Idempotency-Key。");
  const input = await readInput();
  if (!input || typeof input !== "object" || Object.keys(input).length !== (input.backupId === undefined ? 1 : 2) || !validMaintenanceAction(input))
    throw new OpsError(400, "INVALID_ACTION", "请选择支持的维护操作并提供所需参数。");
  const id = hash(`${actor}\0action\0${idempotencyKey}`);
  const prior = async () => {
    const job = await details(files, id, actorPattern);
    if (!job) return null;
    if (job.action !== input.action || job.backupId !== input.backupId)
      throw new OpsError(409, "IDEMPOTENCY_CONFLICT", "此幂等键已用于其他维护请求。");
    return result(describe(job, base), finalStates.includes(job.state) ? 200 : 202);
  };
  const existing = await prior();
  if (existing) return existing;
  const busy = () => new OpsError(409, "MAINTENANCE_IN_PROGRESS", "已有维护任务。");
  if (await readJson(files.running)) throw busy();
  const status = await readJson(files.status);
  if (!recentStatus(status) || !status.operationsSupported || !hashPattern.test(instanceId))
    throw new OpsError(503, "STATUS_UNAVAILABLE", "执行器尚未就绪。");
  if (!backupChecks.includes(input.action) && (status.recoveryRequired || await readJson(files.recovery)))
    throw new OpsError(409, "RECOVERY_REQUIRED", labels.RECOVERY_REQUIRED);
  const item = { id, instance: instanceId, actor, action: input.action,
    ...(input.backupId ? { backupId: input.backupId } : {}), queuedAt: new Date().toISOString() };
  try {
    await saveJson(files.request, { ...item, proof: signJob(item) }, { exclusive: true });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const queuedResult = await prior();
    if (queuedResult) return queuedResult;
    throw busy();
  }
  return result(describe(item, base), 202);
}

async function details(files, id, actorPattern) {
  const job = await readJson(files.job(id));
  if (job) return job.state === "running" ? { ...job, phase: await readPhase(files, id) ?? job.phase } : job;
  const waiting = await queued(files, actorPattern);
  if (waiting?.id === id) return waiting;
  return readJson(files.job(id));
}

async function requestUpgrade(files, options) {
  const { idempotencyKey, actor, actorPattern, base, signJob, instanceId, readInput } = options;
  if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._-]{8,128}$/.test(idempotencyKey))
    throw new OpsError(400, "IDEMPOTENCY_KEY_REQUIRED", "请提供有效的 Idempotency-Key。");
  const input = await readInput();
  if (!input || typeof input !== "object" || Object.keys(input).length !== 2 ||
      typeof input.releaseId !== "string" || typeof input.expectedCurrentReleaseId !== "string" ||
      !idPattern.test(input.releaseId) || !idPattern.test(input.expectedCurrentReleaseId))
    throw new OpsError(400, "INVALID_UPGRADE", "需要发布标识和当前运行版本标识。");
  const { releaseId, expectedCurrentReleaseId } = input;
  const id = hash(`${actor}\0${idempotencyKey}`);
  const known = await details(files, id, actorPattern);
  function original(job) {
    if (job.releaseId !== releaseId || job.expectedCurrentReleaseId !== expectedCurrentReleaseId)
      throw new OpsError(409, "IDEMPOTENCY_CONFLICT", "此幂等键已用于其他升级请求。");
    return result(describe(job, base), finalStates.includes(job.state) ? 200 : 202);
  }
  function conflict(existing) {
    return result({ error: "升级请求已存在。", code: "UPGRADE_IN_PROGRESS", ...(existing ? describe(existing, base) : {}) }, 409);
  }
  if (known) return original(known);
  const running = await readJson(files.running);
  if (running) return conflict(await details(files, running.job.id, actorPattern) ?? running.job);
  const observed = await readJson(files.status);
  if (!recentStatus(observed) || !observed.activeRelease)
    throw new OpsError(503, "STATUS_UNAVAILABLE", "执行器尚未确认当前运行版本。");
  if (observed.recoveryRequired || await readJson(files.recovery)) throw new OpsError(409, "RECOVERY_REQUIRED", labels.RECOVERY_REQUIRED);
  if (!(await catalog(files)).some((release) => release.id === releaseId))
    throw new OpsError(404, "RELEASE_UNAVAILABLE", "目标发布未获准部署或不适用于此实例。");
  if (observed.activeRelease.id !== expectedCurrentReleaseId)
    throw new OpsError(409, "BASELINE_CHANGED", labels.BASELINE_CHANGED);
  if (releaseId === expectedCurrentReleaseId) throw new OpsError(409, "RELEASE_ALREADY_ACTIVE", "目标发布已在运行。");
  const item = { id, releaseId, expectedCurrentReleaseId, actor, queuedAt: new Date().toISOString() };
  const signedItem = signJob ? { ...item, instance: instanceId } : item;
  try {
    await saveJson(files.request, signJob ? { ...signedItem, proof: signJob(signedItem) } : signedItem, { exclusive: true });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const known = await details(files, id, actorPattern);
    if (known) return original(known);
    const existing = await queued(files, actorPattern);
    return existing?.id === id ? original(existing) : conflict(existing);
  }
  return result(describe(item, base), 202);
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
    time: job.updatedAt, level: job.state === "succeeded" ? "info" : "error", source: job.action ?? "upgrade", code: job.error ?? job.state,
    summary: job.action && job.state === "succeeded" ? "维护操作已完成。" : labels[job.error ?? job.state] ?? "维护任务结束。",
  })), nextCursor: items.length > at + 1 + limit ? selected.at(-1).id : null };
}

export function operationPath(url, base) {
  const path = url.pathname.slice(base.length);
  if (url.pathname !== `${base}${path}`) return null;
  if (["/status", "/releases", "/logs", "/upgrades", "/jobs", "/backups"].includes(path)) return path;
  return /^\/(upgrades|jobs)\/[a-f0-9]{64}$/.test(path) ? path : null;
}

export async function runOperation(files, options) {
  const { url, method, base, actorPattern, instanceId, liveStatus } = options;
  const path = operationPath(url, base);
  if (path === "/upgrades" && method === "POST") return requestUpgrade(files, options);
  if (path === "/jobs" && method === "POST" && options.allowOperations) return requestAction(files, options);
  if (method !== "GET") throw new OpsError(405, "METHOD_NOT_ALLOWED");
  if (path === "/status") {
    const observed = await readJson(files.status);
    const running = await readJson(files.running);
    const waiting = running?.job ?? await queued(files, actorPattern);
    const job = waiting ? await details(files, waiting.id, actorPattern) ?? waiting : null;
    const fresh = recentStatus(observed);
    const local = liveStatus ? await liveStatus() : null;
    return result({
      instanceId, observedAt: observed?.observedAt ?? null,
      activeRelease: observed?.activeRelease ?? null,
      health: local?.health ?? (fresh ? observed.health : { app: "unknown", database: "unknown" }),
      ...(local || options.allowOperations ? { version: local?.version ?? (fresh ? observed.activeRelease?.version ?? null : null),
        upgradeWorkerReady: Boolean(fresh && observed.activeRelease) } : {}),
      ...(options.allowOperations ? { operationsReady: Boolean(fresh && observed.operationsSupported),
        activeOperation: job?.action && !finalStates.includes(job.state) ? describe(job, base) : null } : {}),
      activeUpgrade: job && !job.action && !finalStates.includes(job.state) ? describe(job, base) : null,
      recoveryRequired: Boolean(observed?.recoveryRequired || await readJson(files.recovery)),
    });
  }
  if (path === "/logs") return result(await logs(files, url.searchParams));
  if (path === "/releases") return result({ items: await catalog(files) });
  if (options.allowOperations && path === "/backups") {
    const observed = await readJson(files.status);
    if (!recentStatus(observed) || !Array.isArray(observed.backups)) throw new OpsError(503, "STATUS_UNAVAILABLE");
    const after = url.searchParams.get("after");
    if (after !== null && !hashPattern.test(after)) throw new OpsError(400, "INVALID_BACKUP_CURSOR");
    const page = observed.backups.filter((id) => after === null || id > after).slice(0, 51);
    return result({ items: page.slice(0, 50).map((backupId) => ({ backupId })), nextCursor: page.length > 50 ? page[49] : null });
  }
  if (path?.startsWith("/upgrades/")) {
    const job = await details(files, path.slice("/upgrades/".length), actorPattern);
    if (job && !job.action) return result(describe(job, base));
  }
  if (options.allowOperations && path?.startsWith("/jobs/")) {
    const job = await details(files, path.slice("/jobs/".length), actorPattern);
    if (job?.action) return result(describe(job, base));
  }
  throw new OpsError(404, "NOT_FOUND");
}
