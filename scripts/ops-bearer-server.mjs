import { createServer } from "node:http";
import { once } from "node:events";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { json, readPayload } from "./ops-http.mjs";
import { hashPattern } from "./ops-state.mjs";
import { beginMaintenanceAudit, OpsError, sameDomainOperation } from "./same-domain-ops.mjs";

export async function startMaintenanceServer(directory, { origin, port, instanceId }) {
  const configured = new URL(origin);
  if (configured.protocol !== "https:" || configured.origin !== origin ||
      !Number.isInteger(port) || port < 1024 || port > 65535 || !hashPattern.test(instanceId))
    throw new Error("Invalid independent maintenance listener settings");

  const server = createServer({ requestTimeout: 12_000, headersTimeout: 8000, maxHeaderSize: 16_384 }, async (incoming, response) => {
    const target = incoming.url ?? "";
    if (target === "/healthz" && incoming.method === "GET") {
      response.writeHead(204);
      return response.end();
    }
    if (!target.startsWith("/api/maintenance/") || target.includes("\\") ||
        !["GET", "POST"].includes(incoming.method))
      return json(response, 404, { error: "NOT_FOUND" });
    const request = new Request(origin + target, { method: incoming.method, headers: incoming.headers });
    const audit = beginMaintenanceAudit(request);
    response.setHeader("X-Request-Id", audit.requestId);
    response.once("finish", () => audit.finish(response.statusCode));
    try {
      const suppliedOrigin = request.headers.get("origin");
      const forwardedHost = request.headers.get("x-forwarded-host");
      if (request.headers.get("host") !== configured.host ||
          (forwardedHost !== null && forwardedHost !== configured.host) ||
          request.headers.get("x-forwarded-proto") !== "https" ||
          (suppliedOrigin && suppliedOrigin !== origin))
        throw new OpsError(403, "ORIGIN_DENIED", "请通过工作台的 HTTPS 地址访问维护接口。");
      const { status, value } = await sameDomainOperation(
        directory, instanceId, request, () => readPayload(incoming), undefined, audit.authorized, true,
      );
      return json(response, status, value);
    } catch (error) {
      if (error instanceof OpsError) return json(response, error.status, { error: error.message, code: error.code });
      return json(response, 503, { error: "维护服务暂不可用。", requestId: audit.requestId });
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await startMaintenanceServer("/ops", { origin: process.env.APP_ORIGIN, port: Number(process.env.MAINTENANCE_PORT),
      instanceId: process.env.DEPTFLOW_OPS_INSTANCE_ID });
  } catch {
    console.error("无法启动 DeptFlow 回环维护服务。");
    process.exitCode = 1;
  }
}
