import { createPrivateKey, createPublicKey, sign, timingSafeEqual, verify } from "node:crypto";
import { lstat } from "node:fs/promises";
import { hash, OpsError, readBounded } from "./ops-state.mjs";

export const maintenanceActorPattern = /^key-[a-f0-9]{32}$/;

async function publicKeyAt(path) {
  try {
    const key = createPublicKey(await readBounded(path, 1024));
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Invalid maintenance verification key");
    return key;
  } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function keyExists(path) {
  try { await lstat(path); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

const keyBytes = (key) => key.export({ type: "spki", format: "der" });
const actorFor = (key) => `key-${hash(keyBytes(key)).slice(0, 32)}`;
const proofBytes = (job) => Buffer.from(JSON.stringify(job.backupId ? [
  "DeptFlow maintenance backup action v1", job.instance, job.id, job.actor, job.action, job.backupId, job.queuedAt,
] : job.action ? [
  "DeptFlow maintenance action v1", job.instance, job.id, job.actor, job.action, job.queuedAt,
] : [
  "DeptFlow maintenance upgrade v1", job.instance, job.id, job.actor, job.releaseId, job.expectedCurrentReleaseId, job.queuedAt,
]));

export async function authorizeMaintenance(files, authorization) {
  const credential = /^Bearer (dfm|dfd)_([A-Za-z0-9_-]{64})$/i.exec(authorization ?? "");
  const denied = () => new OpsError(401, "MAINTENANCE_KEY_REQUIRED", "需要有效的维护密钥。");
  if (!credential) {
    if (await keyExists(files.maintenanceKey) || await keyExists(files.diagnosticsKey)) throw denied();
    throw new OpsError(404, "NOT_FOUND");
  }
  const deploy = credential[1].toLowerCase() === "dfm";
  const publicKey = await publicKeyAt(deploy ? files.maintenanceKey : files.diagnosticsKey);
  if (!publicKey) {
    if (await keyExists(deploy ? files.diagnosticsKey : files.maintenanceKey)) throw denied();
    throw new OpsError(404, "NOT_FOUND");
  }
  let privateKey;
  try {
    privateKey = createPrivateKey({ key: Buffer.from(credential[2], "base64url"), type: "pkcs8", format: "der" });
    if (privateKey.asymmetricKeyType !== "ed25519") throw denied();
    const supplied = keyBytes(createPublicKey(privateKey));
    const expected = keyBytes(publicKey);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw denied();
  } catch { throw denied(); }
  const actor = actorFor(publicKey);
  if (!deploy) return { actor };
  return { actor, signJob: (job) => sign(null, proofBytes(job), privateKey).toString("base64url") };
}

export async function verifyMaintenanceJob(files, job) {
  if (typeof job.proof !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(job.proof)) return false;
  const key = await publicKeyAt(files.maintenanceKey);
  return Boolean(key && job.actor === actorFor(key) && verify(null, proofBytes(job), key, Buffer.from(job.proof, "base64url")));
}
