// Exercise the real HTTP handlers against a freshly-created, disposable PostgreSQL database.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { verifyPlanAndDelivery, verifyReportAnalysis, verifyReportEditions, verifyReportImports, verifyReports } from "./verify-m2.mjs";
import { verifyAiSettings } from "./verify-ai-settings.mjs";
import { verifyOrganizationJoin } from "./verify-organization-join.mjs";

const adminUrl = process.env.M1_TEST_ADMIN_URL;
if (!adminUrl)
  throw new Error(
    "设置 M1_TEST_ADMIN_URL 指向允许创建临时验证库的 PostgreSQL 实例。",
  );
const name = "deptflow_verify_" + randomBytes(10).toString("hex");
const role = name + "_app";
const dbUrl = new URL(adminUrl);
dbUrl.pathname = "/" + name;
const admin = new pg.Client({ connectionString: adminUrl });
const portProbe = net.createServer();
portProbe.listen(0, "127.0.0.1");
await once(portProbe, "listening");
const port = portProbe.address().port;
await new Promise((resolve) => portProbe.close(resolve));
const origin = "http://127.0.0.1:" + port;
const env = {
  ...process.env,
  DATABASE_URL: dbUrl.href,
  MIGRATION_DATABASE_URL: dbUrl.href,
  APP_ORIGIN: origin,
  SESSION_ALLOW_INSECURE_LOOPBACK: "true",
  TRUST_HTTPS_PROXY: "false",
  DEPTFLOW_LOGIN_IP_HEADER: "none",
  NEXT_TELEMETRY_DISABLED: "1",
  DEPTFLOW_OPENAI_API_KEY: "deptflow-ci-fixture",
  DEPTFLOW_OPENAI_MODEL: "gpt-4.1-mini",
  DEPTFLOW_AI_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  NODE_OPTIONS: [process.env.NODE_OPTIONS, "--import=" + new URL("../e2e/fixtures/openai.mjs", import.meta.url).href]
    .filter(Boolean).join(" "),
};
let server,
  created = false,
  createdRole = false;
function script(file, args = [], extra = {}) {
  const result = spawnSync(process.execPath, [file, ...args], {
    env: { ...env, ...extra },
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  });
  assert.equal(result.status, 0, file + " failed: " + result.stderr);
  return result.stdout.trim();
}
async function start() {
  server = spawn(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    { env, stdio: "ignore", windowsHide: true },
  );
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error("测试服务启动失败");
    try {
      if ((await fetch(origin + "/api/session")).status === 401) return;
    } catch {}
    await delay(160);
  }
  throw new Error("等待测试服务超时");
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const finished = once(server, "exit");
  server.kill();
  await finished;
}
function account(operation, args, password) {
  return JSON.parse(
    script("scripts/account.mjs", [operation, ...args], {
      ACCOUNT_PASSWORD: password,
      DATABASE_URL: dbUrl.href,
    }),
  );
}
function actor(email) {
  return { email, password: randomBytes(20).toString("hex"), cookie: "" };
}
async function request(who, method, path, data, wanted, extra = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      ...(who?.cookie ? { Cookie: who.cookie } : {}),
      ...extra,
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const result = await response.text();
  assert.ok(
    [wanted].flat().includes(response.status),
    method +
      " " +
      path +
      " expected " +
      wanted +
      " got " +
      response.status +
      " " +
      result.slice(0, 200),
  );
  return { body: result ? JSON.parse(result) : null, response };
}
async function login(who) {
  const { body, response } = await request(
    null,
    "POST",
    "/api/session",
    { email: who.email, password: who.password },
    200,
  );
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /httponly/i);
  assert.match(cookie, /samesite=/i);
  who.cookie = cookie.split(";")[0];
  return body;
}
async function object(who, method, path, data, status = 200) {
  return (await request(who, method, path, data, status)).body;
}
const a = actor("alpha@example.test"),
  b = actor("beta@example.test"),
  loginLimited = actor("login-limited@example.test"),
  legacy = actor("legacy-editor@example.test"),
  viewer = actor("reader@example.test"),
  editor = actor("editor@example.test"),
  otherMember = actor("other@example.test");
await admin.connect();
try {
  await admin.query("CREATE DATABASE " + name);
  created = true;
  const owner = new pg.Client({ connectionString: dbUrl.href });
  await owner.connect();
  try {
    await owner.query(
      "CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    for (const file of [
      "001-identity.sql", "002-work.sql", "003-members-milestones.sql", "004-plans.sql",
      "005-plan-delivery-history.sql", "006-member-reports.sql",
    ]) {
      const sql = (
        await readFile(
          new URL("../db/migrations/" + file, import.meta.url),
          "utf8",
        )
      ).replaceAll("\r\n", "\n");
      await owner.query(sql);
      await owner.query(
        "INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)",
        [file, createHash("sha256").update(sql).digest("hex")],
      );
    }
  } finally {
    await owner.end();
  }
  const oa = account(
    "bootstrap",
    ["--email", a.email, "--name", "负责人甲", "--organization", "验证组织甲"],
    a.password,
  ).organizationId;
  const ob = account(
    "bootstrap",
    ["--email", b.email, "--name", "负责人乙", "--organization", "验证组织乙"],
    b.password,
  ).organizationId;
  account("member", ["--email", loginLimited.email, "--name", "登录窗口验证", "--organization", oa], loginLimited.password);
  const limitedKey = createHash("sha256").update(loginLimited.email).digest("hex");
  const oldOrg = account(
    "bootstrap",
    ["--email", legacy.email, "--name", "存量负责人", "--organization", "升级验证组织"],
    legacy.password,
  );
  const legacySpace = randomUUID(), legacyRevision = randomUUID(), legacySummary = randomUUID();
  const oldWeek = "2026-11-23";
  const oldScope = [oldOrg.organizationId, legacySpace, oldWeek];
  const fixture = new pg.Client({ connectionString: dbUrl.href });
  await fixture.connect();
  try {
    await fixture.query("INSERT INTO auth_login_limits(key,attempts) VALUES($1,11)", [limitedKey]);
    await fixture.query("INSERT INTO org_members(organization_id,user_id,role) VALUES($1,$2,'admin')", [oa, oldOrg.userId]);
    await fixture.query(`INSERT INTO workspaces(id,organization_id,name,created_by,updated_by)
      VALUES($1,$2,'既有工作空间',$3,$3)`, [legacySpace, oldOrg.organizationId, oldOrg.userId]);
    await fixture.query(`INSERT INTO report_revisions(id,organization_id,workspace_id,week_start,author_id,author_name,version,body)
      VALUES($4,$1,$2,$3,$5,'存量负责人',1,'存量周报原文')`, [...oldScope, legacyRevision, oldOrg.userId]);
    await fixture.query(`INSERT INTO report_reviews(report_id,organization_id,workspace_id,week_start,decision,note,reviewed_by)
      VALUES($4,$1,$2,$3,'accepted','',$5)`, [...oldScope, legacyRevision, oldOrg.userId]);
    await fixture.query(`INSERT INTO report_summaries(id,organization_id,workspace_id,week_start,version,body,created_by)
      VALUES($4,$1,$2,$3,1,'存量周汇总正文',$5)`, [...oldScope, legacySummary, oldOrg.userId]);
    await fixture.query(`INSERT INTO report_summary_sources(organization_id,workspace_id,week_start,summary_id,report_id)
      VALUES($1,$2,$3,$4,$5)`, [...oldScope, legacySummary, legacyRevision]);
  } finally {
    await fixture.end();
  }
  script("scripts/migrate.mjs");
  script("scripts/migrate.mjs");
  const runtimePassword = randomBytes(24).toString("hex");
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${runtimePassword}'`);
  createdRole = true;
  const privileges = new pg.Client({ connectionString: dbUrl.href });
  await privileges.connect();
  try {
    const grants = await readFile(
      new URL("../db/runtime-grants.sql", import.meta.url),
      "utf8",
    );
    await privileges.query(grants.replaceAll("deptflow_app", role));
  } finally {
    await privileges.end();
  }
  const runtime = new URL(dbUrl);
  runtime.username = role;
  runtime.password = runtimePassword;
  env.DATABASE_URL = runtime.href;
  await start();
  await login(legacy);
  const upgraded = "/api/orgs/" + oldOrg.organizationId + "/workspaces/" + legacySpace + "/report-summaries?week=" + oldWeek;
  const previous = (await object(legacy, "GET", upgraded)).items[0];
  assert.equal(previous.id, legacySummary);
  assert.equal(previous.kind, "department");
  assert.equal(previous.sources[0].body, "存量周报原文");
  assert.deepEqual((await object(legacy, "GET", upgraded + "&kind=manager")).items, []);
  console.log("PASS 0.4.0 存量汇总升级为部门周报，编号及原文来源保留");
  assert.equal((await login(a)).organizations[0].id, oa);
  assert.equal((await login(b)).organizations[0].id, ob);
  const wa = "/api/orgs/" + oa + "/workspaces",
    wb = "/api/orgs/" + ob + "/workspaces";
  await request(null, "GET", wa, undefined, 401);
  await request(
    null,
    "POST",
    "/api/session",
    { email: a.email, password: "deliberately-incorrect" },
    401,
  );
  await request(a, "POST", wa, { name: "无效来源" }, 403, {
    Origin: "https://unrelated.invalid",
  });
  const w = await object(
    a,
    "POST",
    wa,
    { name: "发布协作组", description: "首轮" },
    201,
  );
  const w2 = await object(b, "POST", wb, { name: "独立空间" }, 201);
  const wp = wa + "/" + w.id,
    projects = wp + "/projects",
    otherWs = wb + "/" + w2.id;
  assert.equal((await object(a, "GET", wp)).name, w.name);
  const wedit = await object(a, "PATCH", wp, {
    name: "研发协作组",
    description: "已更新",
    version: w.version,
  });
  const p = await object(
    a,
    "POST",
    projects,
    { name: "登录体验", description: "验证应用", stage: "开发" },
    201,
  );
  const pp = projects + "/" + p.id,
    tasks = pp + "/tasks";
  const t = await object(
    a,
    "POST",
    tasks,
    { name: "整理验收清单", description: "登录回读", status: "进行中" },
    201,
  );
  const tp = tasks + "/" + t.id;
  const pedit = await object(a, "PATCH", pp, {
    name: "登录体验 v2",
    description: "",
    version: p.version,
    stage: "测试",
  });
  const tedit = await object(a, "PATCH", tp, {
    name: "验收凭据",
    description: "独立复核",
    status: "已完成",
    version: t.version,
  });
  assert.equal((await object(a, "GET", projects)).items[0].id, p.id);
  assert.equal((await object(a, "GET", tasks)).items[0].status, "已完成");
  await request(a, "DELETE", wp, { version: wedit.version }, 409);
  await request(a, "DELETE", pp, { version: pedit.version }, 409);
  await request(
    a,
    "PATCH",
    tp,
    { name: "旧版本", description: "", version: t.version },
    409,
  );
  console.log("PASS 真实登录、三个层级创建/读/改、旧版本和非空父删除约束");
  for (const [who, role] of [
    [viewer, "viewer"],
    [editor, "editor"],
    [otherMember, "member"],
  ]) {
    account(
      "member",
      [
        "--organization",
        oa,
        "--email",
        who.email,
        "--name",
        role,
        "--role",
        role,
        ...(role === "member" ? [] : ["--workspace", w.id]),
      ],
      who.password,
    );
    await login(who);
  }
  assert.equal((await object(viewer, "GET", wa)).items.length, 1);
  assert.equal((await object(otherMember, "GET", wa)).items.length, 0);
  for (const path of [wp, pp, tp]) {
    await request(otherMember, "GET", path, undefined, 404);
    await request(b, "GET", path, undefined, 404);
    await request(
      b,
      "PATCH",
      path,
      { name: "无权", description: "", version: 1 },
      404,
    );
    await request(viewer, "DELETE", path, { version: 1 }, 403);
  }
  await request(viewer, "POST", tasks, { name: "只读写入" }, 403);
  await request(
    editor,
    "PATCH",
    wp,
    { name: "改空间", description: "", version: wedit.version },
    403,
  );
  assert.equal((await object(editor, "GET", tp)).id, t.id);
  const roster = "/api/orgs/" + oa + "/members";
  await request(viewer, "GET", roster, undefined, 403);
  await request(editor, "GET", roster, undefined, 403);
  await request(b, "GET", roster, undefined, 404);
  const staff = actor("staff@example.test");
  const createdStaff = await object(
    a,
    "POST",
    roster,
    {
      email: staff.email,
      name: "授权验证成员",
      password: staff.password,
    },
    201,
  );
  const accountPath = roster + "/" + createdStaff.id;
  const grant = (role, previousRole) => ({
    workspaceId: w.id,
    role,
    previousRole,
  });
  await request(
    a,
    "POST",
    roster,
    {
      email: b.email,
      name: "同邮箱",
      password: staff.password,
    },
    409,
  );
  await request(
    a,
    "DELETE",
    roster + "/" + (await object(a, "GET", "/api/session")).user.id,
    undefined,
    403,
  );
  await login(staff);
  await request(staff, "GET", wp, undefined, 404);
  await request(
    a,
    "PATCH",
    accountPath,
    { ...grant("editor", null), workspaceId: w2.id },
    404,
  );
  await request(a, "PATCH", accountPath, grant("viewer", null), 200);
  await request(staff, "GET", pp, undefined, 200);
  await request(staff, "POST", tasks, { name: "只读拒绝" }, 403);
  await request(a, "PATCH", accountPath, grant("editor", null), 409);
  await request(a, "PATCH", accountPath, grant("editor", "viewer"), 200);
  const milestones = pp + "/milestones";
  const ms = await object(
    staff,
    "POST",
    milestones,
    { name: "准入验收", dueOn: "2028-02-29" },
    201,
  );
  assert.equal(ms.dueOn, "2028-02-29");
  const mp = milestones + "/" + ms.id;
  assert.equal((await object(viewer, "GET", milestones)).items[0].id, ms.id);
  await request(b, "GET", mp, undefined, 404);
  await request(viewer, "DELETE", mp, { version: ms.version }, 403);
  await request(
    a,
    "POST",
    milestones,
    { name: "无效日期", dueOn: "2026-02-29" },
    400,
  );
  const mEdit = await object(editor, "PATCH", mp, {
    name: ms.name,
    description: "",
    dueOn: ms.dueOn,
    status: "已完成",
    version: ms.version,
  });
  await request(a, "DELETE", mp, { version: ms.version }, 409);
  const [revoked, racingWrite] = await Promise.all([
    request(a, "PATCH", accountPath, grant(null, "editor"), 200),
    request(
      staff,
      "POST",
      milestones,
      { name: "撤权并发", dueOn: "2028-02-29" },
      [201, 404],
    ),
  ]);
  assert.equal(revoked.body.role, null);
  await request(staff, "GET", milestones, undefined, 404);
  await request(
    staff,
    "POST",
    milestones,
    { name: "撤权后禁止", dueOn: "2028-02-29" },
    404,
  );
  if (racingWrite.response.status === 201)
    await request(
      a,
      "DELETE",
      milestones + "/" + racingWrite.body.id,
      { version: racingWrite.body.version },
      200,
    );
  await request(a, "DELETE", accountPath, undefined, 200);
  assert.equal(
    (await object(staff, "GET", "/api/session")).organizations.length,
    0,
  );
  assert.ok(
    !(await object(a, "GET", roster)).items.some(
      (item) => item.id === createdStaff.id,
    ),
  );
  await request(a, "DELETE", mp, { version: mEdit.version }, 200);
  console.log("PASS Web 成员管理、授权撤销、他组织邮箱与项目里程碑");
  const dash = "/api/orgs/" + oa + "/dashboard";
  const current = await object(a, "GET", dash);
  const weekSuffix = "?week=" + current.weekStart;
  const plans = wp + "/plans";
  const planInput = {
    taskId: t.id,
    plannedOn: current.weekStart,
    expectedDelivery: "验收计划初稿",
  };
  await request(viewer, "POST", plans + weekSuffix, planInput, 403);
  await request(otherMember, "GET", plans + weekSuffix, undefined, 404);
  await request(b, "GET", dash, undefined, 404);
  await request(b, "POST", otherWs + "/plans" + weekSuffix, planInput, 404);
  await request(a, "GET", plans + "?week=2028-02-29", undefined, 400);
  await request(
    editor,
    "POST",
    plans + weekSuffix,
    { ...planInput, plannedOn: "2020-02-29" },
    400,
  );
  const plan = await object(editor, "POST", plans + weekSuffix, planInput, 201);
  await request(editor, "POST", plans + weekSuffix, planInput, 409);
  const planPath = plans + "/" + plan.id + weekSuffix;
  const planUpdate = await object(editor, "PATCH", planPath, {
    plannedOn: plan.plannedOn,
    expectedDelivery: "验收计划已更新",
    version: plan.version,
  });
  assert.equal(
    (await object(viewer, "GET", plans + weekSuffix)).items[0].expectedDelivery,
    "验收计划已更新",
  );
  assert.deepEqual(
    (await object(viewer, "GET", plans + weekSuffix)).candidates,
    [],
  );
  await request(a, "DELETE", planPath, { version: plan.version }, 409);
  await request(
    viewer,
    "DELETE",
    planPath,
    { version: planUpdate.version },
    403,
  );
  await request(
    editor,
    "DELETE",
    tp,
    { version: (await object(a, "GET", tp)).version },
    409,
  );
  const candidate = await object(
    a,
    "POST",
    tasks,
    { name: "计划与任务删除并发" },
    201,
  );
  const candidatePath = tasks + "/" + candidate.id;
  const [removedTask, referencedTask] = await Promise.all([
    request(
      a,
      "DELETE",
      candidatePath,
      { version: candidate.version },
      [200, 409],
    ),
    request(
      editor,
      "POST",
      plans + weekSuffix,
      { ...planInput, taskId: candidate.id },
      [201, 404],
    ),
  ]);
  if (removedTask.response.status === 200) {
    assert.equal(referencedTask.response.status, 404);
  } else {
    assert.equal(referencedTask.response.status, 201);
    await request(
      editor,
      "DELETE",
      plans + "/" + referencedTask.body.id + weekSuffix,
      { version: referencedTask.body.version },
      200,
    );
    await request(
      a,
      "DELETE",
      candidatePath,
      { version: candidate.version },
      200,
    );
  }

  const hidden = await object(a, "POST", wa, { name: "仅管理员可见" }, 201);
  const hiddenPath = wa + "/" + hidden.id;
  const hiddenProject = await object(
    a,
    "POST",
    hiddenPath + "/projects",
    { name: "隐含计数" },
    201,
  );
  await request(a, "POST", hiddenPath + "/plans" + weekSuffix, planInput, 404);
  const late = await object(
    editor,
    "POST",
    milestones,
    { name: "测试逾期指标", dueOn: "2020-01-01" },
    201,
  );
  const due = await object(
    editor,
    "POST",
    milestones,
    { name: "测试临期指标", dueOn: current.today },
    201,
  );
  const visible = (await object(viewer, "GET", dash)).items;
  assert.deepEqual(
    visible.map(({ id }) => id),
    [w.id],
  );
  assert.equal(visible[0].projects, 1);
  assert.equal(visible[0].plannedTasks, 1);
  assert.equal(visible[0].overdueMilestones, 1);
  assert.equal(visible[0].dueMilestones, 1);
  assert.equal((await object(a, "GET", dash)).items.length, 2);
  assert.deepEqual((await object(otherMember, "GET", dash)).items, []);
  assert.deepEqual(
    (await object(b, "GET", "/api/orgs/" + ob + "/dashboard")).items.map(
      ({ id }) => id,
    ),
    [w2.id],
  );
  for (const milestone of [late, due])
    await request(
      a,
      "DELETE",
      milestones + "/" + milestone.id,
      { version: milestone.version },
      200,
    );
  await request(
    a,
    "DELETE",
    hiddenPath + "/projects/" + hiddenProject.id,
    { version: hiddenProject.version },
    200,
  );
  await request(a, "DELETE", hiddenPath, { version: hidden.version }, 200);
  console.log("PASS 周计划引用、只读权限、工作空间与组织隔离，驾驶舱统计权限");
  await request(a, "GET", otherWs, undefined, 404);
  await request(
    b,
    "POST",
    otherWs + "/projects/" + p.id + "/tasks",
    { name: "错误的父级" },
    404,
  );
  await request(
    a,
    "POST",
    tasks,
    { name: "非契约字段", organization_id: ob },
    400,
  );
  const transient = await object(
    a,
    "POST",
    projects,
    { name: "父子并发验证" },
    201,
  );
  const transientPath = projects + "/" + transient.id;
  const [parent, child] = await Promise.all([
    request(
      a,
      "DELETE",
      transientPath,
      { version: transient.version },
      [200, 409],
    ),
    request(
      editor,
      "POST",
      transientPath + "/tasks",
      { name: "子任务" },
      [201, 404],
    ),
  ]);
  if (parent.response.status === 200) assert.equal(child.response.status, 404);
  else {
    assert.equal(child.response.status, 201);
    await request(
      editor,
      "DELETE",
      transientPath + "/tasks/" + child.body.id,
      { version: child.body.version },
      200,
    );
    await request(
      a,
      "DELETE",
      transientPath,
      { version: transient.version },
      200,
    );
  }
  const edits = await Promise.all(
    ["并发甲", "并发乙"].map((name) =>
      request(
        editor,
        "PATCH",
        tp,
        { name, description: "并发测试", version: tedit.version },
        [200, 409],
      ),
    ),
  );
  assert.deepEqual(edits.map((x) => x.response.status).sort(), [200, 409]);
  console.log("PASS 两组织隔离、同组织未授权空间、只读与编辑角色、乐观锁");
  await stop();
  await start();
  assert.equal((await object(a, "GET", wp)).name, "研发协作组");
  assert.equal((await object(a, "GET", pp)).stage, "测试");
  const persisted = await object(a, "GET", tp);
  assert.equal(
    (await object(viewer, "GET", plans + weekSuffix)).items[0].id,
    plan.id,
  );
  assert.equal(
    (await object(viewer, "GET", plans + weekSuffix)).items[0].status,
    persisted.status,
  );
  const reopened = (await object(viewer, "GET", dash)).items[0];
  if (reopened.plannedTasks)
    assert.equal(
      reopened.donePlannedTasks,
      Number(persisted.status === "已完成"),
    );
  await request(
    editor,
    "DELETE",
    planPath,
    { version: planUpdate.version },
    200,
  );
  assert.match(persisted.name, /并发/);
  assert.equal(persisted.version, tedit.version + 1);
  const db = new pg.Client({ connectionString: dbUrl.href });
  await db.connect();
  try {
    await assert.rejects(
      db.query(
        "INSERT INTO tasks (id,organization_id,workspace_id,project_id,name,created_by,updated_by) VALUES ($1,$2,$3,$4,'db boundary',$5,$5)",
        [
          randomUUID(),
          ob,
          w2.id,
          p.id,
          (await object(b, "GET", "/api/session")).user.id,
        ],
      ),
      (e) => e.code === "23503",
    );
    assert.ok(
      Number(
        (
          await db.query(
            "SELECT count(*) FROM work_audit WHERE organization_id=$1",
            [oa],
          )
        ).rows[0].count,
      ) >= 7,
    );
  } finally {
    await db.end();
  }
  console.log("PASS 应用重启后 PostgreSQL 回读、数据库复合外键和写入审计");
  await request(
    editor,
    "DELETE",
    tp,
    { version: persisted.version },
    [200, 204],
  );
  await request(a, "GET", tp, undefined, 404);
  assert.equal((await object(a, "GET", tasks)).items.length, 0);
  await request(a, "DELETE", pp, { version: pedit.version }, [200, 204]);
  await request(a, "DELETE", wp, { version: wedit.version }, [200, 204]);
  assert.equal((await object(a, "GET", wa)).items.length, 0);
  assert.equal((await object(b, "GET", wb)).items.length, 1);
  const m2 = {
    request, object, account, actor, login, a, b, oa, legacy,
    restart: async () => { await stop(); await start(); },
  };
  const reportSpace = await verifyPlanAndDelivery(m2);
  await verifyReports(m2, reportSpace);
  const imported = await verifyReportImports(m2, reportSpace);
  const analysis = await verifyReportAnalysis(m2, reportSpace, imported);
  await verifyReportEditions(m2, reportSpace, imported, analysis);
  await verifyAiSettings(m2, reportSpace, imported, dbUrl.href);
  await verifyOrganizationJoin({ ...m2, ob, viewer }, dbUrl.href);
  console.log(script("--experimental-transform-types", ["scripts/verify-ops.mjs"]));
  console.log(script("scripts/verify-same-domain-ops.mjs"));
  account(
    "reset-password",
    ["--email", editor.email],
    randomBytes(20).toString("hex"),
  );
  await request(editor, "GET", "/api/session", undefined, 401);
  await request(a, "DELETE", "/api/session", undefined, [200, 204]);
  await request(a, "GET", "/api/session", undefined, 401);
  console.log("PASS 三级删除、列表回读和退出后旧会话撤销");

  const loginWindows = new pg.Client({ connectionString: dbUrl.href });
  await loginWindows.connect();
  try {
    const attempt = (password, status, headers, email = loginLimited.email) => request(null, "POST", "/api/session",
      { email, password }, status, headers);
    const defaultKey = "0".repeat(64);
    await attempt(loginLimited.password, 429, { "CF-Connecting-IP": "192.0.2.20" });
    await loginWindows.query(`UPDATE auth_login_source_limits SET window_started_at=now()-interval '11 minutes'
      WHERE account_key=$1 AND source_key=$2`, [limitedKey, defaultKey]);
    await attempt("deliberately-incorrect", 401);
    for (let index = 0; index < 11; index++) await attempt(loginLimited.password, 200);
    await Promise.all([
      attempt("deliberately-incorrect", 401), attempt(loginLimited.password, 200),
      attempt(loginLimited.password, 200), attempt("deliberately-incorrect", 401),
    ]);
    const defaults = await loginWindows.query(`SELECT attempts FROM auth_login_source_limits
      WHERE account_key=$1 AND source_key=$2`, [limitedKey, defaultKey]);
    assert.deepEqual(defaults.rows, [{ attempts: 3 }]);

    await stop();
    const proxyOrigin = `https://127.0.0.1:${port}`;
    env.APP_ORIGIN = proxyOrigin;
    env.TRUST_HTTPS_PROXY = "true";
    env.DEPTFLOW_LOGIN_IP_HEADER = "cf-connecting-ip";
    await start();
    const proxy = { Origin: proxyOrigin, "X-Forwarded-Host": new URL(proxyOrigin).host, "X-Forwarded-Proto": "https" };
    const firstIp = "192.0.2.10";
    const firstKey = createHash("sha256").update(firstIp).digest("hex");
    const first = { ...proxy, "CF-Connecting-IP": firstIp };
    const second = { ...proxy, "CF-Connecting-IP": "192.0.2.20" };
    const thirdIp = "192.0.2.30";
    const third = { ...proxy, "CF-Connecting-IP": thirdIp };
    const thirdKey = createHash("sha256").update(thirdIp).digest("hex");
    await loginWindows.query("INSERT INTO auth_login_source_limits(account_key,source_key,attempts) VALUES($1,$2,8)", [limitedKey, firstKey]);
    const initial = await Promise.all(Array.from({ length: 4 }, () =>
      attempt("deliberately-incorrect", [401, 429], first)));
    assert.deepEqual(initial.map(({ response }) => response.status).sort(), [401, 401, 429, 429]);

    await attempt(loginLimited.password, 429, { ...first, "X-Forwarded-For": "192.0.2.20" });
    const missing = await attempt(loginLimited.password, 503, { ...proxy, "X-Forwarded-For": "192.0.2.20" });
    assert.equal(missing.body.code, "LOGIN_SOURCE_UNAVAILABLE");
    await attempt(loginLimited.password, 503, { ...proxy, "CF-Connecting-IP": "192.0.2.10, 192.0.2.20" });
    const allowed = await attempt(loginLimited.password, 200, second);
    assert.match(allowed.response.headers.get("set-cookie"), /; Secure/i);
    await attempt(loginLimited.password, 429, first);

    await loginWindows.query("INSERT INTO auth_login_source_limits(account_key,source_key,attempts) VALUES($1,$2,47)", [defaultKey, thirdKey]);
    for (const email of ["unrecognized-one@example.test", "unrecognized-two@example.test"]) {
      const unknown = await attempt("deliberately-incorrect", 401, third, email);
      assert.equal(unknown.body.error, "邮箱或密码不正确。");
    }
    await attempt(loginLimited.password, 200, third);
    const aggregate = await Promise.all(["three", "four", "five"].map((suffix) =>
      attempt("deliberately-incorrect", [401, 429], third, `unrecognized-${suffix}@example.test`)));
    assert.deepEqual(aggregate.map(({ response }) => response.status).sort(), [401, 429, 429]);
    await attempt(loginLimited.password, 429, third);
    await attempt(loginLimited.password, 200, second);

    const changed = randomBytes(20).toString("hex");
    account("reset-password", ["--email", loginLimited.email], changed);
    const cleared = await loginWindows.query("SELECT 1 FROM auth_login_source_limits WHERE account_key=$1", [limitedKey]);
    const legacyCleared = await loginWindows.query("SELECT 1 FROM auth_login_limits WHERE key=$1", [limitedKey]);
    assert.equal(cleared.rowCount, 0);
    assert.equal(legacyCleared.rowCount, 0);
    const remainingAggregate = await loginWindows.query(`SELECT source_key,attempts FROM auth_login_source_limits
      WHERE account_key=$1 AND source_key IN ($2,$3)`, [defaultKey, firstKey, thirdKey]);
    assert.deepEqual(Object.fromEntries(remainingAggregate.rows.map(({ source_key, attempts }) => [source_key, attempts])), {
      [firstKey]: 2, [thirdKey]: 50,
    });
    await request({ cookie: allowed.response.headers.get("set-cookie").split(";")[0] }, "GET", "/api/session", undefined, 401, proxy);
    await attempt(loginLimited.password, 401, first);
    await attempt(changed, 200, first);
  } finally {
    await loginWindows.end();
  }
  console.log("PASS 登录窗口升级、连续成功、并发结算、可信来源隔离及聚合限速、密码重置恢复");
} finally {
  await stop();
  try {
    if (created) await admin.query("DROP DATABASE " + name + " WITH (FORCE)");
    if (createdRole) await admin.query("DROP ROLE " + role);
  } finally {
    await admin.end();
  }
}
