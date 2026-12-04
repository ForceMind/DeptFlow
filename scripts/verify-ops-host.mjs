import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dockerHost } from "./ops-worker.mjs";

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
  const request = (path, token, action, extra = {}) =>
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
      req.end(action ? JSON.stringify({ action }) : undefined);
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
    const perform = async (action) => {
      const accepted = await request("/jobs", deployment, action);
      assert.equal(accepted.status, 202, accepted.body.code);
      await worker();
      const outcome = await request(`/jobs/${accepted.body.jobId}`, diagnostics);
      assert.equal(outcome.status, 200);
      assert.equal(outcome.body.state, "succeeded", outcome.body.error?.code);
      const replay = await request("/jobs", deployment, action);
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
    backup = join(dir, "backups", await perform("backup"));
    execFileSync("sha256sum", ["--status", "-c", "SHA256SUMS"], { cwd: backup, stdio: "pipe" });
    assert.deepEqual(await readFile(join(backup, "deploy.env")), originalState);
    assert.deepEqual(await readFile(stateFile), originalState);
    assert.equal(readAccounts(), originalAccounts);
    const upstream = await fetch(saved.APP_ORIGIN, { signal: AbortSignal.timeout(5000) });
    assert.equal(upstream.status, 200);
    console.log("PASS 独立回环维护入口在应用和数据库停机时仍可鉴权、读状态、启动恢复、重启及创建备份");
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
