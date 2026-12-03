import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PoolClient } from "pg";
import { z } from "zod";
import { tokenDigest } from "../auth";
import { pool, transaction } from "../db";
import { HttpError } from "../http";

export const joinTokenInput = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const passwordInput = z.string().refine(
  (value) => [...value].length >= 12 && Buffer.byteLength(value, "utf8") <= 72,
  "口令至少 12 个字符，UTF-8 最多 72 字节。",
);

export async function issueActivation(db: PoolClient, request: Request, org: string, id: string, actor: string, email: string) {
  if ((await db.query("SELECT 1 FROM app_users WHERE email=$1", [email])).rowCount)
    throw new HttpError(409, "该邮箱已有账号，请让申请人登录后重新提交加入申请。", "ACCOUNT_ALREADY_EXISTS");
  await db.query(
    `UPDATE organization_join_activations SET retired_at=clock_timestamp()
     WHERE organization_id=$1 AND application_id=$2 AND retired_at IS NULL`,
    [org, id],
  );
  const secret = randomBytes(32).toString("base64url");
  const { rows: [record] } = await db.query<{ expiresAt: Date }>(
    `INSERT INTO organization_join_activations(organization_id,application_id,token_hash,issued_by,expires_at)
     VALUES($1,$2,$3,$4,clock_timestamp()+interval '24 hours') RETURNING expires_at AS "expiresAt"`,
    [org, id, tokenDigest(secret), actor],
  );
  const url = new URL("/join/activate", process.env.APP_ORIGIN ?? request.url);
  url.hash = secret;
  return { activationUrl: url.href, expiresAt: record!.expiresAt };
}

export const activationRequired = `organization_join_applications.status='approved' AND organization_join_applications.user_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM organization_join_activations a WHERE a.organization_id=organization_join_applications.organization_id
    AND a.application_id=organization_join_applications.id AND a.activated_user_id IS NOT NULL
  )`;

export async function addJoinedMember(db: PoolClient, org: string, actor: string, userId: string) {
  const added = await db.query(
    `INSERT INTO org_members(organization_id,user_id) VALUES($1,$2)
     ON CONFLICT (organization_id,user_id) DO NOTHING`,
    [org, userId],
  );
  if (added.rowCount)
    await db.query(
      `INSERT INTO member_audit(id,organization_id,actor_id,user_id,action) VALUES($1,$2,$3,$4,'add')`,
      [randomUUID(), org, actor, userId],
    );
}

function unavailable() {
  return new HttpError(410, "激活链接已过期、已使用或已重新签发，请联系组织管理员。", "ACTIVATION_UNAVAILABLE");
}

export async function activateJoinApplication(raw: unknown) {
  const { activationToken, password } = z.object({ activationToken: joinTokenInput, password: passwordInput }).strict().parse(raw);
  const digest = tokenDigest(activationToken);
  const { rows: [reservation] } = await pool().query<{ organization_id: string; application_id: string; attempts: number }>(
    `UPDATE organization_join_activations SET
       attempts=CASE WHEN attempt_window<=clock_timestamp()-interval '10 minutes' THEN 1 ELSE LEAST(attempts+1,6) END,
       attempt_window=CASE WHEN attempt_window<=clock_timestamp()-interval '10 minutes' THEN clock_timestamp() ELSE attempt_window END
     WHERE token_hash=$1 AND retired_at IS NULL AND expires_at>clock_timestamp()
     RETURNING organization_id,application_id,attempts`,
    [digest],
  );
  if (!reservation) throw unavailable();
  if (reservation.attempts > 5)
    throw new HttpError(429, "激活尝试过多，请十分钟后重试。", "ACTIVATION_RATE_LIMITED");

  const hash = await bcrypt.hash(password, 12);
  const key = [reservation.organization_id, reservation.application_id];
  return transaction(async (db) => {
    const { rows: [application] } = await db.query<{ email: string; name: string }>(
      `SELECT email,name FROM organization_join_applications
       WHERE organization_id=$1 AND id=$2 AND status='approved' AND user_id IS NULL FOR UPDATE`, key,
    );
    if (!application) throw unavailable();
    const { rows: [activation] } = await db.query<{ issued_by: string }>(
      `SELECT issued_by FROM organization_join_activations
       WHERE organization_id=$1 AND application_id=$2 AND token_hash=$3
       AND retired_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE`, [...key, digest],
    );
    if (!activation) throw unavailable();
    const user = randomUUID();
    const created = await db.query(
      `INSERT INTO app_users(id,email,name,password_hash) VALUES($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING`,
      [user, application.email, application.name, hash],
    );
    if (!created.rowCount)
      throw new HttpError(409, "请登录已有账号后重新申请加入组织。", "ACCOUNT_ALREADY_EXISTS");
    await addJoinedMember(db, reservation.organization_id, activation.issued_by, user);
    await db.query(
      `UPDATE organization_join_activations SET retired_at=clock_timestamp(),activated_user_id=$2 WHERE token_hash=$1`,
      [digest, user],
    );
    return { activated: true };
  });
}
