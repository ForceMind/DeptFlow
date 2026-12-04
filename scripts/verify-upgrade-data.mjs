// Use the isolated Compose upstream with the same headers as its HTTPS proxy.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { parseState } from "./deploy-state.mjs";

const [mode, stateFile, snapshotFile, version] = process.argv.slice(2);
const state = parseState(await readFile(stateFile, "utf8"));
const origin = new URL(state.APP_ORIGIN);
const upstream = `http://127.0.0.1:${state.APP_PORT}`;
assert.equal(origin.protocol, "https:");
assert.match(state.APP_PORT, /^\d+$/);

async function request(method, path, { body, cookie, key, idempotency, status = 200 } = {}) {
  const headers = { Origin: origin.origin, Host: origin.host, "X-Forwarded-Host": origin.host,
    "X-Forwarded-Proto": "https", "Content-Type": "application/json",
    ...(cookie ? { Cookie: cookie } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}),
    ...(idempotency ? { "Idempotency-Key": idempotency } : {}),
  };
  const reply = await new Promise((resolve, reject) => {
    const req = httpRequest(upstream + path, { method, headers, signal: AbortSignal.timeout(15000) }, (response) => {
      const parts = [];
      response.on("data", (part) => parts.push(part));
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers,
        body: Buffer.concat(parts).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body && JSON.stringify(body));
  });
  assert.equal(reply.status, status, `${method} ${path}`);
  return { ...reply, body: JSON.parse(reply.body) };
}

async function login(email) {
  const reply = await request("POST", "/api/session", { body: { email, password: process.env.ACCOUNT_PASSWORD } });
  const { user, organizations } = reply.body;
  assert.equal(user.email, email);
  assert.equal(organizations.length, 1);
  assert.equal(organizations[0].role, "admin");
  const cookie = reply.headers["set-cookie"]?.[0].split(";")[0];
  assert.ok(cookie?.startsWith("deptflow_session="));
  return { cookie, user, org: organizations[0] };
}

const admin = await login(Buffer.from(state.ADMIN_EMAIL_B64, "base64").toString("utf8"));
const other = await login("release-foreign-admin@example.test");
assert.notEqual(admin.org.id, other.org.id);
const organization = `/api/orgs/${admin.org.id}`;
const foreign = `/api/orgs/${other.org.id}`;
const settings = `${organization}/ai-settings`;
const week = "?week=2026-11-30";
const forAdmin = (method, path, body, status) => request(method, path, { body, status, cookie: admin.cookie });

let workspaceId;
let reportId;
const stored = mode === "seed" ? null : JSON.parse(await readFile(snapshotFile, "utf8"));
if (mode === "seed") {
  const key = randomBytes(24).toString("hex");
  const model = "release-upgrade-fixture";
  const baseUrl = "https://provider.example.test/v1";
  const configured = (await forAdmin("PATCH", settings, { revision: 0, key, model, baseUrl })).body;
  assert.deepEqual(configured, { revision: 1, keyConfigured: true, source: "custom", model, baseUrl });
  workspaceId = (await forAdmin("POST", `${organization}/workspaces`, { name: "升级验收空间" }, 201)).body.id;
  const workspace = `${organization}/workspaces/${workspaceId}`;
  const reports = `${workspace}/reports`;
  const first = (await forAdmin("POST", reports + week, { body: "旧版合成周报原文第一版" }, 201)).body;
  await forAdmin("PATCH", `${reports}/${first.id}${week}`, { decision: "returned", note: "补充验收依据" });
  const revised = (await forAdmin("POST", reports + week, { body: "旧版合成周报原文第二版" }, 201)).body;
  reportId = revised.id;
  await forAdmin("PATCH", `${reports}/${reportId}${week}`, { decision: "accepted", note: "依据已确认" });
  await forAdmin("POST", `${workspace}/report-summaries${week}`, { body: "基于第二版的已冻结历史", sourceIds: [reportId] }, 201);
  const query = `${week}&reportId=${reportId}`;
  await forAdmin("POST", `${workspace}/report-analysis${query}`, { action: "authorize" });
} else {
  workspaceId = stored.workspaceId;
  reportId = stored.reportId;
}

const workspace = `${organization}/workspaces/${workspaceId}`;
const reports = `${workspace}/reports${week}`;
const profile = (await forAdmin("GET", settings)).body;
const revisions = (await forAdmin("GET", reports)).body.items;
const history = (await forAdmin("GET", `${workspace}/report-summaries${week}`)).body.items;
const analysis = (await forAdmin("GET", `${workspace}/report-analysis${week}&reportId=${reportId}`)).body.config;
assert.equal(revisions.length, 2);
assert.equal(history.length, 1);
assert.equal(history[0].sources[0].id, reportId);
assert.equal(analysis.enabled, true);
await request("GET", settings, { cookie: other.cookie, status: 404 });
await request("GET", reports, { cookie: other.cookie, status: 404 });
await forAdmin("GET", `${foreign}/ai-settings`, undefined, 404);
const snapshot = { users: [admin.user, other.user], organizations: [admin.org, other.org], workspaceId, reportId,
  profile, revisions, history, analysis };
if (stored) assert.deepEqual(snapshot, stored);
else await writeFile(snapshotFile, JSON.stringify(snapshot), { mode: 0o600 });

const maintenance = "/api/maintenance/status";
const maintenanceKey = process.env.DEPTFLOW_UPGRADE_KEY;
const diagnosticsKey = process.env.DEPTFLOW_UPGRADE_DIAGNOSTICS_KEY;
await request("GET", maintenance, { status: maintenanceKey || diagnosticsKey ? 401 : 404 });
for (const key of [maintenanceKey, diagnosticsKey].filter(Boolean)) {
  const status = (await request("GET", maintenance, { key })).body;
  assert.equal(status.version, version);
  assert.deepEqual(status.health, { app: "healthy", database: "healthy" });
}
if (maintenanceKey && mode !== "seed") {
  const upgrade = await request("POST", "/api/maintenance/upgrades", { key: maintenanceKey, body: {}, status: 400 });
  assert.equal(upgrade.body.code, "IDEMPOTENCY_KEY_REQUIRED");
}
if (diagnosticsKey) {
  const denied = await request("POST", "/api/maintenance/upgrades", { key: diagnosticsKey, body: {}, status: 403 });
  assert.equal(denied.body.code, "MAINTENANCE_DEPLOY_REQUIRED");
}

for (const { cookie } of [admin, other]) await request("DELETE", "/api/session", { cookie });

if (mode === "remote-upgrade") {
  assert.ok(maintenanceKey);
  const opts = { key: maintenanceKey };
  const baseline = (await request("GET", maintenance, opts)).body;
  assert.equal(baseline.version, "0.7.3");
  assert.equal(baseline.upgradeWorkerReady, true);
  assert.equal(baseline.activeUpgrade, null);
  const release = {
    id: "deptflow-0.7.4", version: "0.7.4", platform: "linux/amd64", deployProtocol: 1,
    sourceSha: "0df2e59a9d22550c3e37c41174db0836ce4d4572",
    imageDigest: "sha256:00a59ee2221939fab9354781086816a6d01324e860dd43fb82668ec304bbdc81",
  };
  const catalog = (await request("GET", "/api/maintenance/releases", opts)).body;
  assert.deepEqual(catalog.items, [release]);
  const queued = (await request("POST", "/api/maintenance/upgrades", { ...opts, status: 202, idempotency: "upgrade-bootstrap-ci",
    body: { releaseId: release.id, expectedCurrentReleaseId: baseline.activeRelease.id } })).body;
  assert.match(queued.jobId, /^[a-f0-9]{64}$/);
  const deadline = Date.now() + 4 * 60_000;
  let job;
  while (Date.now() < deadline) {
    // The original loopback upstream can be temporarily unavailable during replacement.
    job = await request("GET", `/api/maintenance/upgrades/${queued.jobId}`, opts).then((reply) => reply.body, () => null);
    if (job && ["succeeded", "failed", "needs_recovery"].includes(job.state)) break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  assert.equal(job?.state, "succeeded", job?.error?.code ?? "升级任务未成功");
  const live = (await request("GET", maintenance, opts)).body;
  assert.equal(live.version, release.version);
  assert.equal(live.activeRelease?.sourceSha, release.sourceSha);
  assert.equal(live.activeRelease?.imageDigest, release.imageDigest);
  assert.deepEqual(live.health, { app: "healthy", database: "healthy" });
  console.log("PASS 0.7.3 原域名维护入口提交固定 0.7.4 升级，真实宿主执行器完成任务");
}
