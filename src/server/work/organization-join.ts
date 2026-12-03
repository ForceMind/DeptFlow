import { randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { requireUser, tokenDigest } from "../auth";
import { pool, transaction } from "../db";
import { HttpError, readJson } from "../http";
import { orgRole } from "./service";
import { validId } from "./validation";
import { activationRequired, addJoinedMember, issueActivation, joinTokenInput } from "./join-activation";

const token = joinTokenInput;
const linkInput = z.object({ joinToken: token }).strict();
const newApplicant = linkInput.extend({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(254),
});
const statuses = z.enum(["pending", "approved", "rejected"]);
const decisionInput = z.object({
  decision: z.enum(["approve", "reject"]),
  revision: z.number().int().positive().max(2147483647),
  identityConfirmed: z.boolean().optional(),
}).strict();
const maxLinkLifetime = 30 * 24 * 60 * 60 * 1000;
const submissionLimit = 60;

function linkUnavailable() {
  return new HttpError(404, "申请链接已失效，请向组织管理员索取新链接。", "JOIN_LINK_UNAVAILABLE");
}

export async function checkJoinLink(raw: unknown) {
  const { joinToken } = linkInput.parse(raw);
  const result = await pool().query<{ organizationLabel: string }>(
    `SELECT o.name AS "organizationLabel" FROM organization_join_links l
     JOIN organizations o ON o.id=l.organization_id
     WHERE l.token_hash=$1 AND l.revoked_at IS NULL AND l.expires_at>now()`,
    [tokenDigest(joinToken)],
  );
  if (!result.rows[0]) throw linkUnavailable();
  return result.rows[0];
}

export async function submitJoinApplication(request: Request, raw: unknown) {
  const input = z.union([newApplicant, linkInput]).parse(raw);
  const existing = "email" in input ? null : await requireUser(request);
  const applicant = "email" in input ? input : existing!;
  const receipt = randomBytes(32).toString("base64url");

  return transaction(async (db) => {
    const { rows: [link] } = await db.query<{ organization_id: string; id: string; used: number }>(
      `SELECT organization_id,id,
         CASE WHEN submission_window <= clock_timestamp() - interval '1 hour' THEN 0 ELSE submission_count END AS used
       FROM organization_join_links
       WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE`,
      [tokenDigest(input.joinToken)],
    );
    if (!link) throw linkUnavailable();
    if (link.used >= submissionLimit)
      throw new HttpError(429, "该链接本时段的申请较多，请稍后再试。", "JOIN_RATE_LIMITED");
    await db.query(
      `UPDATE organization_join_links SET submission_count=$3+1,
         submission_window=CASE WHEN $3=0 THEN clock_timestamp() ELSE submission_window END
       WHERE organization_id=$1 AND id=$2`,
      [link.organization_id, link.id, link.used],
    );
    // Every well-formed submission gets its own receipt, including duplicates and known email addresses.
    await db.query(
      `INSERT INTO organization_join_applications(organization_id,id,link_id,user_id,name,email,receipt_hash)
       SELECT $1,$2,$3,$4,$5,$6,$7
       WHERE $4::uuid IS NOT NULL OR NOT EXISTS(SELECT 1 FROM app_users WHERE email=$6)
       ON CONFLICT DO NOTHING`,
      [link.organization_id, randomUUID(), link.id, existing?.id ?? null, applicant.name, applicant.email, tokenDigest(receipt)],
    );
    return { status: "pending", receipt };
  });
}

export async function joinApplicationStatus(raw: unknown) {
  const { receipt } = z.object({ receipt: token }).strict().parse(raw);
  const result = await pool().query<{ status: string; activationRequired: boolean }>(
    `SELECT status,(${activationRequired}) AS "activationRequired" FROM organization_join_applications
     WHERE receipt_hash=$1 AND submitted_at>now() - interval '30 days'`,
    [tokenDigest(receipt)],
  );
  const item = result.rows[0];
  return item?.activationRequired ? item : { status: item?.status ?? "pending" };
}

async function requireJoinAdmin(db: PoolClient, org: string, actor: string) {
  if ((await orgRole(db, org, actor)) !== "admin")
    throw new HttpError(403, "仅组织管理员可维护加入申请。");
}

export async function joinLinks(request: Request, actor: string, org: string, path: string[]) {
  const id = path[1];
  const revoke = path.length === 3 && id && validId(id) && path[2] === "revoke";
  if (path.length !== 1 && !revoke) throw new HttpError(404, "未找到资源。");
  if (request.method !== "POST" && (revoke || request.method !== "GET"))
    throw new HttpError(405, "此资源不支持该操作。");
  const creation = !revoke && request.method === "POST";
  const raw = creation ? await readJson(request, 1024) : undefined;

  return transaction(async (db) => {
    await requireJoinAdmin(db, org, actor);
    if (revoke) {
      const result = await db.query(
        `UPDATE organization_join_links SET revoked_at=COALESCE(revoked_at,now()), revoked_by=COALESCE(revoked_by,$3)
         WHERE organization_id=$1 AND id=$2 RETURNING revoked_at AS "revokedAt"`,
        [org, id, actor],
      );
      if (!result.rows[0]) throw new HttpError(404, "未找到申请链接。");
      return { id, ...result.rows[0] };
    }
    if (!creation) {
      const { rows } = await db.query(
        `SELECT id,created_at AS "createdAt",expires_at AS "expiresAt",revoked_at AS "revokedAt"
         FROM organization_join_links WHERE organization_id=$1
         ORDER BY (revoked_at IS NULL AND expires_at>now()) DESC,created_at DESC,id DESC LIMIT 50`,
        [org],
      );
      return { items: rows };
    }

    const { expiresAt } = z.object({ expiresAt: z.iso.datetime({ offset: true }) }).strict().parse(raw);
    const lifetime = Date.parse(expiresAt) - Date.now();
    if (!Number.isFinite(lifetime) || lifetime < 60_000 || lifetime > maxLinkLifetime)
      throw new HttpError(422, "申请链接有效期须介于一分钟和 30 天之间。");

    const joinToken = randomBytes(32).toString("base64url");
    const url = new URL("/join", process.env.APP_ORIGIN ?? request.url);
    url.hash = joinToken;
    const result = await db.query(
      `INSERT INTO organization_join_links(organization_id,id,token_hash,created_by,expires_at)
       VALUES($1,$2,$3,$4,$5) RETURNING id,expires_at AS "expiresAt"`,
      [org, randomUUID(), tokenDigest(joinToken), actor, expiresAt],
    );
    return { ...result.rows[0], url: url.href };
  });
}

const applicationFields = `id,name,email,status,revision,submitted_at AS "submittedAt",decided_at AS "decidedAt",
  decided_by AS "decidedBy", CASE WHEN user_id IS NULL THEN 'new' ELSE 'existing' END AS "applicantType",
  (${activationRequired}) AS "activationRequired"`;

export async function reviewJoinApplications(request: Request, actor: string, org: string, path: string[]) {
  const id = path[1];
  const decision = path.length === 3 && path[2] === "decision";
  const reissue = path.length === 4 && path[2] === "activation" && path[3] === "reissue";
  if (path.length !== 1 && (!id || !validId(id) || (!decision && !reissue)))
    throw new HttpError(404, "未找到资源。");
  if (request.method !== (decision || reissue ? "POST" : "GET"))
    throw new HttpError(405, "此资源不支持该操作。");
  const raw = decision ? await readJson(request, 1024) : undefined;

  return transaction(async (db) => {
    await requireJoinAdmin(db, org, actor);
    if (!decision && !reissue) {
      const params = new URL(request.url).searchParams;
      const status = statuses.parse(params.get("status") ?? "pending");
      const cursor = z.string().uuid().nullable().parse(params.get("cursor"));
      const { rows } = await db.query<{ id: string }>(
        `SELECT ${applicationFields} FROM organization_join_applications
         WHERE organization_id=$1 AND status=$2 AND ($3::uuid IS NULL OR (submitted_at,id) < (
           SELECT submitted_at,id FROM organization_join_applications WHERE organization_id=$1 AND id=$3
         )) ORDER BY submitted_at DESC,id DESC LIMIT 51`,
        [org, status, cursor],
      );
      return { items: rows.slice(0, 50), nextCursor: rows.length > 50 ? rows[49]!.id : null };
    }

    const { rows: [current] } = await db.query<{ user_id: string | null; email: string; revision: number; status: string }>(
      `SELECT user_id,email,revision,status FROM organization_join_applications
       WHERE organization_id=$1 AND id=$2 FOR UPDATE`,
      [org, id],
    );
    if (!current || !id) throw new HttpError(404, "未找到申请。");
    if (reissue) {
      const eligible = await db.query(
        `SELECT 1 FROM organization_join_applications WHERE organization_id=$1 AND id=$2 AND (${activationRequired})`,
        [org, id],
      );
      if (!eligible.rowCount) throw new HttpError(409, "只有已批准且待激活的新账号可以重新签发链接。", "ACTIVATION_UNAVAILABLE");
      return issueActivation(db, request, org, id, actor, current.email);
    }
    const input = decisionInput.parse(raw);
    if (current.status !== "pending" || current.revision !== input.revision)
      throw new HttpError(409, "申请已被处理，请刷新后查看。", "APPLICATION_ALREADY_DECIDED");
    if (input.decision === "approve") {
      if (current.user_id) await addJoinedMember(db, org, actor, current.user_id);
      else if (!input.identityConfirmed)
        throw new HttpError(422, "请先核验申请人的邮箱归属。", "IDENTITY_CHECK_REQUIRED");
    }
    const result = await db.query(
      `UPDATE organization_join_applications SET status=$3,decided_by=$4,decided_at=now(),revision=revision+1
       WHERE organization_id=$1 AND id=$2 RETURNING ${applicationFields}`,
      [org, id, input.decision === "approve" ? "approved" : "rejected", actor],
    );
    if (input.decision === "approve" && !current.user_id)
      return { ...result.rows[0], ...await issueActivation(db, request, org, id, actor, current.email) };
    return result.rows[0];
  });
}
