import assert from "node:assert/strict";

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
  return { base, workspace, ws, week, editor, hidden };
}
