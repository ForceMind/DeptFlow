import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function verifyPlanAndDelivery({ request, object, account, actor, login, restart, a, b, oa }) {
  const base = "/api/orgs/" + oa;
  const ws = await object(a, "POST", base + "/workspaces", { name: "M2 权限验证空间" }, 201);
  const workspace = base + "/workspaces/" + ws.id;
  const project = await object(a, "POST", workspace + "/projects", { name: "发布项目" }, 201);
  const projectUrl = workspace + "/projects/" + project.id;
  const task = await object(a, "POST", projectUrl + "/tasks", { name: "冻结前任务", status: "进行中" }, 201);
  const taskUrl = projectUrl + "/tasks/" + task.id;
  const editor = actor("m2-editor@example.test");
  const viewer = actor("m2-viewer@example.test");
  const hidden = actor("m2-hidden@example.test");
  for (const [who, role] of [[editor, "editor"], [viewer, "viewer"], [hidden, "member"]]) {
    account("member", [
      "--organization", oa, "--email", who.email, "--name", role, "--role", role,
      ...(role === "member" ? [] : ["--workspace", ws.id]),
    ], who.password);
    await login(who);
  }
  const week = "?week=2027-01-04";
  const plan = await object(editor, "POST", workspace + "/plans" + week, {
    taskId: task.id, plannedOn: "2027-01-05", expectedDelivery: "冻结前交付标准",
  }, 201);
  const snapshots = workspace + "/plan-versions";
  const token = (await object(a, "GET", snapshots + week)).draftToken;
  await request(editor, "POST", snapshots + week, { draftToken: token }, 403);
  await request(viewer, "POST", snapshots + week, { draftToken: token }, 403);
  const parallel = await Promise.all([a, a].map((who) =>
    request(who, "POST", snapshots + week, { draftToken: token }, [201, 409])));
  assert.deepEqual(parallel.map(({ response }) => response.status).sort(), [201, 409]);
  const first = parallel.find(({ response }) => response.status === 201).body;
  const firstUrl = snapshots + "/" + first.id + week;
  assert.equal(first.items[0].taskName, "冻结前任务");
  const current = await object(editor, "PATCH", taskUrl, {
    name: "冻结后任务", description: "", status: "已完成", version: task.version,
  });
  await request(a, "POST", snapshots + week, { draftToken: token }, 409);
  const next = await object(a, "GET", snapshots + week);
  const second = await object(a, "POST", snapshots + week, { draftToken: next.draftToken }, 201);
  assert.equal(second.version, 2);
  assert.equal(second.items[0].taskName, current.name);
  await request(editor, "DELETE", workspace + "/plans/" + plan.id + week, { version: plan.version }, 200);
  for (const other of [b, hidden]) await request(other, "GET", firstUrl, undefined, 404);
  assert.equal((await object(viewer, "GET", firstUrl)).items[0].taskName, "冻结前任务");

  const delivery = taskUrl + "/deliveries";
  const entry = { description: "首次交付", evidence: "检验材料甲" };
  await request(viewer, "POST", delivery, entry, 403);
  const trial = await object(editor, "POST", delivery, entry, 201);
  const trialUrl = delivery + "/" + trial.id;
  await request(b, "GET", delivery, undefined, 404);
  await request(editor, "PATCH", trialUrl, { decision: "accepted", note: "" }, 403);
  await request(editor, "POST", delivery, entry, 409);
  await request(a, "PATCH", trialUrl, { decision: "returned", note: "" }, 400);
  await object(a, "PATCH", trialUrl, { decision: "returned", note: "补充取样" });
  const accepted = await object(editor, "POST", delivery, {
    description: "已补交", evidence: "检验材料乙",
  }, 201);
  const reviews = await Promise.all([a,a].map((who) =>
    request(who, "PATCH", delivery + "/" + accepted.id, { decision: "accepted", note: "已核对" }, [200,409])));
  assert.deepEqual(reviews.map(({ response }) => response.status).sort(), [200,409]);
  await request(a, "DELETE", taskUrl, { version: current.version }, 409);
  await restart();
  assert.deepEqual(await object(viewer, "GET", firstUrl), first);
  const history = await object(viewer, "GET", delivery);
  assert.deepEqual(history.items.map(({ version,decision,evidence }) => [version,decision,evidence]), [
    [2,"accepted","检验材料乙"], [1,"returned","检验材料甲"],
  ]);
  await object(a, "PATCH", base + "/members/" + (await object(viewer, "GET", "/api/session")).user.id,
    { workspaceId: ws.id, role: null, previousRole: "viewer" });
  await request(viewer, "GET", firstUrl, undefined, 404);
  console.log("PASS M2 计划冻结版本、并发发布、交付退回补交和验收、重启回读与权限撤销");
  return { base, workspace, ws, week, editor, hidden, taskUrl };
}

export async function verifyReports({ request, object, account, actor, login, restart, a, b, oa }, { workspace, ws, week, editor, hidden }) {
  const peer = actor("m2-peer@example.test");
  account("member", ["--organization", oa, "--email", peer.email, "--name", "协作成员",
    "--role", "editor", "--workspace", ws.id], peer.password);
  const passive = actor("m2-passive@example.test");
  account("member", ["--organization", oa, "--email", passive.email, "--name", "只读成员",
    "--role", "viewer", "--workspace", ws.id], passive.password);
  await login(peer);
  await login(passive);
  const reports = workspace + "/reports";
  const summaries = workspace + "/report-summaries" + week;
  const body = { body: "成员原文第一版" };
  const first = await object(editor, "POST", reports + week, body, 201);
  await request(editor, "POST", reports + week, body, 409);
  await request(passive, "POST", reports + week, body, 403);
  await request(peer, "PATCH", reports + "/" + first.id + week, { decision: "accepted", note: "" }, 403);
  for (const outside of [hidden, b]) await request(outside, "GET", reports + week, undefined, 404);
  assert.deepEqual((await object(peer, "GET", reports + week)).items, []);
  assert.equal((await object(a, "GET", reports + week)).items[0].body, body.body);
  await object(a, "PATCH", reports + "/" + first.id + week, { decision: "returned", note: "补充成果" });
  const revised = await object(editor, "POST", reports + week, { body: "成员原文第二版，已补足" }, 201);
  await object(a, "PATCH", reports + "/" + revised.id + week, { decision: "accepted", note: "证据已核对" });
  const source = (await object(a, "GET", summaries)).eligible;
  assert.deepEqual(source.map(({ id }) => id), [revised.id]);
  await request(a, "POST", summaries, { body: "旧来源应拒绝", sourceIds: [first.id] }, 409);
  await request(editor, "GET", summaries, undefined, 403);
  await request(b, "GET", summaries, undefined, 404);
  const firstSummary = await object(a, "POST", summaries, { body: "依照第二版汇总", sourceIds: [revised.id] }, 201);
  const latest = await object(editor, "POST", reports + week, { body: "成员原文第三版" }, 201);
  assert.deepEqual((await object(a, "GET", summaries)).eligible, []);
  const additional = await object(peer, "POST", reports + week, { body: "独立成员的原文" }, 201);
  const peerView = await object(peer, "GET", reports + week);
  assert.deepEqual(peerView.items.map(({ id }) => id), [additional.id]);
  await object(a, "PATCH", reports + "/" + additional.id + week, { decision: "accepted", note: "" });
  await object(a, "PATCH", reports + "/" + latest.id + week, { decision: "accepted", note: "" });
  await request(a, "POST", summaries, { body: "不能漏报", sourceIds: [latest.id] }, 409);
  const next = await object(a, "POST", summaries, { body: "当前全量人工汇总", sourceIds: [latest.id, additional.id] }, 201);
  assert.equal(next.version, 2);
  await restart();
  const archived = await object(a, "GET", summaries);
  assert.deepEqual(archived.items[1], firstSummary);
  assert.equal(archived.items[1].sources[0].body, "成员原文第二版，已补足");
  const own = (await object(editor, "GET", reports + week)).items;
  assert.deepEqual(own.map(({ version,decision }) => [version,decision]), [[3,"accepted"],[2,"accepted"],[1,"returned"]]);
  console.log("PASS M2 周报原文可见性、审退修订、固定汇总来源、跨组织权限及重启回读");
}

export async function verifyReportImports({ request, object, a, b }, { workspace, editor, hidden }) {
  const week = "?week=2027-01-11";
  const imports = workspace + "/report-imports" + week;
  const revisions = workspace + "/reports" + week;
  const rows = [
    { email: a.email, body: "  管理员的导入原文\r\n下一行  " },
    { email: editor.email, body: "空间编辑成员的原文" },
  ];
  const payload = { requestId: randomUUID(), rows };
  await request(editor, "POST", imports, payload, 403);
  await request(hidden, "POST", imports, payload, 404);
  await request(b, "POST", imports, payload, 404);
  await request(a, "POST", imports, { ...payload, rows: [rows[0], { ...rows[1], email: b.email }] }, 400);
  await request(a, "POST", imports, { ...payload, rows: [rows[0], { ...rows[1], email: a.email.toUpperCase() }] }, 400);
  assert.deepEqual((await object(a, "GET", revisions)).items, []);
  const [first, second] = await Promise.all([
    object(a, "POST", imports, payload, 201),
    object(a, "POST", imports, payload, 201),
  ]);
  assert.notEqual(first.replayed, second.replayed);
  assert.deepEqual(first.items, second.items);
  await request(a, "POST", imports, { ...payload, rows: [{ ...rows[0], body: "覆盖请求" }] }, 409);
  await request(a, "POST", imports, { ...payload, requestId: randomUUID() }, 409);
  const imported = (await object(a, "GET", revisions)).items;
  assert.equal(imported.length, 2);
  const owner = imported.find((item) => item.id === first.items[0].id);
  assert.equal(owner.body, rows[0].body);
  assert.equal(owner.importRow, 1);
  assert.ok(owner.importBatchId);
  const member = (await object(editor, "GET", revisions)).items;
  assert.deepEqual(member.map((item) => item.id), [first.items[1].id]);
  assert.equal(member[0].importBatchId, owner.importBatchId);
  assert.equal(member[0].importRow, 2);
  console.log("PASS 批量导入原文保真、同空间权限、整批回滚和并发幂等");
  return { reportId: member[0].id, batchId: member[0].importBatchId, week: "2027-01-11" };
}

export async function verifyReportAnalysis({ request, object, a, b, restart }, { base, workspace, taskUrl, editor }, { reportId, week }) {
  const api = workspace + "/report-analysis";
  const query = "?week=" + week + "&reportId=" + reportId;
  await request(editor, "GET", api + query, undefined, 403);
  await request(b, "POST", api + query, { action: "authorize" }, 404);
  const disabled = await object(a, "GET", api + query);
  assert.equal(disabled.config.enabled, false);
  await request(a, "POST", api + query, { action: "extract" }, 409);
  await request(a, "POST", api + query, { action: "authorize" }, 200);
  await request(a, "POST", api + query, { action: "extract" }, 200);
  const reviewed = await object(a, "GET", api + query);
  assert.equal(reviewed.items[0].evidence, "空间编辑成员的原文");
  const item = reviewed.items[0];
  const before = await object(a, "GET", taskUrl);
  assert.equal(item.candidates[0].id, before.id);
  const decision = api + "/" + item.id + query;
  const wrongSpace = await object(a, "POST", base + "/workspaces", { name: "确认隔离空间" }, 201);
  const projects = base + "/workspaces/" + wrongSpace.id + "/projects";
  const elsewhere = await object(a, "POST", projects, { name: "空间外项目" }, 201);
  const foreignTask = await object(a, "POST", projects + "/" + elsewhere.id + "/tasks", { name: "空间外任务" }, 201);
  await request(a, "PATCH", decision, { decision: "confirmed", taskId: foreignTask.id, taskVersion: foreignTask.version }, 409);
  await request(a, "PATCH", decision, { decision: "confirmed", taskId: before.id, taskVersion: before.version + 1 }, 409);
  const link = { decision: "confirmed", taskId: before.id, taskVersion: before.version };
  await request(a, "PATCH", decision, { decision: "deferred", taskId: null, taskVersion: null }, 200);
  await request(a, "PATCH", decision, link, 200);
  await request(a, "PATCH", decision, link, 200);
  await restart();
  const stored = await object(a, "GET", api + query);
  assert.equal(stored.items[0].history.length, 2);
  assert.equal(stored.items[0].decision.taskId, before.id);
  assert.equal(stored.items[0].decision.taskName, before.name);
  assert.deepEqual(await object(a, "GET", taskUrl), before);
  await request(a, "POST", api + query, { action: "revoke" }, 200);
  assert.equal((await object(a, "GET", api + query)).config.enabled, false);
  console.log("PASS AI 关闭到组织授权、原文限定出站模拟、任务候选/版本校验、人工确认与暂缓回读");
  return { itemId: item.id, decision, task: before };
}

export async function verifyReportEditions({ request, object, a, b, legacy, restart }, { workspace, editor }, { reportId, week }, { decision, task }) {
  const endpoint = workspace + "/report-summaries?week=" + week;
  const department = endpoint + "&kind=department";
  const personal = endpoint + "&kind=manager";
  await object(a, "PATCH", workspace + "/reports/" + reportId + "?week=" + week, { decision: "accepted", note: "核对了来源" });
  await request(editor, "GET", personal, undefined, 403);
  await request(b, "GET", department, undefined, 404);
  const draft = await object(a, "GET", department);
  assert.deepEqual(draft.eligible.map((item) => item.id), [reportId]);
  assert.equal(draft.analysisSnapshot[0].taskId, task.id);
  const payload = { body: "团队已完成本周验收", sourceIds: [reportId], confirmationToken: draft.confirmationToken };
  await request(a, "POST", personal, payload, 400);
  const departmentV1 = await object(a, "POST", department, payload, 201);
  assert.equal(departmentV1.version, 1);
  const personalV1 = await object(a, "POST", personal, { ...payload, managerContribution: "本人组织验收并核对版本" }, 201);
  assert.equal(personalV1.version, 1);
  assert.equal(personalV1.managerContribution, "本人组织验收并核对版本");
  assert.deepEqual((await object(legacy, "GET", personal)).items, []);
  assert.equal((await object(legacy, "GET", department)).items[0].id, departmentV1.id);
  await request(a, "PATCH", decision, { decision: "deferred", taskId: null, taskVersion: null }, 200);
  await request(a, "POST", department, payload, 409);
  const refreshed = await object(a, "GET", department);
  const second = await object(a, "POST", department, { ...payload, confirmationToken: refreshed.confirmationToken }, 201);
  assert.equal(second.version, 2);
  assert.equal(second.analysisSnapshot[0].decision, "deferred");
  await restart();
  const historical = (await object(a, "GET", department)).items[1];
  assert.deepEqual(historical, departmentV1);
  assert.equal(historical.analysisSnapshot[0].taskName, task.name);
  assert.equal(historical.analysisSnapshot[0].evidence, "空间编辑成员的原文");
  assert.deepEqual((await object(a, "GET", personal)).items[0], personalV1);
  console.log("PASS 部门/个人周报分别编号、负责人私有权限、固定原文和人工决定及重启回读");
}
