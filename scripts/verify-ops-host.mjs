import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dockerHost } from "./ops-worker.mjs";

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
}
