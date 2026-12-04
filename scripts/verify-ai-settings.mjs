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

  const profiles = "/api/orgs/" + oa + "/ai/profiles";
  const assignments = "/api/orgs/" + oa + "/ai/assignments";
  const assign = assignments + "/report-extraction";
  const draft = { name: "周报主网关", baseUrl: update.baseUrl, modelIds: ["model-alpha", "model-beta"], apiKey: key };
  await request(editor, "POST", profiles, draft, 403);
  await request(b, "GET", profiles, undefined, 404);
  const named = await object(a, "POST", profiles, draft, 201);
  assert.equal(named.revision, 1);
  assert.equal(named.keyConfigured, true);
  assert.ok(!JSON.stringify(named).includes(key));
  assert.ok((await object(a, "GET", profiles)).items.some((item) => item.id === "legacy" && item.keyConfigured === false));
  const alternate = await object(a, "POST", profiles, { ...draft, name: "周报备用网关", apiKey: key + "-backup" }, 201);
  await request(b, "PATCH", "/api/orgs/" + foreign + "/ai/profiles/" + named.id, { revision: 1, name: "异组织" }, 404);
  await request(b, "POST", "/api/orgs/" + foreign + "/ai/model-list", { profileId: named.id, revision: 1 }, 404);
  const modelTest = "/api/orgs/" + oa + "/ai/model-test";
  const testInput = { profileId: named.id, revision: named.revision, modelId: "model-alpha" };
  await request(editor, "POST", modelTest, testInput, 403);
  await request(b, "POST", "/api/orgs/" + foreign + "/ai/model-test", testInput, 404);
  await request(a, "POST", modelTest, { ...testInput, revision: 0 }, 409);
  for (const baseUrl of ["http://gateway.example.test/v1", "https://127.0.0.1/v1"]) {
    await request(a, "POST", modelTest, { baseUrl, apiKey: key, modelId: testInput.modelId }, 400);
  }
  await request(a, "PUT", assign, { revision: 0, profileId: named.id, modelId: "unknown-model" }, 422);
  const route = { revision: 0, profileId: named.id, modelId: "model-alpha" };
  const routed = await object(a, "PUT", assign, route);
  assert.equal(routed.revision, 1);
  assert.equal(routed.authorized, false);
  assert.equal((await object(a, "GET", analysis)).config.model, "model-alpha");
  assert.equal((await object(a, "POST", analysis, { action: "authorize" })).config.enabled, true);
  assert.equal((await object(a, "PUT", assign, route)).revision, 1);

  const updated = await object(a, "PATCH", profiles + "/" + named.id, {
    revision: named.revision, name: "周报主连接", modelIds: [...draft.modelIds, "unused-model"],
  });
  assert.equal((await object(a, "GET", assignments)).items[0].authorized, true);
  await request(a, "PATCH", profiles + "/" + named.id, { revision: updated.revision, modelIds: ["model-beta"] }, 409);
  await request(a, "POST", profiles + "/" + named.id + "/archive", { revision: updated.revision }, 409);
  await request(a, "PATCH", profiles + "/" + named.id, { revision: updated.revision, baseUrl: "https://another.example.test/v1" }, 422);

  const switched = await object(a, "PUT", assign, { revision: 1, profileId: alternate.id, modelId: "model-alpha" });
  assert.equal(switched.authorized, false);
  assert.equal((await object(a, "GET", analysis)).config.enabled, false);
  await request(a, "PUT", assign, { revision: 1, profileId: null, modelId: null }, 409);
  const disabled = await object(a, "PUT", assign, { revision: 2, profileId: null, modelId: null });
  assert.equal(disabled.configured, false);
  assert.equal((await object(a, "GET", analysis)).config.configured, false);
  await object(a, "POST", profiles + "/" + named.id + "/archive", { revision: updated.revision });
  assert.ok(!(await object(a, "GET", profiles)).items.some((item) => item.id === named.id));
  assert.deepEqual((await object(b, "GET", "/api/orgs/" + foreign + "/ai/profiles")).items.map((item) => item.source), ["environment"]);
  await restart();
  assert.deepEqual((await object(a, "GET", assignments)).items[0], disabled);
  console.log("PASS 组织 AI 配置权限、拒绝非 HTTPS 私网地址、密钥加密、配置变更重新授权与重启回读");
  console.log("PASS AI 多连接、模型分配、显式停用、版本冲突、历史授权边界与租户隔离");
}
