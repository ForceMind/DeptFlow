// Loaded only into the application process spawned by the Actions checks.
// Synthetic inputs stand in for the external provider without sending any data.
import assert from "node:assert/strict";

const fetchUpstream = globalThis.fetch;
const responses = new Map([
  ["空间编辑成员的原文", "冻结后任务"],
  ["打包检查已验证，提交记录已归档。", "打包检查"],
]);

globalThis.fetch = async (input, options) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith("https://api.openai.com/")) return fetchUpstream(input, options);
  assert.equal(url, "https://api.openai.com/v1/chat/completions");
  assert.equal(options.method, "POST");
  assert.equal(options.redirect, "error");
  assert.equal(new Headers(options.headers).get("authorization"), "Bearer deptflow-ci-fixture");
  const body = JSON.parse(options.body);
  assert.equal(body.store, false);
  const messages = body.messages.filter(({ role }) => role === "user");
  assert.equal(messages.length, 1);
  const evidence = messages[0].content;
  assert.ok(responses.has(evidence), "fixture accepts only exact synthetic original text");
  const content = JSON.stringify({ items: [{ summary: responses.get(evidence), evidence }] });
  return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
};
