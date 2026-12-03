import { constants, createPublicKey, verify, type KeyObject } from "node:crypto";
import { z } from "zod";

export type OpsPermission = "diagnostics:read" | "deploy:write";
type AccessConfig = {
  teamDomain: string;
  audience: string;
  permissionsFor: (clientId: string) => ReadonlySet<OpsPermission> | undefined;
};
type AccessDependencies = { fetch: typeof fetch; now: () => number };

const tokenPart = /^[A-Za-z0-9_-]+$/;
const keyId = z.string().min(1).max(128).regex(tokenPart);
const clientId = z.string().regex(/^[a-f0-9]{32}\.access$/);
const seconds = z.number().int().positive();
const tokenHeader = z.object({ alg: z.literal("RS256"), kid: keyId, typ: z.literal("JWT").optional() }).strict();
const claimsSchema = z.object({
  type: z.literal("app"),
  sub: z.literal(""),
  iss: z.string(),
  aud: z.array(z.string()).min(1),
  iat: seconds,
  exp: seconds,
  nbf: seconds.optional(),
  common_name: clientId,
});
const jwksSchema = z.object({
  keys: z.array(z.object({
    kid: keyId,
    kty: z.literal("RSA"),
    alg: z.literal("RS256"),
    use: z.literal("sig"),
    n: z.string().max(1400).regex(tokenPart),
    e: z.string().max(12).regex(tokenPart),
  })).min(1).max(8),
});

const keyCacheMs = 5 * 60_000;
const refreshCooldownMs = 30_000;
const jwksByteLimit = 64 * 1024;

export class OpsAccessError extends Error {
  constructor(public readonly status: 401 | 403 | 503) {
    super({ 401: "需要有效的维护服务身份。", 403: "维护服务身份没有所需权限。", 503: "维护身份校验暂时不可用。" }[status]);
  }
}

function parseToken(value: string | null) {
  if (!value || value.length > 8192) throw new OpsAccessError(401);
  const parts = value.split(".");
  if (parts.length !== 3 || parts.some((part) => !tokenPart.test(part)))
    throw new OpsAccessError(401);
  const [header, payload, signature] = parts as [string, string, string];
  const decode = (part: string): unknown => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  try {
    return {
      header: tokenHeader.parse(decode(header)),
      claims: claimsSchema.parse(decode(payload)),
      signed: Buffer.from(`${header}.${payload}`, "ascii"),
      signature: Buffer.from(signature, "base64url"),
    };
  } catch {
    throw new OpsAccessError(401);
  }
}

function validTime(claims: z.infer<typeof claimsSchema>, now: number) {
  return claims.iat <= now && claims.exp > now && (claims.nbf === undefined || claims.nbf <= now);
}

async function fetchKeys(endpoint: string, request: typeof fetch) {
  const response = await request(endpoint, {
    redirect: "error",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Access JWKS unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > jwksByteLimit) {
        await reader.cancel();
        throw new Error("Access JWKS too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const { keys } = jwksSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  const publicKeys = new Map<string, KeyObject>();
  for (const { kid, kty, n, e } of keys) {
    const key = createPublicKey({ key: { kty, n, e }, format: "jwk" });
    if (publicKeys.has(kid) || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      throw new Error("Invalid Access signing key");
    publicKeys.set(kid, key);
  }
  return publicKeys;
}

export function createCloudflareAccessVerifier(
  config: AccessConfig,
  dependencies: AccessDependencies = { fetch, now: Date.now },
) {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/.test(config.teamDomain) ||
      !/^[a-f0-9]{64}$/.test(config.audience))
    throw new Error("Invalid Cloudflare Access team domain or application audience");

  const audience = config.audience;
  const issuer = `https://${config.teamDomain}`;
  const endpoint = `${issuer}/cdn-cgi/access/certs`;
  let keys = new Map<string, KeyObject>();
  let expiresAt = 0;
  let refreshAfter = 0;
  let refresh: Promise<void> | undefined;

  async function publicKey(kid: string) {
    const now = dependencies.now();
    if (now < expiresAt && keys.has(kid)) return keys.get(kid);
    if (!refresh && now >= refreshAfter) {
      refreshAfter = now + refreshCooldownMs;
      refresh = fetchKeys(endpoint, dependencies.fetch).then(
        (newKeys) => {
          keys = newKeys;
          expiresAt = dependencies.now() + keyCacheMs;
        },
        () => undefined,
      ).finally(() => { refresh = undefined; });
    }
    await refresh;
    if (dependencies.now() >= expiresAt) throw new OpsAccessError(503);
    return keys.get(kid);
  }

  return async (assertion: string | null, permission: OpsPermission) => {
    const token = parseToken(assertion);
    const { claims } = token;
    if (claims.iss !== issuer || !claims.aud.includes(audience) ||
        !validTime(claims, Math.floor(dependencies.now() / 1000)))
      throw new OpsAccessError(401);
    const key = await publicKey(token.header.kid);
    if (!key || !verify("sha256", token.signed, { key, padding: constants.RSA_PKCS1_PADDING }, token.signature) ||
        !validTime(claims, Math.floor(dependencies.now() / 1000)))
      throw new OpsAccessError(401);
    if (!config.permissionsFor(claims.common_name)?.has(permission))
      throw new OpsAccessError(403);
    return { clientId: claims.common_name };
  };
}
