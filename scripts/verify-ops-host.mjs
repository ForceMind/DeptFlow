import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createPublicKey, randomBytes } from "node:crypto";
import { appendFile, chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dockerHost } from "./ops-worker.mjs";
import { hash, operationsFiles, readJson, saveJson } from "./ops-state.mjs";

async function verifyIndependentMaintenance(checkout, saved, readAccounts) {
  const dir = join(checkout, ".local", "ops");
  const stateFile = join(checkout, ".local", "server", "deploy.env");
  const originalState = await readFile(stateFile);
  const originalAccounts = readAccounts();
  await mkdir(join(dir, "public", "jobs"), { recursive: true });
  for (const path of ["policy", "public", "public/jobs", "progress", "app-inbox"]) {
    const directory = join(dir, path);
    execFileSync("sudo", ["chgrp", "1000", directory], { stdio: "pipe" });
    execFileSync("sudo", ["chmod", path === "app-inbox" ? "2770" : "2750", directory], { stdio: "pipe" });
  }
  const groups = [...new Set([...process.getgroups(), 1000])].join(",");
  const worker = () => execFileSync("sudo", ["setpriv", "--reuid", String(process.getuid()),
    "--regid", String(process.getgid()), "--groups", groups, process.execPath, "scripts/ops-worker.mjs"],
    { cwd: checkout, stdio: "pipe", timeout: 160_000 });
  const key = (...args) => execFileSync("bash", ["scripts/maintenance-key.sh", ...args], { cwd: checkout, encoding: "utf8", stdio: "pipe" }).trim();
  const socket = createServer().listen(0, "127.0.0.1");
  await new Promise((accept, reject) => { socket.once("listening", accept); socket.once("error", reject); });
  const { port } = socket.address();
  await new Promise((accept, reject) => socket.close((error) => error ? reject(error) : accept()));
  const hostname = "maintenance-ci.example.test";
  const maintenanceProject = `deptflow-maintenance-ci-${saved.DEPLOY_CHECKOUT_ID.slice(0, 12)}`;
  const composeEnv = { ...process.env, APP_ORIGIN: `https://${hostname}`, MAINTENANCE_PORT: String(port),
    DEPLOY_OPS_DIR: dir, DEPLOY_MAINTENANCE_PROJECT: maintenanceProject, DEPTFLOW_OPS_INSTANCE_ID: saved.DEPLOY_CHECKOUT_ID,
    DEPLOY_MAINTENANCE_IMAGE: saved.DEPLOY_RELEASE_IMAGE || saved.DEPLOY_IMAGE };
  const compose = (...args) => execFileSync("docker", ["compose", "-f", "deploy/maintenance.compose.yaml", ...args],
    { cwd: checkout, env: composeEnv, encoding: "utf8", timeout: 45_000, stdio: "pipe" }).trim();
  const request = (path, token, action, extra = {}, backupId) =>
    new Promise((resolve, reject) => {
      const headers = { Host: hostname, "X-Forwarded-Proto": "https", "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(action ? { "Idempotency-Key": action + "-isolated-test" } : {}), ...extra };
      const req = httpRequest({ host: "127.0.0.1", port, path: "/api/maintenance" + path, method: action ? "POST" : "GET",
        headers, signal: AbortSignal.timeout(5000) }, (reply) => {
        let text = "";
        reply.setEncoding("utf8");
        reply.on("data", (part) => { text += part; });
        reply.on("error", reject);
        reply.on("end", () => resolve({ status: reply.statusCode, body: JSON.parse(text) }));
      });
      req.on("error", reject);
      req.end(action ? JSON.stringify({ action, backupId }) : undefined);
    });
  let backup;
  try {
    compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "25");
    const listener = compose("ps", "-q", "maintenance");
    assert.match(listener, /^[a-f0-9]{64}$/);
    const network = execFileSync("docker", ["inspect", "--format", "{{.HostConfig.NetworkMode}}", listener], { encoding: "utf8" }).trim();
    assert.equal(network, "host");
    assert.equal((await request("/status")).status, 404);
    const deployment = key("generate");
    const diagnostics = key("generate", "diagnostics");
    await worker();
    assert.equal((await request("/status")).status, 401);
    assert.equal((await request("/status", diagnostics, undefined, { "X-Forwarded-Proto": "http" })).status, 403);
    assert.equal((await request("/status", diagnostics, undefined, { "X-Forwarded-Host": "other.example.test" })).status, 403);
    assert.equal((await request("/jobs", diagnostics, "stop")).status, 403);
    const ready = await request("/status", diagnostics);
    assert.equal(ready.status, 200, ready.body.code ?? "独立容器无法读取宿主状态");
    assert.equal(ready.body.operationsReady, true);
    const perform = async (action, { backupId, headers, failure } = {}) => {
      const accepted = await request("/jobs", deployment, action, headers, backupId);
      assert.equal(accepted.status, 202, accepted.body.code);
      await worker();
      const outcome = await request(`/jobs/${accepted.body.jobId}`, diagnostics);
      assert.equal(outcome.status, 200);
      assert.equal(outcome.body.state, failure ? "failed" : "succeeded", outcome.body.error?.code);
      if (failure) assert.equal(outcome.body.error?.code, failure);
      const replay = await request("/jobs", deployment, action, headers, backupId);
      assert.equal(replay.status, 200);
      assert.equal(replay.body.jobId, accepted.body.jobId);
      return outcome.body.jobId;
    };
    await perform("stop");
    assert.deepEqual((await request("/status", diagnostics)).body.health, { app: "stopped", database: "stopped" });
    await assert.rejects(fetch(saved.APP_ORIGIN, { signal: AbortSignal.timeout(5000) }));
    await perform("start");
    assert.deepEqual((await request("/status", diagnostics)).body.health, { app: "healthy", database: "healthy" });
    await perform("restart");
    const backupId = await perform("backup");
    backup = join(dir, "backups", backupId);
    execFileSync("sha256sum", ["--status", "-c", "SHA256SUMS"], { cwd: backup, stdio: "pipe" });
    assert.deepEqual(await readFile(join(backup, "deploy.env")), originalState);
    const backups = await request("/backups", diagnostics);
    assert.equal(backups.status, 200);
    assert.deepEqual(backups.body.items, [{ backupId }]);
    assert.equal((await request("/jobs", diagnostics, "rehearse-restore", {}, backupId)).status, 403);
    assert.equal((await request("/jobs", deployment, "rehearse-restore")).status, 400);
    const files = operationsFiles(dir);
    await saveJson(files.recovery, { jobId: backupId, time: new Date().toISOString() });
    try {
      await worker();
      await perform("verify-backup", { backupId });
      const job = await perform("rehearse-restore", { backupId });
      assert.equal((await request(`/jobs/${job}`, deployment)).body.backupId, backupId);
      assert.equal((await request("/jobs", deployment, "rehearse-restore", {}, "1".repeat(64))).status, 409);
      assert.ok(await readJson(files.recovery), "预演不得清除生产恢复标记");
    } finally {
      await rm(files.recovery, { force: true });
    }
    const interrupted = await request("/jobs", deployment, "rehearse-restore", { "Idempotency-Key": "interrupted-rehearsal-ci" }, backupId);
    assert.equal(interrupted.status, 202);
    const { jobId: id, action, updatedAt: queuedAt } = interrupted.body;
    const publicKey = createPublicKey(await readFile(files.maintenanceKey));
    const actor = `key-${hash(publicKey.export({ type: "spki", format: "der" })).slice(0, 32)}`;
    const rehearsalName = `deptflow-rehearsal-${saved.DEPLOY_CHECKOUT_ID.slice(0, 12)}-${id}`;
    const db = execFileSync("docker", ["ps", "-q", "--filter", "label=com.docker.compose.service=db",
      "--filter", `label=com.docker.compose.project=${saved.DEPLOY_PROJECT}`], { encoding: "utf8" }).trim();
    const dbImage = execFileSync("docker", ["inspect", "--format", "{{.Image}}", db], { encoding: "utf8" }).trim();
    const leftover = execFileSync("docker", ["run", "--detach", "--rm", "--pull=never", "--network", "none", "--name", rehearsalName,
      "--label", `io.deptflow.checkout=${saved.DEPLOY_CHECKOUT_ID}`, "--label", `io.deptflow.rehearsal=${id}`,
      "--entrypoint", "sleep", dbImage, "160"], { encoding: "utf8" }).trim();
    try {
      await saveJson(files.running, { source: "app", job: { id, actor, action, queuedAt, backupId } });
      await worker();
      const cancelled = await request(`/jobs/${id}`, diagnostics);
      assert.equal(cancelled.body.error?.code, "INTERRUPTED");
      assert.equal(execFileSync("docker", ["ps", "-aq", "--filter", `id=${leftover}`], { encoding: "utf8" }).trim(), "");
    } finally {
      if (execFileSync("docker", ["ps", "-aq", "--filter", `id=${leftover}`], { encoding: "utf8" }).trim())
        execFileSync("docker", ["rm", "-f", leftover], { stdio: "pipe" });
    }
    const checksums = () => execFileSync("sha256sum", ["database.dump", "deploy.env", "source.sha"], { cwd: backup });
    await writeFile(join(backup, "deploy.env"), originalState.toString().replace(
      `DEPLOY_CHECKOUT_ID=${saved.DEPLOY_CHECKOUT_ID}`, `DEPLOY_CHECKOUT_ID=${"0".repeat(64)}`,
    ));
    await writeFile(join(backup, "SHA256SUMS"), checksums());
    await perform("verify-backup", { backupId, headers: { "Idempotency-Key": "foreign-backup-ci" }, failure: "BACKUP_INVALID" });
    await writeFile(join(backup, "deploy.env"), originalState);
    await writeFile(join(backup, "SHA256SUMS"), checksums());
    await appendFile(join(backup, "database.dump"), "corrupted backup fixture");
    await perform("rehearse-restore", { backupId, headers: { "Idempotency-Key": "corrupt-backup-ci" }, failure: "BACKUP_INVALID" });
    assert.equal(execFileSync("docker", ["ps", "-aq", "--filter", `label=io.deptflow.checkout=${saved.DEPLOY_CHECKOUT_ID}`,
      "--filter", "label=io.deptflow.rehearsal"], { encoding: "utf8" }).trim(), "");
    assert.deepEqual(await readFile(stateFile), originalState);
    assert.equal(readAccounts(), originalAccounts);
    const upstream = await fetch(saved.APP_ORIGIN, { signal: AbortSignal.timeout(5000) });
    assert.equal(upstream.status, 200);
    console.log("PASS 独立回环入口在停机时可用，启动恢复、重启、备份校验及隔离恢复预演通过");
  } finally {
    compose("down", "--timeout", "5");
    key("revoke", "diagnostics");
    key("revoke");
    if (backup) await rm(backup, { recursive: true, force: true });
  }
}

// Use only the disposable Actions Compose database already started by the smoke check.
export async function verifyOpsHost(saved) {
  const checkout = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
  const observed = await dockerHost(checkout).inspect([]);
  assert.deepEqual(observed.health, { app: "healthy", database: "healthy" });
  const id = randomBytes(32).toString("hex");
  const backupDir = join(checkout, ".local", "ops", "backups");
  const backup = join(backupDir, id);
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  await chmod(backupDir, 0o700);
  const state = join(checkout, ".local", "server", "deploy.env");
  const container = execFileSync("docker", ["ps", "-q", "--no-trunc", "--filter", `label=com.docker.compose.project=${saved.DEPLOY_PROJECT}`, "--filter", "label=com.docker.compose.service=db"], { encoding: "utf8" }).trim();
  assert.match(container, /^[a-f0-9]{64}$/);
  const restored = `deptflow_recovery_${id.slice(0, 12)}`;
  const docker = (args, options) => execFileSync("docker", ["exec", ...args], { encoding: "utf8", ...options });
  let created = false;
  try {
    execFileSync("bash", ["-c", "set -euo pipefail; umask 077; project=$1; env_file=$2; source scripts/deploy-ops.sh; ops_save_recovery_point", "verify-ops-backup", saved.DEPLOY_PROJECT, state], {
      cwd: checkout, env: { ...process.env, DEPTFLOW_OPS_JOB_ID: id, DEPTFLOW_OPS_EXPECTED_SHA: "1".repeat(40) }, stdio: "pipe",
    });
    assert.deepEqual(await readFile(join(backup, "deploy.env")), await readFile(state));
    execFileSync("sha256sum", ["--status", "-c", "SHA256SUMS"], { cwd: backup, stdio: "pipe" });
    docker([container, "createdb", "-U", "deptflow_admin", restored]);
    created = true;
    docker(["-i", container, "pg_restore", "-U", "deptflow_admin", "-d", restored], { input: await readFile(join(backup, "database.dump")) });
    const sql = ["psql", "-XAt", "-U", "deptflow_admin", "-d"];
    const accounts = ["-c", "SELECT id FROM app_users ORDER BY id"];
    assert.equal(docker([container, ...sql, restored, ...accounts]), docker([container, ...sql, "deptflow", ...accounts]));
    console.log("PASS 远程维护读取实栈健康并将恢复点还原到独立 PostgreSQL 数据库");
  } finally {
    if (created) docker([container, "dropdb", "-U", "deptflow_admin", restored]);
    await rm(backup, { recursive: true, force: true });
  }
  await verifyIndependentMaintenance(checkout, saved, () => docker([container, "psql", "-XAt", "-U", "deptflow_admin", "-d", "deptflow", "-c", "SELECT id,email FROM app_users ORDER BY id"]));
}
