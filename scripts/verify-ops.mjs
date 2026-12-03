import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startOperationsServer } from "./ops-server.mjs";
import { operationsFiles, readJson, saveJson, sourceRepo } from "./ops-state.mjs";
import { runWorker } from "./ops-worker.mjs";

const directory = await mkdtemp(join(tmpdir(), "deptflow-maintenance-"));
const files = operationsFiles(directory);
const identity = generateKeyPairSync("rsa", { modulusLength: 2048 });
const signer = generateKeyPairSync("ed25519");
const teamDomain = "maintenance-fixture.cloudflareaccess.com";
const audience = "a".repeat(64);
const reader = `${"b".repeat(32)}.access`;
const deployer = `${"c".repeat(32)}.access`;
const health = { app: "healthy", database: "healthy" };
const platform = `linux/${process.arch === "x64" ? "amd64" : process.arch}`;
const release = (id, mark) => ({ id, version: "0.7.0", sourceSha: mark.repeat(40), imageDigest: `sha256:${mark.repeat(64)}`, platform, deployProtocol: 1 });
const current = release("current", "1");
const next = release("next", "2");
const later = release("later", "3");
const another = release("another", "4");
let activeRelease = current;
let failAt = "";
let deployments = 0;
const host = {
  inspect: async () => ({ activeRelease, health }),
  deploy: async (target, baseline, request) => {
    assert.equal(baseline.id, activeRelease.id);
    assert.ok([next, later, another].some((value) => JSON.stringify(value) === JSON.stringify(target)));
    deployments++;
    await writeFile(files.phase(request.id), failAt || "health_check");
    if (failAt) throw new Error("sensitive-fixture-text");
    activeRelease = target;
  },
};

let server;
try {
  await Promise.all([dirname(files.config), dirname(files.request), files.jobs, dirname(files.phase("test"))].map((path) => mkdir(path, { recursive: true })));
  const trial = createServer().listen(0, "127.0.0.1");
  await once(trial, "listening");
  const { port } = trial.address();
  await new Promise((done) => trial.close(done));
  const settings = { instanceId: "actions-instance", port, teamDomain, audience, services: {
    [reader]: ["diagnostics:read"], [deployer]: ["diagnostics:read", "deploy:write"],
  } };
  await saveJson(files.config, settings);
  const payload = Buffer.from(JSON.stringify({ schema: 1, repository: sourceRepo, releases: [current, next, later, another] }));
  const signature = sign(null, payload, signer.privateKey).toString("base64");
  await writeFile(files.catalog, payload);
  await writeFile(files.signature, signature);
  await writeFile(files.key, signer.publicKey.export({ type: "spki", format: "pem" }));
  await runWorker(directory, host);
  const keys = [{ ...identity.publicKey.export({ format: "jwk" }), kid: "fixture-key", kty: "RSA", alg: "RS256", use: "sig" }];
  server = await startOperationsServer(directory, { fetch: async () => Response.json({ keys }), now: Date.now });
  assert.equal(server.address().address, "127.0.0.1");

  function token(client, aud) {
    const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const value = `${part({ alg: "RS256", kid: "fixture-key" })}.${part({
      type: "app", sub: "", common_name: client, iss: `https://${teamDomain}`, aud: [aud], iat: now, exp: now + 120,
    })}`;
    return `${value}.${sign("sha256", Buffer.from(value), identity.privateKey).toString("base64url")}`;
  }
  async function api(path, expected, { actor = reader, aud = audience, key = "fixture-key-001", data } = {}) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: data ? "POST" : "GET", headers: { "Content-Type": "application/json", "Idempotency-Key": key,
        ...(actor ? { "Cf-Access-Jwt-Assertion": token(actor, aud) } : {}) },
      body: data ? JSON.stringify(data) : undefined,
    });
    const body = await response.json();
    assert.ok([expected].flat().includes(response.status), `${path} expected ${expected}, received ${response.status} (${body.code ?? ""})`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return body;
  }
  const upgrade = (releaseId, expectedCurrentReleaseId, expected, key, actor = deployer) => api("/v1/upgrades", expected, {
    actor, key, data: { releaseId, expectedCurrentReleaseId },
  });
  await api("/v1/status", 401, { actor: null });
  await api("/v1/status", 401, { aud: "different-app" });
  assert.equal((await api("/v1/status", 200)).activeRelease.id, "current");
  assert.equal((await api("/v1/releases", 200)).items.length, 4);
  await upgrade("next", "current", 403, "readonly", reader);
  await upgrade("unknown", "current", 404, "unknown-release");
  assert.equal((await upgrade("next", "stale", 409, "stale-baseline")).code, "BASELINE_CHANGED");
  await api("/v1/upgrades", 400, { actor: deployer, data: { releaseId: "next", expectedCurrentReleaseId: "current", image: "invalid" } });
  const accepted = await upgrade("next", "current", 202, "next-release");
  assert.equal((await upgrade("next", "current", 202, "next-release")).jobId, accepted.jobId);
  assert.equal((await upgrade("later", "current", 409, "next-release")).code, "IDEMPOTENCY_CONFLICT");
  assert.equal((await upgrade("later", "current", 409, "later-release")).code, "UPGRADE_IN_PROGRESS");
  await runWorker(directory, host);
  assert.equal((await api(accepted.statusUrl, 200)).state, "succeeded");
  assert.equal((await upgrade("next", "current", 200, "next-release")).jobId, accepted.jobId);
  assert.equal((await readJson(files.job(accepted.jobId))).actor, deployer);
  assert.equal((await api("/v1/status", 200)).activeRelease.id, "next");

  failAt = "pull";
  const pull = await upgrade("later", "next", 202, "fixed-pull-failure");
  await runWorker(directory, host);
  assert.equal((await api(pull.statusUrl, 200)).state, "failed");
  assert.equal((await api("/v1/status", 200)).recoveryRequired, false);
  failAt = "migrate";
  const migration = await upgrade("later", "next", 202, "migration-failure");
  await runWorker(directory, host);
  assert.equal((await api(migration.statusUrl, 200)).state, "needs_recovery");
  assert.equal((await api("/v1/status", 200)).recoveryRequired, true);
  assert.equal((await upgrade("another", "next", 409, "blocked-after-migration")).code, "RECOVERY_REQUIRED");
  assert.equal(deployments, 3);
  const logs = await api("/v1/logs?limit=1", 200);
  assert.equal(logs.items.length, 1);
  assert.ok(logs.nextCursor);
  assert.doesNotMatch(JSON.stringify(logs), /sensitive-fixture-text|activationToken|password/i);
  await api(`/v1/logs?cursor=${logs.nextCursor}`, 200);
  await saveJson(files.config, { ...settings, services: { [reader]: [] } });
  await api("/v1/status", 403);
  await saveJson(files.config, settings);
  await writeFile(files.catalog, Buffer.concat([payload, Buffer.from("\n")]));
  await api("/v1/releases", 503);
  console.log("PASS 回环维护接口、身份隔离、签名发布、幂等、基线与迁移恢复保护");
} finally {
  if (server) await new Promise((done) => server.close(done));
  await rm(directory, { recursive: true, force: true });
}
