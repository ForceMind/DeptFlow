import { createPrivateKey, createPublicKey, sign, timingSafeEqual, verify } from "node:crypto";
import { hash, OpsError, readBounded } from "./ops-state.mjs";

export const maintenanceActorPattern = /^key-[a-f0-9]{32}$/;

export async function maintenancePublicKey(files) {
  try {
    const key = createPublicKey(await readBounded(files.maintenanceKey, 1024));
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Invalid maintenance verification key");
    return key;
  } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

const keyBytes = (key) => key.export({ type: "spki", format: "der" });
const actorFor = (key) => `key-${hash(keyBytes(key)).slice(0, 32)}`;
const proofBytes = (job) => Buffer.from(JSON.stringify([
  "DeptFlow maintenance upgrade v1", job.instance, job.id, job.actor, job.releaseId, job.expectedCurrentReleaseId, job.queuedAt,
]));

export async function authorizeMaintenance(files, authorization) {
  const publicKey = await maintenancePublicKey(files);
  if (!publicKey) throw new OpsError(404, "NOT_FOUND");
  const encoded = /^Bearer dfm_([A-Za-z0-9_-]{64})$/i.exec(authorization ?? "")?.[1];
  const denied = () => new OpsError(401, "MAINTENANCE_KEY_REQUIRED", "需要有效的维护密钥。");
  if (!encoded) throw denied();
  let privateKey;
  try {
    privateKey = createPrivateKey({ key: Buffer.from(encoded, "base64url"), type: "pkcs8", format: "der" });
    if (privateKey.asymmetricKeyType !== "ed25519") throw denied();
    const supplied = keyBytes(createPublicKey(privateKey));
    const expected = keyBytes(publicKey);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw denied();
  } catch { throw denied(); }
  return { actor: actorFor(publicKey), signJob: (job) => sign(null, proofBytes(job), privateKey).toString("base64url") };
}

export async function verifyMaintenanceJob(files, job) {
  if (typeof job.proof !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(job.proof)) return false;
  const key = await maintenancePublicKey(files);
  return Boolean(key && job.actor === actorFor(key) && verify(null, proofBytes(job), key, Buffer.from(job.proof, "base64url")));
}
