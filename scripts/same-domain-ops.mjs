import { randomUUID } from "node:crypto";
import { authorizeMaintenance, maintenanceActorPattern } from "./maintenance-auth.mjs";
import { operationPath, runOperation } from "./ops-actions.mjs";
import { hashPattern, operationsFiles, OpsError } from "./ops-state.mjs";

const base = "/api/maintenance";
const failedAuditLimit = 30;
const failedAuditWindowMs = 60_000;
let failureWindowStarted = performance.now();
const failedAudits = { client: 0, server: 0 };

function shouldAudit(status) {
  if (status < 400) return true;
  const now = performance.now();
  if (now - failureWindowStarted >= failedAuditWindowMs) {
    failureWindowStarted = now;
    failedAudits.client = 0;
    failedAudits.server = 0;
  }
  const category = status < 500 ? "client" : "server";
  if (failedAudits[category] >= failedAuditLimit) return false;
  failedAudits[category]++;
  return true;
}

export function beginMaintenanceAudit(request) {
  const requestId = randomUUID();
  const path = operationPath(new URL(request.url), base);
  const route = path?.replace(/\/[a-f0-9]{64}$/, "/:id") ?? "unknown";
  const method = ["GET", "POST"].includes(request.method) ? request.method : "OTHER";
  let actor = null;
  return {
    requestId,
    authorized(verifiedActor) { actor = verifiedActor; },
    finish(status) {
      if (shouldAudit(status))
        console.info(JSON.stringify({ event: "maintenance_request", time: new Date().toISOString(), requestId, route, method, status, actor }));
    },
  };
}

export async function sameDomainOperation(directory, instanceId, request, readInput, liveStatus, onAuthorized = () => {}, allowOperations = false) {
  const files = operationsFiles(directory);
  const auth = await authorizeMaintenance(files, request.headers.get("authorization"));
  onAuthorized(auth.actor);
  const url = new URL(request.url);
  const path = operationPath(url, base);
  if (path === "/upgrades" && request.method === "POST") {
    if (!auth.signJob) throw new OpsError(403, "MAINTENANCE_DEPLOY_REQUIRED", "需要部署密钥才能申请升级。");
    if (!hashPattern.test(instanceId)) throw new OpsError(503, "STATUS_UNAVAILABLE", "执行器尚未确认当前实例。");
  }
  return runOperation({ ...files, request: files.appRequest }, {
    ...auth, url, method: request.method, base, instanceId, liveStatus, readInput, allowOperations,
    actorPattern: maintenanceActorPattern, idempotencyKey: request.headers.get("idempotency-key"),
  });
}

export { OpsError };
