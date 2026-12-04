import { authorizeMaintenance, maintenanceActorPattern } from "./maintenance-auth.mjs";
import { operationPath, runOperation } from "./ops-actions.mjs";
import { hashPattern, operationsFiles, OpsError } from "./ops-state.mjs";

export async function sameDomainOperation(directory, instanceId, request, readInput, liveStatus) {
  const files = operationsFiles(directory);
  const auth = await authorizeMaintenance(files, request.headers.get("authorization"));
  const base = "/api/maintenance";
  const url = new URL(request.url);
  const path = operationPath(url, base);
  if (path === "/upgrades" && request.method === "POST" && !hashPattern.test(instanceId))
    throw new OpsError(503, "STATUS_UNAVAILABLE", "执行器尚未确认当前实例。");
  const reply = await runOperation({ ...files, request: files.appRequest }, {
    ...auth, url, method: request.method, base, instanceId, liveStatus, readInput,
    actorPattern: maintenanceActorPattern, idempotencyKey: request.headers.get("idempotency-key"),
  });
  const route = path?.startsWith("/upgrades/") ? "/upgrades/:id" : path ?? "unknown";
  console.info(JSON.stringify({ time: new Date().toISOString(), actor: auth.actor, route, status: reply.status }));
  return reply;
}

export { OpsError };
