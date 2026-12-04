import { execFile, spawn } from "node:child_process";
import { readFile, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { parseState } from "./deploy-state.mjs";
import { backupChecks, backupIds, catalog, config, digestPattern, finalStates, hash, imagePrefix, operationsFiles, queued, readJson, readPhase, saveJson, shaPattern, stages, targetImage, versionPattern } from "./ops-state.mjs";
import { maintenanceActorPattern, verifyMaintenanceJob } from "./maintenance-auth.mjs";

const exec = promisify(execFile);
const defaultCheckout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const unhealthy = { app: "unknown", database: "unknown" };
const stamp = () => new Date().toISOString();

function deploymentEnvironment() {
  const { PATH, HOME, LANG, LC_ALL } = process.env;
  return { PATH, HOME, LANG, LC_ALL, GIT_TERMINAL_PROMPT: "0" };
}

export function dockerHost(checkout) {
  const envFile = join(checkout, ".local", "server", "deploy.env");
  async function docker(args) {
    return (await exec("docker", args, { cwd: checkout, env: deploymentEnvironment(), timeout: 8000, maxBuffer: 32 * 1024 })).stdout.trim();
  }

  async function inspect(releases) {
    const state = parseState(await readFile(envFile, "utf8"));
    const checkoutId = hash(checkout);
    if (state.DEPLOY_CHECKOUT_ID !== checkoutId || !/^[a-z0-9][a-z0-9_-]*$/.test(state.DEPLOY_PROJECT))
      throw new Error("Checkout identity differs from DeptFlow deployment");

    async function inspectService(service) {
      const container = await docker(["ps", "-aq", "--no-trunc", "--filter", `label=com.docker.compose.project=${state.DEPLOY_PROJECT}`, "--filter", `label=com.docker.compose.service=${service}`]);
      if (!container) return null;
      if (!/^[a-f0-9]{64}$/.test(container)) throw new Error("Unexpected container count");
      const template = `{{json (index .Config.Labels "io.deptflow.checkout")}}\n{{json (index .Config.Labels "com.docker.compose.project.working_dir")}}\n{{json .State.Running}}\n{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}\n{{json .Config.Image}}\n{{json .Image}}\n{{json (index .NetworkSettings.Ports "3000/tcp")}}`;
      const [owner, working, running, health, reference, image, ports] = (await docker(["inspect", "--format", template, container])).split("\n").map((line) => JSON.parse(line));
      if (working !== checkout || owner !== checkoutId) throw new Error("Deployment container outside expected checkout");
      const status = running ? (["healthy", "unhealthy", "starting"].includes(health) ? health : "unknown") : "stopped";
      return { container, running, status, reference, image, ports };
    }
    const [app, db] = await Promise.all([inspectService("app"), inspectService("db")]);
    const health = { app: app?.status ?? "stopped", database: db?.status ?? "stopped" };
    const operationsSupported = Boolean(app && db);
    const imageDigest = app?.reference?.startsWith(imagePrefix) ? app.reference.slice(imagePrefix.length) : "";
    if (!app?.running || !digestPattern.test(imageDigest) || !/^sha256:[a-f0-9]{64}$/.test(app.image))
      return { health, activeRelease: null, operationsSupported };
    if (app.ports?.length !== 1 || app.ports[0].HostIp !== "127.0.0.1" || app.ports[0].HostPort !== state.APP_PORT)
      throw new Error("App port not bound to the expected loopback address");
    const [sourceSha, digests] = (await docker(["image", "inspect", "--format", '{{json (index .Config.Labels "org.opencontainers.image.revision")}}\n{{json .RepoDigests}}', app.image])).split("\n").map((line) => JSON.parse(line));
    if (!shaPattern.test(sourceSha) || !digests?.includes(app.reference)) return { health, activeRelease: null, operationsSupported };
    const known = releases.find((entry) => entry.sourceSha === sourceSha && entry.imageDigest === imageDigest);
    const version = await docker(["exec", app.container, "node", "-p", "require('./package.json').version"]).catch(() => "");
    return { health, operationsSupported, activeRelease: { id: known?.id ?? sourceSha, version: versionPattern.test(version) ? version : null, sourceSha, imageDigest } };
  }

  async function deploy(release, baseline, item) {
    const env = { ...deploymentEnvironment(), DEPTFLOW_OPS_JOB_ID: item.id,
      DEPTFLOW_OPS_EXPECTED_IMAGE: targetImage(baseline), DEPTFLOW_OPS_EXPECTED_SHA: baseline.sourceSha };
    const process = spawn("bash", [join(checkout, "install-online.sh"), "--directory", checkout,
      "--revision", release.sourceSha, "--image", targetImage(release)], { cwd: checkout, env, detached: true, stdio: "ignore" });
    return new Promise((accept, reject) => {
      function terminate() {
        try { globalThis.process.kill(-process.pid, "SIGKILL"); } catch { /* already ended */ }
      }
      const timer = setTimeout(terminate, 15 * 60_000);
      process.once("error", (error) => { clearTimeout(timer); reject(error); });
      process.once("close", (code) => {
        clearTimeout(timer);
        if (code === 0) accept();
        else reject(new Error("Upgrade installer exited without health confirmation"));
      });
    });
  }
  async function perform(action, id, backupId) {
    const args = [join(checkout, "scripts", "ops-lifecycle.sh"), action, id];
    if (backupId) args.push(backupId);
    await exec("bash", args,
      { cwd: checkout, env: deploymentEnvironment(), timeout: 15 * 60_000, maxBuffer: 32 * 1024 });
  }
  return { inspect, deploy, perform };
}

export async function runWorker(directory, host, instance = hash(resolve(directory, "..", ".."))) {
  const files = operationsFiles(directory);
  const app = { ...files, request: files.appRequest };
  const releases = await catalog(files).catch(() => []);
  async function observe() {
    const data = await host.inspect(releases).catch(() => ({ health: unhealthy, activeRelease: null }));
    const status = { ...data, operationsSupported: typeof host.perform === "function" && Boolean(data.operationsSupported),
      backups: await backupIds(files),
      observedAt: stamp(), recoveryRequired: Boolean(await readJson(files.recovery)) };
    await saveJson(files.status, status);
    return status;
  }

  async function removeRequest(source) {
    await unlink(source.request).catch((error) => { if (error.code !== "ENOENT") throw error; });
  }

  async function clearRequest(source, item) {
    const pending = await queued(source, source === app ? maintenanceActorPattern : undefined).catch(() => null);
    if (pending?.id === item.id && pending.actor === item.actor) await removeRequest(source);
  }

  async function finish(source, item, state, phase, error) {
    if (state === "needs_recovery") await saveJson(files.recovery, { jobId: item.id, time: stamp() });
    await saveJson(files.job(item.id), { ...item, state, phase, updatedAt: stamp(), ...(error ? { error } : {}) });
    await clearRequest(source, item);
    await unlink(files.running).catch((failure) => { if (failure.code !== "ENOENT") throw failure; });
    await observe();
  }

  async function failed(source, item, code) {
    const phase = (await readPhase(files, item.id)) ?? "preflight";
    const unsafe = stages.indexOf(phase) >= stages.indexOf("migrate");
    await finish(source, item, unsafe ? "needs_recovery" : "failed", phase, unsafe ? "RECOVERY_REQUIRED" : code);
  }

  const baseline = await observe();
  const savedRun = await readJson(files.running);
  if (savedRun) {
    const source = savedRun.source === "app" ? app : files;
    if (backupChecks.includes(savedRun.job.action)) await host.perform("cleanup-rehearsal", savedRun.job.id);
    const previous = await readJson(files.job(savedRun.job.id));
    if (!previous || !finalStates.includes(previous.state)) {
      if (savedRun.job.action) return finish(source, savedRun.job, "failed", "preflight", "INTERRUPTED");
      return failed(source, savedRun.job, "INTERRUPTED");
    }
    await clearRequest(source, savedRun.job);
    await unlink(files.running);
    return;
  }

  const access = await queued(files);
  const source = access ? files : app;
  let pending = access;
  if (!pending) {
    try { pending = await queued(app, maintenanceActorPattern); }
    catch { await removeRequest(app); return; }
  }
  if (!pending) return;
  const age = Date.now() - Date.parse(pending.queuedAt);
  if (source === app && (pending.instance !== instance || age < 0 ||
      !(await verifyMaintenanceJob(files, pending).catch(() => false)))) {
    await removeRequest(app);
    return;
  }
  const { id, releaseId, expectedCurrentReleaseId, actor, queuedAt, action, backupId } = pending;
  if (action && source !== app) { await removeRequest(source); return; }
  const item = { id, actor, queuedAt, ...(action ? { action } : { releaseId, expectedCurrentReleaseId }),
    ...(backupId ? { backupId } : {}) };
  const previous = await readJson(files.job(item.id));
  if (previous && (previous.actor !== item.actor || finalStates.includes(previous.state))) { await clearRequest(source, item); return; }
  if (previous?.state === "running") return failed(source, item, "INTERRUPTED");
  if (source === app && age > 10 * 60_000)
    return finish(source, item, "failed", "preflight", "REQUEST_UNAVAILABLE");
  if (baseline.recoveryRequired && !backupChecks.includes(action))
    return finish(source, item, "failed", "preflight", "RECOVERY_REQUIRED");
  if (action) {
    await saveJson(files.running, { source: "app", job: item });
    await saveJson(files.job(id), { ...item, state: "running", phase: "preflight", updatedAt: stamp() });
    let failure;
    try { await host.perform(action, id, backupId); }
    catch (error) {
      failure = backupChecks.includes(action) && error.code === 3 ? "BACKUP_INVALID" :
        action === "rehearse-restore" ? "RESTORE_REHEARSAL_FAILED" : "OPERATION_FAILED";
    }
    // If cleanup fails, keep the running record so the next worker run retries it.
    if (backupChecks.includes(action)) await host.perform("cleanup-rehearsal", id);
    if (failure) return finish(source, item, "failed", "preflight", failure);
    return finish(source, item, "succeeded", "health_check");
  }
  if (source === files) {
    const settings = await config(files).catch(() => null);
    if (!settings?.services[item.actor]?.includes("deploy:write") || age < 0 || age > 10 * 60_000)
      return finish(source, item, "failed", "preflight", "REQUEST_UNAVAILABLE");
  }
  const release = releases.find((entry) => entry.id === item.releaseId);
  if (!release) return finish(source, item, "failed", "preflight", "RELEASE_UNAVAILABLE");
  if (baseline.activeRelease?.id !== item.expectedCurrentReleaseId)
    return finish(source, item, "failed", "preflight", "BASELINE_CHANGED");
  if (baseline.activeRelease.imageDigest === release.imageDigest || baseline.health.database !== "healthy")
    return finish(source, item, "failed", "preflight", "DEPLOYMENT_FAILED");

  await saveJson(files.running, { source: source === app ? "app" : "access", job: item });
  await saveJson(files.job(item.id), { ...item, state: "running", phase: "preflight", updatedAt: stamp() });
  try {
    await host.deploy(release, baseline.activeRelease, item);
    const after = await observe();
    if (after.activeRelease?.imageDigest !== release.imageDigest || after.activeRelease?.sourceSha !== release.sourceSha ||
        after.health.app !== "healthy" || after.health.database !== "healthy" || await readPhase(files, item.id) !== "health_check")
      throw new Error("Upgrade health or deployment phase was not confirmed");
  } catch { return failed(source, item, "DEPLOYMENT_FAILED"); }
  await finish(source, item, "succeeded", "health_check");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await runWorker(join(defaultCheckout, ".local", "ops"), dockerHost(defaultCheckout)); }
  catch { console.error("DeptFlow 执行器无法读取状态或完成请求。"); process.exitCode = 1; }
}
