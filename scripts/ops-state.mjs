import { constants } from "node:fs";
import { link, open, readdir, readFile, rename, stat, unlink } from "node:fs/promises";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { dirname, join } from "node:path";

export const sourceRepo = "https://github.com/ForceMind/DeptFlow.git";
export const imagePrefix = "ghcr.io/forcemind/deptflow@";
export const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
export const hashPattern = /^[a-f0-9]{64}$/;
export const shaPattern = /^[a-f0-9]{40}$/;
export const digestPattern = /^sha256:[a-f0-9]{64}$/;
export const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9a-zA-Z.-]+)?$/;
export const clientPattern = /^[a-f0-9]{32}\.access$/;
export const permissionNames = ["diagnostics:read", "deploy:write"];
export const stages = ["preflight", "pull", "migrate", "start", "health_check"];
export const finalStates = ["succeeded", "failed", "needs_recovery"];
export const backupChecks = ["verify-backup", "rehearse-restore"];
const maintenanceActions = ["start", "stop", "restart", "backup", ...backupChecks];

export function validMaintenanceAction({ action, backupId }) {
  return maintenanceActions.includes(action) && (backupChecks.includes(action)
    ? typeof backupId === "string" && hashPattern.test(backupId)
    : backupId === undefined);
}
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const targetImage = ({ imageDigest }) => imagePrefix + imageDigest;

export class OpsError extends Error {
  constructor(status, code, message = code) { super(message); this.status = status; this.code = code; }
}

export async function readBounded(path, limit) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error("Invalid operations file");
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > limit) throw new Error("Invalid operations file");
    return buffer.subarray(0, bytesRead);
  } finally { await file.close(); }
}

export async function readJson(path, limit = 64 * 1024) {
  try { return JSON.parse((await readBounded(path, limit)).toString("utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; return null; }
}

export async function saveJson(path, value, { exclusive = false, mode = 0o640 } = {}) {
  const temporary = `${path}.${randomBytes(12).toString("hex")}.tmp`;
  const file = await open(temporary, "wx", mode);
  try {
    try { await file.writeFile(JSON.stringify(value) + "\n"); await file.sync(); }
    finally { await file.close(); }
    if (exclusive) await link(temporary, path);
    else await rename(temporary, path);
    const directory = await open(dirname(path), "r");
    try { await directory.sync(); }
    finally { await directory.close(); }
  } finally { await unlink(temporary).catch((error) => { if (error.code !== "ENOENT") throw error; }); }
}

export function operationsFiles(directory) {
  const publicDirectory = join(directory, "public");
  const policy = join(directory, "policy");
  const jobs = join(publicDirectory, "jobs");
  const backups = join(directory, "backups");
  return {
    directory, config: join(policy, "config.json"), catalog: join(policy, "releases.json"),
    signature: join(policy, "releases.sig"), key: join(policy, "release-key.pem"),
    maintenanceKey: join(policy, "maintenance-key.pem"), diagnosticsKey: join(policy, "diagnostics-key.pem"),
    request: join(directory, "inbox", "request.json"), appRequest: join(directory, "app-inbox", "request.json"),
    status: join(publicDirectory, "status.json"), recovery: join(publicDirectory, "recovery.json"), running: join(publicDirectory, "running.json"),
    jobs, job: (id) => join(jobs, `${id}.json`), phase: (id) => join(directory, "progress", `${id}.phase`),
    backups, backup: (id) => join(backups, id),
  };
}

export async function config(files) {
  const data = await readJson(files.config, 16 * 1024);
  if (!data || typeof data.instanceId !== "string" || !idPattern.test(data.instanceId) ||
      !Number.isInteger(data.port) || data.port < 1024 || data.port > 65535 ||
      typeof data.teamDomain !== "string" || typeof data.audience !== "string" ||
      !data.services || typeof data.services !== "object" || Array.isArray(data.services) ||
      !Object.entries(data.services).every(([id, scopes]) => clientPattern.test(id) && Array.isArray(scopes) && scopes.every((scope) => permissionNames.includes(scope))))
    throw new Error("Invalid operations config");
  return data;
}

export async function catalog(files, platform = `linux/${process.arch === "x64" ? "amd64" : process.arch}`) {
  const [bytes, sig, encodedKey] = await Promise.all([
    readBounded(files.catalog, 128 * 1024), readBounded(files.signature, 1024), readBounded(files.key, 4096),
  ]);
  const key = createPublicKey(encodedKey);
  if (key.asymmetricKeyType !== "ed25519" || !verify(null, bytes, key, Buffer.from(sig.toString().trim(), "base64")))
    throw new OpsError(503, "RELEASE_CATALOG_UNAVAILABLE");
  const data = JSON.parse(bytes.toString("utf8"));
  if (data.schema !== 1 || data.repository !== sourceRepo || !Array.isArray(data.releases) || data.releases.length > 200)
    throw new OpsError(503, "RELEASE_CATALOG_UNAVAILABLE");
  const ids = new Set();
  const artifacts = new Set();
  return data.releases.map((release) => {
    const { id, version, sourceSha, imageDigest, platform: targetPlatform, deployProtocol } = release;
    const artifact = `${targetPlatform}:${imageDigest}`;
    if (![id, version, sourceSha, imageDigest, targetPlatform].every((value) => typeof value === "string") ||
        !idPattern.test(id) || ids.has(id) || artifacts.has(artifact) || !versionPattern.test(version) ||
        !shaPattern.test(sourceSha) || !digestPattern.test(imageDigest) || !/^linux\/(amd64|arm64)$/.test(targetPlatform) || deployProtocol !== 1)
      throw new OpsError(503, "RELEASE_CATALOG_UNAVAILABLE");
    ids.add(id);
    artifacts.add(artifact);
    return { id, version, sourceSha, imageDigest, platform: targetPlatform, deployProtocol };
  }).filter((release) => release.platform === platform);
}

export async function queued(files, actorPattern = clientPattern) {
  const item = await readJson(files.request, 4096);
  if (item && (typeof item !== "object" || ![item.id, item.actor, item.queuedAt].every((value) => typeof value === "string") ||
    !hashPattern.test(item.id) || !actorPattern.test(item.actor) ||
    (Object.hasOwn(item, "action") ? !validMaintenanceAction(item) :
      ![item.releaseId, item.expectedCurrentReleaseId].every((value) => typeof value === "string" && idPattern.test(value))) ||
    !Number.isFinite(Date.parse(item.queuedAt)))) throw new Error("Invalid upgrade request");
  return item;
}

// The host publishes identifiers only. The ingress container cannot read backup files.
export async function backupIds(files) {
  const entries = await readdir(files.backups, { withFileTypes: true })
    .catch((error) => { if (error.code === "ENOENT") return []; throw error; });
  const ids = entries.filter((entry) => entry.isDirectory() && hashPattern.test(entry.name)).map((entry) => entry.name);
  if (ids.length <= 512) return ids.sort();
  const dated = [];
  for (const id of ids) {
    const metadata = await stat(files.backup(id)).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
    if (metadata?.isDirectory()) dated.push({ id, time: metadata.mtimeMs });
  }
  return dated.sort((first, second) => second.time - first.time || first.id.localeCompare(second.id))
    .slice(0, 512).map(({ id }) => id).sort();
}

export function recentStatus(value, now = Date.now()) {
  const observed = Date.parse(value?.observedAt);
  return observed <= now && now - observed < 45_000;
}

export async function readPhase(files, id) {
  const phase = await readFile(files.phase(id), "utf8").catch((error) => { if (error.code === "ENOENT") return ""; throw error; });
  return stages.includes(phase.trim()) ? phase.trim() : null;
}

export async function savedJobs(files) {
  const entries = await readdir(files.jobs).catch((error) => { if (error.code === "ENOENT") return []; throw error; });
  const names = entries.filter((name) => /^[a-f0-9]{64}\.json$/.test(name));
  return (await Promise.all(names.map((name) => readJson(join(files.jobs, name), 8192)))).filter(Boolean);
}
