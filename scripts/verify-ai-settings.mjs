import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";

export async function verifyAiSettings(
  { request, object, a, b, oa, restart },
  { workspace, editor },
  { reportId, week },
  ownerUrl,
) {
  const settings = "/api/orgs/" + oa + "/ai-settings";
  const analysis = workspace + "/report-analysis?week=" + week + "&reportId=" + reportId;
  const foreign = (await object(b, "GET", "/api/session")).organizations[0].id;
  const foreignSettings = "/api/orgs/" + foreign + "/ai-settings";
  const legacy = await object(a, "GET", settings);
  assert.equal(legacy.revision, 0);
  assert.equal(legacy.source, "environment");
  assert.equal(legacy.keyConfigured, true);
  assert.equal(legacy.model, "gpt-4.1-mini");
  const foreignBefore = await object(b, "GET", foreignSettings);
  await request(editor, "GET", settings, undefined, 403);
  await request(b, "GET", settings, undefined, 404);

  const key = "test-fixture-" + randomBytes(24).toString("hex");
  const update = { baseUrl: "https://gateway.example.test/v1", model: "custom-model", key, revision: 0 };
  await request(editor, "PATCH", settings, update, 403);
  await request(a, "PATCH", settings, { ...update, baseUrl: "http://gateway.example.test/v1" }, 400);
  await request(a, "PATCH", settings, { ...update, baseUrl: "https://127.0.0.1/v1" }, 400);
  await request(a, "PATCH", settings, { ...update, baseUrl: "https://key@gateway.example.test/v1" }, 400);
  const authorized = await object(a, "POST", analysis, { action: "authorize" });
  assert.equal(authorized.config.enabled, true);
  const saved = await object(a, "PATCH", settings, update);
  assert.equal(saved.baseUrl, update.baseUrl);
  assert.equal(saved.model, update.model);
  assert.equal(saved.revision, 1);
  assert.equal(saved.source, "custom");
  assert.equal(saved.keyConfigured, true);
  assert.ok(!JSON.stringify(saved).includes(key));
  assert.deepEqual(await object(b, "GET", foreignSettings), foreignBefore);
  assert.equal((await object(a, "GET", analysis)).config.enabled, false);
  const custom = await object(a, "POST", analysis, { action: "authorize" });
  assert.equal(custom.config.enabled, true);
  assert.equal(custom.config.model, update.model);
  assert.equal(custom.config.provider, update.baseUrl + "/chat/completions");
  assert.ok(!JSON.stringify(custom).includes(key));
  await request(a, "PATCH", settings, update, 409);
  await request(a, "PATCH", settings, { baseUrl: "https://different.example.test/v1", model: "m", revision: 1 }, 400);
  const withoutReplacement = await object(a, "PATCH", settings, {
    baseUrl: update.baseUrl, model: "updated-model", revision: saved.revision,
  });
  assert.equal(withoutReplacement.keyConfigured, true);
  assert.equal(withoutReplacement.revision, 2);
  assert.equal((await object(a, "GET", analysis)).config.enabled, false);
  await restart();
  assert.deepEqual(await object(a, "GET", settings), withoutReplacement);
  const db = new pg.Client({ connectionString: ownerUrl });
  await db.connect();
  try {
    const stored = (await db.query("SELECT * FROM organization_ai_settings WHERE organization_id=$1 ORDER BY revision", [oa])).rows;
    assert.equal(stored.length, 2);
    assert.ok(!JSON.stringify(stored).includes(key));
    const encrypted = (await db.query("SELECT key_ciphertext FROM organization_ai_secrets WHERE organization_id=$1", [oa])).rows[0];
    assert.match(encrypted.key_ciphertext, /^v1:/);
    assert.ok(!encrypted.key_ciphertext.includes(key));
    const cleared = await object(a, "PATCH", settings, {
      baseUrl: update.baseUrl, model: "updated-model", clearKey: true, revision: withoutReplacement.revision,
    });
    assert.equal(cleared.keyConfigured, false);
    assert.equal(cleared.source, "custom");
    assert.equal((await db.query("SELECT 1 FROM organization_ai_secrets WHERE organization_id=$1", [oa])).rowCount, 0);
  } finally {
    await db.end();
  }
  assert.equal((await object(a, "GET", analysis)).config.enabled, false);
  await request(a, "POST", analysis, { action: "authorize" }, 409);
  console.log("PASS 组织 AI 配置权限、拒绝非 HTTPS 私网地址、密钥加密、配置变更重新授权与重启回读");
}
