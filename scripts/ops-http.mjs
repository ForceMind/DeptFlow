import { OpsError } from "./ops-state.mjs";

export function json(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(payload));
}

export async function readPayload(request) {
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
