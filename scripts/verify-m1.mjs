// Exercise the real HTTP handlers against a freshly-created, disposable PostgreSQL database.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";

const adminUrl = process.env.M1_TEST_ADMIN_URL;
if (!adminUrl)
  throw new Error(
    "设置 M1_TEST_ADMIN_URL 指向允许创建临时验证库的 PostgreSQL 实例。",
  );
const name = "deptflow_verify_" + randomBytes(10).toString("hex");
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
  NEXT_TELEMETRY_DISABLED: "1",
};
let server,
  created = false;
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
  viewer = actor("reader@example.test"),
  editor = actor("editor@example.test"),
  otherMember = actor("other@example.test");
await admin.connect();
try {
  await admin.query("CREATE DATABASE " + name);
  created = true;
  script("scripts/migrate.mjs");
  script("scripts/migrate.mjs");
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
  await start();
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
  account(
    "reset-password",
    ["--email", editor.email],
    randomBytes(20).toString("hex"),
  );
  await request(editor, "GET", "/api/session", undefined, 401);
  await request(a, "DELETE", "/api/session", undefined, [200, 204]);
  await request(a, "GET", "/api/session", undefined, 401);
  console.log("PASS 三级删除、列表回读和退出后旧会话撤销");
} finally {
  await stop();
  try {
    if (created) await admin.query("DROP DATABASE " + name + " WITH (FORCE)");
  } finally {
    await admin.end();
  }
}
