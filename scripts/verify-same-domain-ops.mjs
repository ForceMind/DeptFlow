import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { authorizeMaintenance } from "./maintenance-auth.mjs";
import { runOperation } from "./ops-actions.mjs";
import { operationsFiles, readJson, saveJson, sourceRepo } from "./ops-state.mjs";
import { runWorker } from "./ops-worker.mjs";
import { beginMaintenanceAudit, sameDomainOperation } from "./same-domain-ops.mjs";

const directory = await mkdtemp(join(tmpdir(), "deptflow-same-domain-"));
const files = operationsFiles(directory);
const instance = "b".repeat(64);
const accessActor = `${"c".repeat(32)}.access`;
const keys = [generateKeyPairSync("ed25519"), generateKeyPairSync("ed25519")];
const diagnostics = [generateKeyPairSync("ed25519"), generateKeyPairSync("ed25519")];
const releaseKey = generateKeyPairSync("ed25519");
const platform = `linux/${process.arch === "x64" ? "amd64" : process.arch}`;
const release = (id, mark) => ({ id, version: "0.7.2", sourceSha: mark.repeat(40), imageDigest: `sha256:${mark.repeat(64)}`, platform, deployProtocol: 1 });
const [original, first, second, third] = [release("original", "0"), release("first", "1"), release("second", "2"), release("third", "3")];
const base = "/api/maintenance";
const url = `https://deptflow.example.test${base}`;
const health = { app: "healthy", database: "healthy" };
let active = original;
let executions = 0;

const host = {
  inspect: async () => ({ health, activeRelease: active }),
  deploy: async (target, baseline, job) => {
    assert.equal(baseline.id, active.id);
    executions++;
    await writeFile(files.phase(job.id), "health_check");
    active = target;
  },
};
const run = () => runWorker(directory, host, instance);
const configure = (key, path = files.maintenanceKey) => writeFile(path, key.publicKey.export({ type: "spki", format: "pem" }));
const header = (key, prefix = "dfm") => `Bearer ${prefix}_${key.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url")}`;
const live = async () => ({ version: "0.7.2", health });
const operation = (path, key, data, id = "same-domain-key", prefix = "dfm") => sameDomainOperation(directory, instance, new Request(`${url}${path}`, {
  method: data ? "POST" : "GET", headers: { ...(key ? { authorization: header(key, prefix) } : {}), "Idempotency-Key": id },
}), async () => data, live);
const diagnose = (path, key = diagnostics[0]) => operation(path, key, undefined, undefined, "dfd");
const upgrade = (key, target, baseline, id) => operation("/upgrades", key, { releaseId: target.id, expectedCurrentReleaseId: baseline.id }, id);
const denies = (status) => (error) => error.status === status;

try {
  await Promise.all([dirname(files.config), dirname(files.request), dirname(files.appRequest), files.jobs, dirname(files.phase("fixture"))]
    .map((path) => mkdir(path, { recursive: true })));
  await assert.rejects(operation("/status", keys[0]), denies(404));
  await assert.rejects(diagnose("/status"), denies(404));
  await configure(diagnostics[0], files.diagnosticsKey);
  assert.equal((await diagnose("/status")).value.health.database, "healthy");
  assert.deepEqual((await diagnose("/logs")).value.items, []);
  await assert.rejects(operation("/status", keys[0]), denies(401));
  await assert.rejects(operation("/status", diagnostics[0]), denies(401));
  await assert.rejects(sameDomainOperation(directory, instance, new Request(`${url}/upgrades`, {
    method: "POST", headers: { authorization: header(diagnostics[0], "dfd") },
  }), () => assert.fail("诊断权限不能读取升级请求体"), live), denies(403));
  assert.equal(await readJson(files.appRequest), null);
  await configure(keys[0]);
  await assert.rejects(operation("/status"), denies(401));
  await assert.rejects(operation("/status", keys[1]), denies(401));
  await assert.rejects(operation("/status", diagnostics[0]), denies(401));
  await assert.rejects(diagnose("/status", keys[0]), denies(401));
  assert.equal((await operation("/status", keys[0])).value.upgradeWorkerReady, false);
  await assert.rejects(upgrade(keys[0], first, original, "not-ready"), denies(503));
  assert.equal(await readJson(files.appRequest), null);
  const manifest = JSON.stringify({ schema: 1, repository: sourceRepo, releases: [original, first, second, third] });
  await writeFile(files.catalog, manifest);
  await writeFile(files.signature, sign(null, Buffer.from(manifest), releaseKey.privateKey).toString("base64"));
  await writeFile(files.key, releaseKey.publicKey.export({ type: "spki", format: "pem" }));
  await run();
  assert.equal((await diagnose("/releases")).value.items.length, 4);

  const originalAuth = await authorizeMaintenance(files, header(keys[0]));
  const fixture = { instance, id: "d".repeat(64), actor: originalAuth.actor,
    releaseId: first.id, expectedCurrentReleaseId: original.id, queuedAt: new Date().toISOString() };
  const signed = (job) => ({ ...job, proof: originalAuth.signJob(job) });
  const diagnosticSigner = await authorizeMaintenance({ ...files, maintenanceKey: files.diagnosticsKey }, header(diagnostics[0]));
  const diagnosticJob = { ...fixture, actor: diagnosticSigner.actor };
  assert.equal((await authorizeMaintenance(files, header(diagnostics[0], "dfd"))).signJob, undefined);
  for (const forged of [fixture, { ...signed(fixture), actor: accessActor }, { ...signed(fixture), releaseId: second.id },
    { ...diagnosticJob, proof: diagnosticSigner.signJob(diagnosticJob) }, signed({ ...fixture, instance: "a".repeat(64) }),
    signed({ ...fixture, queuedAt: new Date(Date.now() + 60_000).toISOString() }),
    { ...signed(fixture), queuedAt: new Date(Date.now() - 11 * 60_000).toISOString() }]) {
    await saveJson(files.appRequest, forged);
    await run();
    assert.equal(await readJson(files.appRequest), null);
    assert.equal(await readJson(files.job(fixture.id)), null);
    assert.equal(executions, 0);
  }

  const old = await upgrade(keys[0], first, original, "old-key-request");
  assert.equal(old.status, 202);
  await configure(keys[1]);
  await assert.rejects(operation("/status", keys[0]), denies(401));
  assert.equal((await diagnose("/status")).status, 200);
  await run();
  assert.equal(executions, 0);
  assert.equal(await readJson(files.job(old.value.jobId)), null);

  const expiring = await upgrade(keys[1], first, original, "expired-key-request");
  assert.equal(expiring.status, 202);
  const currentAuth = await authorizeMaintenance(files, header(keys[1]));
  const pending = await readJson(files.appRequest);
  const expired = { ...pending, queuedAt: new Date(Date.now() - 11 * 60_000).toISOString() };
  expired.proof = currentAuth.signJob(expired);
  await saveJson(files.appRequest, expired);
  await run();
  assert.equal(executions, 0);
  assert.equal(await readJson(files.appRequest), null);
  const terminal = await readJson(files.job(expiring.value.jobId));
  assert.equal(terminal.state, "failed");
  assert.equal(terminal.phase, "preflight");
  assert.equal(terminal.error, "REQUEST_UNAVAILABLE");
  assert.equal(terminal.proof, undefined);
  const observed = await diagnose(`/upgrades/${expiring.value.jobId}`);
  assert.equal(observed.status, 200);
  assert.equal(observed.value.error.code, "REQUEST_UNAVAILABLE");
  assert.equal((await diagnose("/logs")).value.items[0].code, "REQUEST_UNAVAILABLE");
  const expiredRetry = await upgrade(keys[1], first, original, "expired-key-request");
  assert.deepEqual(expiredRetry, observed);
  await assert.rejects(upgrade(keys[1], second, original, "expired-key-request"), denies(409));
  // Restore the queue file to reproduce a restart between recording the terminal job and unlinking it.
  await saveJson(files.appRequest, expired);
  await run();
  assert.equal(executions, 0);
  assert.equal(await readJson(files.appRequest), null);
  assert.deepEqual(await readJson(files.job(expiring.value.jobId)), terminal);

  const accepted = await upgrade(keys[1], first, original, "valid-key-request");
  assert.equal(accepted.status, 202);
  assert.equal((await upgrade(keys[1], first, original, "valid-key-request")).value.jobId, accepted.value.jobId);
  const replay = await readJson(files.appRequest);
  await run();
  assert.equal((await operation(`/upgrades/${accepted.value.jobId}`, keys[1])).value.state, "succeeded");
  assert.equal((await readJson(files.job(accepted.value.jobId))).proof, undefined);
  await saveJson(files.appRequest, replay);
  await run();
  assert.equal(executions, 1);

  await saveJson(files.config, { instanceId: "fixture", port: 8171, teamDomain: "fixture.cloudflareaccess.com",
    audience: "f".repeat(64), services: { [accessActor]: ["deploy:write"] } });
  const [access, app] = await Promise.all([
    runOperation(files, { url: new URL("http://127.0.0.1/v1/upgrades"), base: "/v1", method: "POST", actor: accessActor,
      idempotencyKey: "access-queue", readInput: async () => ({ releaseId: second.id, expectedCurrentReleaseId: first.id }) }),
    upgrade(keys[1], third, first, "parallel-queue"),
  ]);
  assert.equal(access.status, 202);
  assert.equal(app.status, 202);
  await run();
  await run();
  assert.equal(executions, 2);
  assert.equal((await operation(`/upgrades/${app.value.jobId}`, keys[1])).value.error.code, "BASELINE_CHANGED");

  const recovery = await upgrade(keys[1], third, second, "interrupted-queue");
  const { id, releaseId, expectedCurrentReleaseId, actor, queuedAt } = await readJson(files.appRequest);
  await saveJson(files.running, { source: "app", job: { id, releaseId, expectedCurrentReleaseId, actor, queuedAt } });
  await writeFile(files.phase(id), "migrate");
  await unlink(files.appRequest);
  await run();
  assert.equal((await operation(`/upgrades/${recovery.value.jobId}`, keys[1])).value.state, "needs_recovery");
  assert.equal(executions, 2);
  await configure(diagnostics[1], files.diagnosticsKey);
  await assert.rejects(diagnose("/status"), denies(401));
  assert.equal((await diagnose("/status", diagnostics[1])).status, 200);
  assert.equal((await operation("/status", keys[1])).status, 200);
  await unlink(files.maintenanceKey);
  await assert.rejects(operation("/status", keys[1]), denies(401));
  assert.equal((await diagnose("/status", diagnostics[1])).status, 200);
  await unlink(files.diagnosticsKey);
  await assert.rejects(diagnose("/status", diagnostics[1]), denies(404));

  const auditLines = [];
  const writeAudit = console.info;
  try {
    console.info = (line) => auditLines.push(JSON.parse(line));
    const request = new Request(`${url}/upgrades/${expiring.value.jobId}?sensitive=query`, {
      headers: { authorization: "Bearer sensitive-token", "Idempotency-Key": "sensitive-idempotency-key" },
    });
    for (const status of [401, 503]) {
      for (let index = 0; index < 35; index++) beginMaintenanceAudit(request).finish(status);
    }
    const successAudit = beginMaintenanceAudit(request);
    successAudit.authorized(currentAuth.actor);
    successAudit.finish(200);
    assert.equal(auditLines.filter((entry) => entry.status === 401).length, 30);
    assert.equal(auditLines.filter((entry) => entry.status === 503).length, 30);
    assert.equal(auditLines.at(-1).requestId, successAudit.requestId);
    assert.equal(auditLines.at(-1).actor, currentAuth.actor);
    assert.ok(auditLines.every((entry) => entry.route === "/upgrades/:id" && entry.method === "GET"));
    assert.ok(!JSON.stringify(auditLines).includes("sensitive"));
    assert.ok(!JSON.stringify(auditLines).includes(expiring.value.jobId));
  } finally { console.info = writeAudit; }
  console.log("PASS 同域双密钥、审计限量、验签、过期终态、幂等重放、双入口并发和运行任务恢复");
} finally { await rm(directory, { recursive: true, force: true }); }
