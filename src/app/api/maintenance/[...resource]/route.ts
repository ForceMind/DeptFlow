import { OpsError, sameDomainOperation } from "../../../../../scripts/same-domain-ops.mjs";
import metadata from "../../../../../package.json";
import { insecureLoopbackAllowed } from "../../../../server/auth";
import { pool } from "../../../../server/db";
import { errorResponse, HttpError, json, readJson } from "../../../../server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function guardTransport(request: Request) {
  const configured = process.env.APP_ORIGIN && new URL(process.env.APP_ORIGIN);
  if (!configured) throw new HttpError(404, "未找到资源。");
  const origin = request.headers.get("origin");
  if (origin && origin !== configured.origin) throw new HttpError(403, "请求来源未获允许。");
  const internal = new URL(request.url);
  const host = request.headers.get("host") ?? internal.host;
  if (insecureLoopbackAllowed(request)) return;
  const https = process.env.TRUST_HTTPS_PROXY === "true"
    ? request.headers.get("x-forwarded-proto") === "https" && request.headers.get("x-forwarded-host") === configured.host
    : internal.protocol === "https:";
  if (configured.protocol === "https:" && host === configured.host && https) return;
  throw new HttpError(403, "请通过工作台的 HTTPS 地址访问维护接口。");
}

async function handle(request: Request): Promise<Response> {
  try {
    guardTransport(request);
    const result = await sameDomainOperation(
      process.env.DEPTFLOW_OPS_DIRECTORY ?? "/run/deptflow-ops",
      process.env.DEPTFLOW_OPS_INSTANCE_ID ?? "deptflow",
      request,
      () => readJson(request, 2048),
      async () => {
        const database = await pool().query("SELECT 1").then(() => "healthy", () => "unavailable");
        return { version: metadata.version, health: { app: "healthy", database } };
      },
    );
    return json(result.value, result.status);
  } catch (error) {
    if (error instanceof OpsError) return json({ error: error.message, code: error.code }, error.status);
    return errorResponse(error);
  }
}

export const GET = handle;
export const POST = handle;
