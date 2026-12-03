import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
  }
}

export function json(value: unknown, status = 200): Response {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "no-store, private", Vary: "Cookie" },
  });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError)
    return json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, error.status);
  if (error instanceof ZodError)
    return json({ error: "请检查字段、长度与版本后重新提交。" }, 400);
  const id = crypto.randomUUID();
  console.error(
    "DeptFlow request failed",
    id,
    error instanceof Error ? error.name : "Unknown",
  );
  return json({ error: "服务暂时不可用，请稍后重试。", requestId: id }, 503);
}

export function guardOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const target = new URL(request.url);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname);
  const configured = process.env.APP_ORIGIN;
  if (!configured && (process.env.NODE_ENV === "production" || !local))
    throw new HttpError(503, "服务尚未配置工作台来源地址。");
  if (!origin || origin !== (configured ?? target.origin))
    throw new HttpError(403, "请求来源未获允许。");
}

export async function readJson(request: Request, limit = 32 * 1024): Promise<unknown> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  ) {
    throw new HttpError(415, "请使用 JSON 请求。");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "请求必须包含数据。");
  let size = 0;
  let content = "";
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new HttpError(413, "输入内容过长。");
      }
      content += decoder.decode(value, { stream: true });
    }
    return JSON.parse(content + decoder.decode());
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "请求数据格式无效。");
  } finally {
    reader.releaseLock();
  }
}
