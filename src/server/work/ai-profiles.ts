import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "../db";
import { HttpError, readJson } from "../http";
import { normalizeBaseUrl } from "./ai-egress";
import { decryptAiKey, encryptAiKey, legacyAiSettingsView, resolvedAiSettings } from "./ai-settings";
import { analysisEndpoint, type AnalysisConfig } from "./report-analysis-provider";
import { orgRole } from "./service";

export const reportExtraction = "report-extraction";
export const aiProfileReference = z.union([z.string().uuid(), z.enum(["legacy", "environment"])]);
const nameField = z.string().trim().min(1).max(60);
const baseUrlField = z.string().trim().min(1).max(2048);
const modelField = z.string().trim().min(1).max(200).refine((value) => !/[\x00-\x1f\x7f]/.test(value));
const modelsField = z.array(modelField).min(1).max(100).refine((values) => new Set(values).size === values.length);
const keyField = z.string().trim().min(1).max(8192).refine((value) => !/[\x00-\x1f\x7f]/.test(value));
const revisionField = z.number().int().min(0).max(2147483646);
const createInput = z.object({ name: nameField, baseUrl: baseUrlField, modelIds: modelsField, apiKey: keyField }).strict();
const updateInput = z.object({ revision: revisionField, name: nameField.optional(), baseUrl: baseUrlField.optional(),
  modelIds: modelsField.optional(), apiKey: keyField.optional(), clearKey: z.literal(true).optional(),
}).strict().refine((input) => !(input.clearKey && input.apiKey));
const archiveInput = z.object({ revision: revisionField }).strict();
const assignmentInput = z.object({ revision: revisionField, profileId: aiProfileReference.nullable(), modelId: modelField.nullable() })
  .strict().refine(({ profileId, modelId }) => (profileId === null) === (modelId === null));

type Profile = {
  id: string; name: string; baseUrl: string; modelIds: string[]; revision: number;
  destinationRevision: number; keyCiphertext: string | null;
};
type Assignment = { revision: number; source: "profile" | "legacy" | "environment" | "disabled"; profileId: string | null; modelId: string | null };
const profileFields = `id, name, base_url AS "baseUrl", model_ids AS "modelIds", revision,
  destination_revision AS "destinationRevision", key_ciphertext AS "keyCiphertext"`;
const conflict = () => new HttpError(409, "配置已更新，请读取最新版本后重试。", "REVISION_CONFLICT");
const missingProfile = () => new HttpError(404, "未找到当前组织的 AI 连接。");
const profileView = ({ id, name, baseUrl, modelIds, keyCiphertext, revision }: Profile) =>
  ({ id, name, baseUrl, modelIds, revision, keyConfigured: Boolean(keyCiphertext), source: "custom" as const });

async function lockAi(db: PoolClient, org: string) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`report-ai:${org}`]);
}
async function admin(db: PoolClient, org: string, actor: string) {
  if (await orgRole(db, org, actor) !== "admin") throw new HttpError(403, "仅组织管理员可管理 AI 配置。");
}
export async function storedAiProfile(db: PoolClient, org: string, id: string): Promise<Profile | null> {
  const result = await db.query<Profile>(`SELECT ${profileFields} FROM organization_ai_profiles
    WHERE organization_id=$1 AND id=$2 AND archived_at IS NULL`, [org, id]);
  return result.rows[0] ?? null;
}
export function profileKey(profile: Profile, org: string) {
  return profile.keyCiphertext ? decryptAiKey(profile.keyCiphertext, `${org}:${profile.id}`, profile.baseUrl) : null;
}
async function assignment(db: PoolClient, org: string): Promise<Assignment | null> {
  const result = await db.query<Assignment>(`SELECT revision,source,profile_id AS "profileId",model_id AS "modelId"
    FROM organization_ai_assignments WHERE organization_id=$1 AND feature=$2`, [org, reportExtraction]);
  return result.rows[0] ?? null;
}
async function audit(db: PoolClient, org: string, actor: string, action: string, target: string, revision: number, metadata: unknown) {
  await db.query(`INSERT INTO organization_ai_profile_audit(id,organization_id,actor_id,action,target,revision,metadata)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, [randomUUID(), org, actor, action, target, revision, JSON.stringify(metadata)]);
}
async function uniqueName(db: PoolClient, org: string, id: string, name: string) {
  const duplicate = await db.query(`SELECT 1 FROM organization_ai_profiles
    WHERE organization_id=$1 AND id<>$2 AND lower(name)=lower($3) AND archived_at IS NULL`, [org, id, name]);
  if (duplicate.rowCount) throw new HttpError(409, "已存在同名连接。", "PROFILE_NAME_EXISTS");
}

type Resolution = Awaited<ReturnType<typeof resolvedAiSettings>> & { legacyEnvironmentFallback: boolean };
export async function resolvedReportAiSettings(db: PoolClient, org: string, knownRoute?: Assignment | null): Promise<Resolution> {
  const route = knownRoute === undefined ? await assignment(db, org) : knownRoute;
  if (!route) return { ...await resolvedAiSettings(db, org), legacyEnvironmentFallback: true };
  const visible = { baseUrl: "", model: "", keyConfigured: false, revision: route.revision, source: "none" as const };
  let config: AnalysisConfig | null = null;
  let destination: string | number | null = null;
  if (route.profileId && route.modelId) {
    const profile = await storedAiProfile(db, org, route.profileId);
    if (profile?.modelIds.includes(route.modelId)) {
      const key = profileKey(profile, org);
      if (key) config = { key, baseUrl: profile.baseUrl, model: route.modelId };
      destination = profile.destinationRevision;
    }
  } else if (route.source === "legacy" || route.source === "environment") {
    const legacy = await resolvedAiSettings(db, org);
    const expected = route.source === "legacy" ? "custom" : "environment";
    if (legacy.visible.source === expected && legacy.config?.model === route.modelId) {
      config = legacy.config;
      destination = legacy.fingerprint;
    }
  }
  const fingerprint = config ? createHash("sha256").update(JSON.stringify(
    [org, route.revision, route.source, route.profileId, destination, analysisEndpoint(config), config.model],
  )).digest("hex") : null;
  return { visible, config, fingerprint, legacyEnvironmentFallback: false };
}

export async function aiProfiles(request: Request, actor: string, org: string, path: string[]) {
  const id = path[1];
  if (path.length > 3 || (id && !z.string().uuid().safeParse(id).success) || (path.length === 3 && path[2] !== "archive"))
    throw new HttpError(404, "未找到资源。");
  if (path.length === 1 && request.method === "GET") return transaction(async (db) => {
    await admin(db, org, actor);
    const rows = await db.query<Profile>(`SELECT ${profileFields} FROM organization_ai_profiles
      WHERE organization_id=$1 AND archived_at IS NULL ORDER BY lower(name),id`, [org]);
    const legacy = await legacyAiSettingsView(db, org);
    const items: Array<ReturnType<typeof profileView> | {
      id: "legacy" | "environment"; name: string; baseUrl: string; modelIds: string[]; revision: number;
      keyConfigured: boolean; source: "legacy" | "environment";
    }> = rows.rows.map(profileView);
    if (legacy.source !== "none") {
      const id = legacy.source === "environment" ? "environment" : "legacy";
      items.unshift({ id, name: id === "legacy" ? "当前配置" : "服务器环境配置",
        baseUrl: legacy.baseUrl, modelIds: [legacy.model], revision: legacy.revision, keyConfigured: legacy.keyConfigured, source: id });
    }
    return { items };
  });
  if (path.length === 1 && request.method === "POST") {
    const input = createInput.parse(await readJson(request));
    const id = randomUUID();
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    return transaction(async (db) => {
      await admin(db, org, actor);
      await lockAi(db, org);
      await uniqueName(db, org, id, input.name);
      const profile: Profile = { id, name: input.name, baseUrl, modelIds: input.modelIds, revision: 1, destinationRevision: 1,
        keyCiphertext: encryptAiKey(input.apiKey, `${org}:${id}`, baseUrl) };
      await db.query(`INSERT INTO organization_ai_profiles(organization_id,id,name,base_url,model_ids,revision,destination_revision,key_ciphertext)
        VALUES($1,$2,$3,$4,$5,1,1,$6)`, [org, id, profile.name, baseUrl, profile.modelIds, profile.keyCiphertext]);
      await audit(db, org, actor, "create", id, 1, { name: profile.name, modelIds: profile.modelIds, keyConfigured: true });
      return profileView(profile);
    });
  }
  const archiving = path.length === 3 && request.method === "POST";
  if (!id || !(archiving || (path.length === 2 && request.method === "PATCH")))
    throw new HttpError(405, "此资源不支持该操作。");
  const body = await readJson(request);
  const update = archiving ? null : updateInput.parse(body);
  const expectedRevision = update?.revision ?? archiveInput.parse(body).revision;
  return transaction(async (db) => {
    await admin(db, org, actor);
    await lockAi(db, org);
    const previous = await storedAiProfile(db, org, id);
    if (!previous) throw missingProfile();
    if (expectedRevision !== previous.revision) throw conflict();
    const current = await assignment(db, org);
    if (!update) {
      if (current?.profileId === id) throw new HttpError(409, "此连接仍用于功能分配，请先切换。", "PROFILE_IN_USE");
      await db.query(`UPDATE organization_ai_profiles SET archived_at=now(),key_ciphertext=NULL,revision=revision+1
        WHERE organization_id=$1 AND id=$2`, [org, id]);
      await audit(db, org, actor, "archive", id, previous.revision + 1, { name: previous.name });
      return { id, archived: true, revision: previous.revision + 1 };
    }
    const profile = { ...previous, revision: previous.revision + 1, name: update.name ?? previous.name,
      baseUrl: update.baseUrl === undefined ? previous.baseUrl : normalizeBaseUrl(update.baseUrl), modelIds: update.modelIds ?? previous.modelIds };
    if (current?.profileId === id && (!profile.modelIds.includes(current.modelId!) || update.clearKey))
      throw new HttpError(409, "此连接仍用于功能分配，请先切换。", "PROFILE_IN_USE");
    if (profile.baseUrl !== previous.baseUrl && !update.apiKey)
      throw new HttpError(422, "更换服务地址时须填写新密钥。", "PROVIDER_CREDENTIALS_REQUIRED");
    if (update.apiKey) profile.keyCiphertext = encryptAiKey(update.apiKey, `${org}:${id}`, profile.baseUrl);
    else if (update.clearKey) profile.keyCiphertext = null;
    if (profile.baseUrl !== previous.baseUrl || profile.keyCiphertext !== previous.keyCiphertext) profile.destinationRevision++;
    await uniqueName(db, org, id, profile.name);
    await db.query(`UPDATE organization_ai_profiles SET name=$3,base_url=$4,model_ids=$5,revision=$6,destination_revision=$7,key_ciphertext=$8
      WHERE organization_id=$1 AND id=$2`, [org, id, profile.name, profile.baseUrl, profile.modelIds, profile.revision, profile.destinationRevision, profile.keyCiphertext]);
    await audit(db, org, actor, "update", id, profile.revision, { name: profile.name, modelIds: profile.modelIds, keyConfigured: Boolean(profile.keyCiphertext) });
    return profileView(profile);
  });
}

async function assignmentView(db: PoolClient, org: string, route: Assignment | null) {
  const settings = await resolvedReportAiSettings(db, org, route);
  const policy = (await db.query<{ enabled: boolean; model: string; provider: string; fingerprint: string | null }>(
    `SELECT enabled,model,provider,settings_fingerprint AS fingerprint FROM report_ai_policies
      WHERE organization_id=$1 ORDER BY version DESC LIMIT 1`, [org])).rows[0];
  const authorized = Boolean(settings.config && policy?.enabled && policy.model === settings.config.model
    && policy.provider === analysisEndpoint(settings.config)
    && (policy.fingerprint === settings.fingerprint
      || (policy.fingerprint === null && settings.legacyEnvironmentFallback && settings.visible.source === "environment")));
  const profileId = route ? (route.source === "profile" ? route.profileId : route.source === "disabled" ? null : route.source)
    : settings.visible.source === "custom" ? "legacy" : settings.visible.source === "environment" ? "environment" : null;
  return { feature: reportExtraction, profileId, modelId: route ? route.modelId : settings.visible.model || null,
    revision: route?.revision ?? 0, configured: Boolean(settings.config), authorized };
}

export async function aiAssignments(request: Request, actor: string, org: string, path: string[]) {
  if (path.length !== 1 && (path.length !== 2 || path[1] !== reportExtraction))
    throw new HttpError(404, "未找到可分配的 AI 功能。");
  const reading = path.length === 1 && request.method === "GET";
  if (!reading && (path.length !== 2 || request.method !== "PUT")) throw new HttpError(405, "此资源不支持该操作。");
  const input = reading ? null : assignmentInput.parse(await readJson(request));
  return transaction(async (db) => {
    await admin(db, org, actor);
    if (input) await lockAi(db, org);
    const current = await assignment(db, org);
    if (!input) return { items: [await assignmentView(db, org, current)] };
    const source = input.profileId === null ? "disabled"
      : input.profileId === "legacy" || input.profileId === "environment" ? input.profileId : "profile";
    const id = source === "profile" ? input.profileId : null;
    if (current && current.source === source && current.profileId === id && current.modelId === input.modelId)
      return assignmentView(db, org, current);
    if (input.revision !== (current?.revision ?? 0)) throw conflict();
    if (id) {
      const profile = await storedAiProfile(db, org, id);
      if (!profile) throw missingProfile();
      if (!profile.keyCiphertext || !profile.modelIds.includes(input.modelId!))
        throw new HttpError(422, "请选择已设置密钥且包含所选模型的连接。", "MODEL_UNAVAILABLE");
    } else if (source !== "disabled") {
      const legacy = await resolvedAiSettings(db, org);
      if (legacy.visible.source !== (source === "legacy" ? "custom" : "environment") || legacy.config?.model !== input.modelId)
        throw new HttpError(422, "旧连接或模型已变化，请重新选择。", "MODEL_UNAVAILABLE");
    }
    const updated: Assignment = { source, profileId: id, modelId: input.modelId, revision: input.revision + 1 };
    await db.query(`INSERT INTO organization_ai_assignments(organization_id,feature,revision,source,profile_id,model_id)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (organization_id,feature) DO UPDATE
      SET revision=EXCLUDED.revision,source=EXCLUDED.source,profile_id=EXCLUDED.profile_id,model_id=EXCLUDED.model_id`,
    [org, reportExtraction, updated.revision, source, id, input.modelId]);
    await audit(db, org, actor, "assign", reportExtraction, updated.revision, { source, profileId: id, modelId: input.modelId });
    return assignmentView(db, org, updated);
  });
}
