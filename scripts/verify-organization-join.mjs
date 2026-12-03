import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";

export async function verifyOrganizationJoin({ request, object, actor, login, a, b, oa, ob, legacy, viewer, restart }, databaseUrl) {
  const own = `/api/orgs/${oa}`;
  const foreign = `/api/orgs/${ob}`;
  const links = `${own}/join-links`;
  const queue = `${own}/join-applications`;
  const check = "/api/join/link-check";
  const apply = "/api/join/applications";
  const status = "/api/join/application-status";
  const linkInput = { expiresAt: new Date(Date.now() + 3600_000).toISOString() };

  await request(null, "POST", links, linkInput, 401);
  await request(viewer, "POST", links, linkInput, 403);
  await request(b, "GET", links, undefined, 404);
  await request(a, "POST", links, { expiresAt: new Date().toISOString() }, 422);
  const link = await object(a, "POST", links, linkInput, 201);
  const joinUrl = new URL(link.url);
  assert.equal(joinUrl.pathname, "/join");
  assert.equal(joinUrl.search, "");
  const joinToken = joinUrl.hash.slice(1);
  const revokedPath = `${links}/${link.id}/revoke`;
  assert.match(joinToken, /^[A-Za-z0-9_-]{43}$/);
  const listed = (await object(a, "GET", links)).items[0];
  assert.equal(listed.id, link.id);
  assert.equal(listed.url, undefined);
  assert.equal(listed.token_hash, undefined);
  await request(b, "POST", `${foreign}/join-links/${link.id}/revoke`, {}, 404);
  assert.equal((await object(null, "POST", check, { joinToken })).organizationLabel, "验证组织甲");
  await request(null, "POST", check, { joinToken }, 403, { Origin: "https://wrong.example.test" });
  await request(null, "POST", apply, { joinToken }, 401);

  const anonymous = { joinToken, email: "New-Join@example.test", name: "申请成员" };
  const first = await object(null, "POST", apply, anonymous, 202);
  const repeat = await object(null, "POST", apply, anonymous, 202);
  const known = await object(null, "POST", apply, { ...anonymous, email: b.email }, 202);
  const applicant = await object(b, "POST", apply, { joinToken }, 202);
  const alreadyAdmin = await object(legacy, "POST", apply, { joinToken }, 202);
  const pending = await object(a, "GET", queue);
  assert.deepEqual(pending.items.map((item) => item.email).sort(), [anonymous.email.toLowerCase(), b.email, legacy.email].sort());
  assert.equal(new Set([first, repeat, known, applicant, alreadyAdmin].map((item) => item.receipt)).size, 5);
  const newItem = pending.items.find((item) => item.applicantType === "new");
  const oldItem = pending.items.find((item) => item.email === b.email);
  const legacyItem = pending.items.find((item) => item.email === legacy.email);
  const decide = (item) => `${queue}/${item.id}/decision`;
  const approve = (item) => ({ decision: "approve", revision: item.revision });
  await request(null, "GET", queue, undefined, 401);
  await request(viewer, "GET", queue, undefined, 403);
  await request(b, "GET", queue, undefined, 404);
  await request(b, "POST", `${foreign}/join-applications/${oldItem.id}/decision`, approve(oldItem), 404);
  assert.equal((await object(a, "POST", decide(newItem), approve(newItem), 422)).code, "IDENTITY_CHECK_REQUIRED");
  assert.equal((await object(null, "POST", status, { receipt: first.receipt })).status, "pending");

  const revoked = await object(a, "POST", revokedPath, {});
  assert.deepEqual(await object(a, "POST", revokedPath, {}), revoked);
  assert.equal((await object(null, "POST", check, { joinToken }, 404)).code, "JOIN_LINK_UNAVAILABLE");
  await request(b, "POST", apply, { joinToken }, 404);
  const decisions = await Promise.all([
    request(a, "POST", decide(oldItem), approve(oldItem), [200, 409]),
    request(legacy, "POST", decide(oldItem), approve(oldItem), [200, 409]),
  ]);
  assert.deepEqual(decisions.map(({ response }) => response.status).sort(), [200, 409]);
  await object(a, "POST", decide(legacyItem), approve(legacyItem));
  await object(a, "POST", decide(newItem), { decision: "reject", revision: newItem.revision });
  const readReceipt = ({ receipt }) => object(null, "POST", status, { receipt });
  assert.equal((await readReceipt(applicant)).status, "approved");
  assert.equal((await readReceipt(first)).status, "rejected");
  for (const value of [repeat, known, { receipt: randomBytes(32).toString("base64url") }])
    assert.deepEqual(await readReceipt(value), { status: "pending" });
  const bSession = await object(b, "GET", "/api/session");
  assert.equal(bSession.organizations.find((organization) => organization.id === oa).role, "member");
  const roster = await object(a, "GET", `${own}/members`);
  assert.deepEqual(roster.items.find((item) => item.email === b.email).grants, []);
  assert.equal(roster.items.find((item) => item.email === legacy.email).role, "admin");

  const limited = await object(a, "POST", links, linkInput, 201);
  const limitedToken = new URL(limited.url).hash.slice(1);
  const activate = "/api/join/activate";
  const enrolled = actor("newly-activated@example.test");
  const competing = actor("activation-competition@example.test");
  const submitNew = (who) => object(null, "POST", apply, { joinToken: limitedToken, name: "新加入成员", email: who.email }, 202);
  const enrollmentReceipt = await submitNew(enrolled);
  await submitNew(competing);
  const enrollmentQueue = await object(a, "GET", queue);
  const enrollment = enrollmentQueue.items.find((item) => item.email === enrolled.email);
  const competingApplication = enrollmentQueue.items.find((item) => item.email === competing.email);
  const approval = await object(a, "POST", decide(enrollment), { ...approve(enrollment), identityConfirmed: true });
  const initialUrl = new URL(approval.activationUrl);
  assert.equal(initialUrl.pathname, "/join/activate");
  assert.equal(initialUrl.search, "");
  assert.equal((await readReceipt(enrollmentReceipt)).activationRequired, true);
  await request(null, "POST", "/api/session", { email: enrolled.email, password: enrolled.password }, 401);
  const renewal = `${queue}/${enrollment.id}/activation/reissue`;
  await request(viewer, "POST", renewal, undefined, 403);
  await request(b, "POST", `${foreign}/join-applications/${enrollment.id}/activation/reissue`, undefined, 404);
  const replacement = await object(a, "POST", renewal);
  const activationToken = new URL(replacement.activationUrl).hash.slice(1);
  const activation = { activationToken, password: enrolled.password };
  assert.equal((await object(null, "POST", activate, { ...activation, activationToken: initialUrl.hash.slice(1) }, 410)).code, "ACTIVATION_UNAVAILABLE");
  await request(null, "POST", activate, { ...activation, password: "短" }, 400);
  await request(null, "POST", activate, activation, 403, { Origin: "https://wrong.example.test" });
  const activations = await Promise.all([
    request(null, "POST", activate, activation, [201, 410]),
    request(null, "POST", activate, activation, [201, 410]),
  ]);
  assert.deepEqual(activations.map(({ response }) => response.status).sort(), [201, 410]);
  const enrolledSession = await login(enrolled);
  assert.equal(enrolledSession.organizations.find((organization) => organization.id === oa).role, "member");
  assert.deepEqual(await readReceipt(enrollmentReceipt), { status: "approved" });
  await request(a, "POST", renewal, undefined, 409);

  const competingApproval = await object(a, "POST", decide(competingApplication), { ...approve(competingApplication), identityConfirmed: true });
  await object(b, "POST", `${foreign}/members`, { name: "已有组织成员", email: competing.email, password: competing.password }, 201);
  const competingToken = new URL(competingApproval.activationUrl).hash.slice(1);
  assert.equal((await object(null, "POST", activate, { activationToken: competingToken, password: enrolled.password }, 409)).code, "ACCOUNT_ALREADY_EXISTS");
  const original = await login(competing);
  assert.deepEqual(original.organizations.map(({ id }) => id), [ob]);
  const raceLink = await object(a, "POST", links, linkInput, 201);
  const raceToken = new URL(raceLink.url).hash.slice(1);
  const racingApplicant = { ...anonymous, joinToken: raceToken, email: "racing-join@example.test" };
  const [racingSubmission] = await Promise.all([
    request(null, "POST", apply, racingApplicant, [202, 404]),
    request(a, "POST", `${links}/${raceLink.id}/revoke`, {}, 200),
  ]);
  await request(null, "POST", apply, racingApplicant, 404);
  const afterRace = await object(a, "GET", queue);
  assert.equal(afterRace.items.filter((item) => item.email === racingApplicant.email).length,
    racingSubmission.response.status === 202 ? 1 : 0);
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    const review = (await object(a, "GET", `${queue}?status=approved`)).items.find((item) => item.id === oldItem.id);
    assert.equal(review.revision, 2);
    assert.ok(review.decidedBy && review.decidedAt);
    const audit = await db.query("SELECT count(*)::int AS count FROM member_audit WHERE organization_id=$1 AND user_id=$2 AND action='add'", [oa, bSession.user.id]);
    assert.equal(audit.rows[0].count, 1);
    const secrets = await db.query("SELECT token_hash FROM organization_join_links WHERE id=$1", [link.id]);
    assert.match(secrets.rows[0].token_hash, /^[a-f0-9]{64}$/);
    assert.notEqual(secrets.rows[0].token_hash, joinToken);
    await db.query("UPDATE organization_join_links SET submission_count=60,submission_window=now() WHERE id=$1", [limited.id]);
    assert.equal((await object(b, "POST", apply, { joinToken: limitedToken }, 429)).code, "JOIN_RATE_LIMITED");
    await db.query("UPDATE organization_join_links SET submission_window=now()-interval '1 hour' WHERE id=$1", [limited.id]);
    await object(b, "POST", apply, { joinToken: limitedToken }, 202);
    await db.query("UPDATE organization_join_links SET expires_at=now()-interval '1 minute',created_at=now()-interval '2 minutes' WHERE id=$1", [limited.id]);
    await request(null, "POST", check, { joinToken: limitedToken }, 404);
  } finally {
    await db.end();
  }
  await restart();
  assert.equal((await readReceipt(applicant)).status, "approved");
  await request(null, "POST", activate, activation, 410);
  console.log("PASS 组织申请链接、并发审批与激活、原账号保护、匿名回执隔离与运行库审计");
}
