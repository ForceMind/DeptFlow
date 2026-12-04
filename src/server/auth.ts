import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import bcrypt from "bcryptjs";
import type { PoolClient } from "pg";
import { pool, transaction } from "./db";
import { HttpError } from "./http";

export const SESSION_COOKIE = "deptflow_session";
const SESSION_SECONDS = 12 * 60 * 60;
const LOGIN_LIMIT = 10;
const LOGIN_SOURCE_LIMIT = 50;
const NO_LOGIN_SOURCE = "0".repeat(64);
const ALL_LOGIN_ACCOUNTS = "0".repeat(64);
let dummyHash: Promise<string> | undefined;
export type AuthUser = { id: string; email: string; name: string };
export type AuthOrganization = {
  id: string;
  name: string;
  role: "admin" | "member";
};
type SessionUser = AuthUser & { password_hash: string };
type LoginReservation = { accountKey: string; sourceKey: string; windowId: string };

export function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
export function sessionToken(request: Request): string | null {
  const cookies = request.headers.get("cookie")?.split(";") ?? [];
  const values = cookies
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));
  if (values.length !== 1) return null;
  const token = values[0]!.slice(SESSION_COOKIE.length + 1);
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
}
export function insecureLoopbackAllowed(request: Request): boolean {
  if (
    process.env.SESSION_ALLOW_INSECURE_LOOPBACK !== "true" ||
    !process.env.APP_ORIGIN
  )
    return false;
  try {
    const configured = new URL(process.env.APP_ORIGIN);
    const internal = new URL(request.url);
    const loopback = ["localhost", "127.0.0.1", "[::1]"];
    return (
      configured.protocol === "http:" &&
      loopback.includes(configured.hostname) &&
      internal.protocol === "http:" &&
      [...loopback, "0.0.0.0", "[::]"].includes(internal.hostname) &&
      internal.port === configured.port &&
      (request.headers.get("host") ?? internal.host) === configured.host &&
      request.headers.get("origin") === configured.origin
    );
  } catch {
    return false;
  }
}
export function trustedProxyHttps(request: Request): boolean {
  if (process.env.TRUST_HTTPS_PROXY !== "true" || !process.env.APP_ORIGIN) return false;
  try {
    const publicUrl = new URL(process.env.APP_ORIGIN);
    return publicUrl.protocol === "https:" &&
      request.headers.get("origin") === publicUrl.origin &&
      request.headers.get("host") === publicUrl.host &&
      request.headers.get("x-forwarded-proto") === "https" &&
      request.headers.get("x-forwarded-host") === publicUrl.host;
  } catch {
    return false;
  }
}
function loginSourceKey(request: Request, proxyHttps: boolean): string {
  const header = process.env.DEPTFLOW_LOGIN_IP_HEADER;
  if (!header || header === "none") return NO_LOGIN_SOURCE;
  const address = (header === "cf-connecting-ip" || header === "x-deptflow-client-ip") && proxyHttps
    ? request.headers.get(header)
    : null;
  const family = address && !address.includes("%") ? isIP(address) : 0;
  if (!address || !family)
    throw new HttpError(503, "登录入口未提供可信来源，请联系管理员。", "LOGIN_SOURCE_UNAVAILABLE");
  if (family === 4) return tokenDigest(address);

  // Match equivalent IPv6 spelling and IPv4-mapped IPv6 addresses.
  const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(normalized);
  if (!mapped) return tokenDigest(normalized);
  const high = Number.parseInt(mapped[1]!, 16);
  const low = Number.parseInt(mapped[2]!, 16);
  return tokenDigest(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
}
async function reserveLoginAttempt(
  db: Pick<PoolClient, "query">,
  accountKey: string,
  sourceKey: string,
  limit: number,
): Promise<LoginReservation> {
  const result = await db.query<{ window_id: string }>(
    `INSERT INTO auth_login_source_limits AS limits(account_key,source_key,attempts) VALUES ($1,$2,1)
    ON CONFLICT(account_key,source_key) DO UPDATE SET
      attempts=CASE WHEN limits.window_started_at <= now()-interval '10 minutes' THEN 1 ELSE limits.attempts+1 END,
      window_id=CASE WHEN limits.window_started_at <= now()-interval '10 minutes' THEN EXCLUDED.window_id ELSE limits.window_id END,
      window_started_at=CASE WHEN limits.window_started_at <= now()-interval '10 minutes' THEN now() ELSE limits.window_started_at END
    WHERE limits.window_started_at <= now()-interval '10 minutes' OR limits.attempts < $3
    RETURNING window_id`,
    [accountKey, sourceKey, limit],
  );
  const window = result.rows[0];
  if (!window) throw new HttpError(429, "登录尝试过多，请在十分钟后重试。");
  return { accountKey, sourceKey, windowId: window.window_id };
}
export function cookieHeader(
  request: Request,
  token: string,
  clear = false,
): string {
  const secure = insecureLoopbackAllowed(request) ? "" : "; Secure";
  return `${SESSION_COOKIE}=${clear ? "" : token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : SESSION_SECONDS}${secure}${clear ? "; Expires=Thu, 01 Jan 1970 00:00:00 GMT" : ""}`;
}
export async function requireUser(request: Request): Promise<AuthUser> {
  const token = sessionToken(request);
  if (!token) throw new HttpError(401, "请先登录。");
  const result = await pool().query<AuthUser>(
    `SELECT u.id, u.email, u.name FROM auth_sessions s JOIN app_users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now()`,
    [tokenDigest(token)],
  );
  if (!result.rows[0])
    throw new HttpError(401, "会话已过期或已撤销，请重新登录。");
  return result.rows[0];
}
export async function organizationsForUser(
  userId: string,
): Promise<AuthOrganization[]> {
  const result = await pool().query<AuthOrganization>(
    `SELECT o.id, o.name, m.role FROM org_members m JOIN organizations o ON o.id=m.organization_id WHERE m.user_id=$1 ORDER BY o.name,o.id`,
    [userId],
  );
  return result.rows;
}
export async function login(
  request: Request,
  email: string,
  password: string,
): Promise<{ user: AuthUser; token: string }> {
  const proxyHttps = trustedProxyHttps(request);
  const https = process.env.TRUST_HTTPS_PROXY === "true"
    ? proxyHttps
    : new URL(request.url).protocol === "https:";
  if (!https && !insecureLoopbackAllowed(request))
    throw new HttpError(
      503,
      "登录需要 HTTPS；本地开发仅可显式启用 loopback HTTP。",
    );
  const normalized = email.trim().toLowerCase();
  const accountKey = tokenDigest(normalized);
  const sourceKey = loginSourceKey(request, proxyHttps);
  const attempts = sourceKey === NO_LOGIN_SOURCE
    ? [await reserveLoginAttempt(pool(), accountKey, sourceKey, LOGIN_LIMIT)]
    : await transaction(async (client) => {
      // All transactions reserve and settle the source before the account.
      const source = await reserveLoginAttempt(client, ALL_LOGIN_ACCOUNTS, sourceKey, LOGIN_SOURCE_LIMIT);
      const account = await reserveLoginAttempt(client, accountKey, sourceKey, LOGIN_LIMIT);
      return [source, account];
    });
  const result = await pool().query<SessionUser>(
    "SELECT id,email,name,password_hash FROM app_users WHERE email=$1",
    [normalized],
  );
  const stored = result.rows[0];
  dummyHash ??= bcrypt.hash("deptflow-timing-only-dummy-password", 12);
  const validLength =
    password.length > 0 && Buffer.byteLength(password, "utf8") <= 72;
  const valid = await bcrypt.compare(
    validLength ? password : "invalid-password-input",
    stored?.password_hash ?? (await dummyHash),
  );
  if (!stored || !validLength || !valid)
    throw new HttpError(401, "邮箱或密码不正确。");
  const token = randomBytes(32).toString("hex");
  // Lock the account while inserting a session. Password reset takes the same row
  // lock; a compare against the old hash can never create a post-reset session.
  await transaction(async (client) => {
    const current = await client.query<{ password_hash: string }>(
      "SELECT password_hash FROM app_users WHERE id=$1 FOR UPDATE",
      [stored.id],
    );
    if (current.rows[0]?.password_hash !== stored.password_hash)
      throw new HttpError(401, "邮箱或密码不正确。");
    await client.query(
      `INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '12 hours')`,
      [tokenDigest(token), stored.id],
    );
    // Release only this request's reservation, never one from a newer window.
    for (const attempt of attempts) {
      await client.query(
        `UPDATE auth_login_source_limits SET attempts=attempts-1
         WHERE account_key=$1 AND source_key=$2 AND window_id=$3 AND attempts>0`,
        [attempt.accountKey, attempt.sourceKey, attempt.windowId],
      );
    }
  });
  return {
    user: { id: stored.id, email: stored.email, name: stored.name },
    token,
  };
}
export async function logout(request: Request): Promise<void> {
  const token = sessionToken(request);
  if (token)
    await pool().query(
      "UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE token_hash=$1",
      [tokenDigest(token)],
    );
}
