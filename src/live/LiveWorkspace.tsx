"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import "./live.css";
import { Members } from "./Members";
import { WeeklyPlan } from "./WeeklyPlan";
import { TaskDeliveries } from "./TaskDeliveries";
import { WeeklyReports } from "./WeeklyReports";
import { Dashboard, type SpaceLink } from "./Dashboard";
import { AiProfiles } from "./AiProfiles";
import { JoinApprovals } from "./JoinApprovals";
import { request, errorText, type Failure } from "./api";

type Org = { id: string; name: string; role: "admin" | "member" };
type Session = {
  user: { id: string; email: string; name: string };
  organizations: Org[];
};
type Row = {
  id: string;
  name: string;
  description: string;
  version: number;
  access?: "admin" | "editor" | "viewer";
  stage?: string;
  status?: string;
  dueOn?: string;
};
type Level = "workspace" | "project" | "task" | "milestone";

const labels: Record<Level, string> = {
  workspace: "工作空间",
  project: "项目",
  task: "任务",
  milestone: "里程碑",
};
const stages = ["待立项", "开发", "测试", "已完成"];
const statuses = ["待开始", "进行中", "已完成"];

export default function LiveWorkspace({ version }: { version: string }) {
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [orgId, setOrgId] = useState("");
  const [workspace, setWorkspace] = useState<SpaceLink | null>(null);
  const [project, setProject] = useState<Row | null>(null);
  const [level, setLevel] = useState<Level>("workspace");
  const [panel, setPanel] = useState<"members" | "plan" | "reports" | "dashboard" | "ai-settings" | null>(
    null,
  );
  const [dueOn, setDueOn] = useState("");
  const [items, setItems] = useState<Row[]>([]);
  const [detail, setDetail] = useState<Row | null>(null);
  const [form, setForm] = useState<"new" | "edit" | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [stateValue, setStateValue] = useState("");
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [dark, setDark] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [memberTab, setMemberTab] = useState<"roster" | "approval">("roster");
  const openNav = useRef<HTMLButtonElement>(null);
  const closeNav = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const epoch = useRef(0);
  const invalidate = () => {
    epoch.current += 1;
  };
  const resetView = () => {
    setDetail(null);
    setForm(null);
    setDeleting(null);
    setError("");
    setNotice("");
  };
  const canWrite =
    level === "workspace"
      ? session?.organizations.find((org) => org.id === orgId)?.role === "admin"
      : workspace?.access === "admin" || workspace?.access === "editor";
  const base = orgId ? `/api/orgs/${encodeURIComponent(orgId)}` : "";
  const workspaceUrl = workspace ? `${base}/workspaces/${workspace.id}` : "";
  const projectUrl = project ? `${workspaceUrl}/projects/${project.id}` : "";
  const collection = !base
    ? ""
    : level === "workspace"
      ? base + "/workspaces"
      : level === "project"
        ? workspaceUrl + "/projects"
        : projectUrl + (level === "task" ? "/tasks" : "/milestones");
  const applySession = (result: Session) => {
    setSession(result);
    setPanel(null);
    setOrgId(result.organizations[0]?.id ?? "");
    setWorkspace(null);
    setProject(null);
    setLevel("workspace");
    resetView();
  };

  useEffect(() => {
    if (!drawerOpen) return;
    const media = window.matchMedia("(max-width: 800px)");
    const close = () => { setDrawerOpen(false); requestAnimationFrame(() => openNav.current?.focus()); };
    const onResize = () => { if (!media.matches) setDrawerOpen(false); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (event.key !== "Tab") return;
      const focusable = navigation.current?.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), select:not(:disabled)");
      if (!focusable?.length) return;
      const first = focusable.item(0);
      const last = focusable.item(focusable.length - 1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    closeNav.current?.focus();
    media.addEventListener("change", onResize);
    document.addEventListener("keydown", onKey);
    return () => { media.removeEventListener("change", onResize); document.removeEventListener("keydown", onKey); };
  }, [drawerOpen]);
  function closeDrawer() {
    if (!drawerOpen) return;
    setDrawerOpen(false);
    requestAnimationFrame(() => openNav.current?.focus());
  }
  useEffect(() => {
    let active = true;
    request<Session>("/api/session")
      .then((result) => {
        if (active) applySession(result);
      })
      .catch((e: Failure) => {
        if (active && e.status !== 401) handleError(e);
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!session || !collection) {
      setItems([]);
      return;
    }
    const token = ++epoch.current;
    setLoading(true);
    setError("");
    setItems([]);
    request<{ items: Row[] }>(collection)
      .then((result) => {
        if (token === epoch.current) setItems(result.items);
      })
      .catch((e: unknown) => {
        if (token === epoch.current) handleError(e);
      })
      .finally(() => {
        if (token === epoch.current) setLoading(false);
      });
    return () => {
      if (token === epoch.current) epoch.current++;
    };
  }, [session, collection, refresh]);
  function handleError(e: unknown) {
    if ((e as Failure).status === 401) {
      invalidate();
      setSession(null);
      setOrgId("");
      setPassword("");
      resetView();
      setError("登录已失效，请重新登录。");
    } else setError(errorText(e));
  }
  const reload = useCallback(() => {
    invalidate();
    resetView();
    setRefresh((n) => n + 1);
  }, []);
  async function login(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await request<Session>("/api/session", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      invalidate();
      applySession(result);
      setPassword("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    invalidate();
    const token = epoch.current;
    resetView();
    setLoading(false);
    setBusy(true);
    try {
      await request("/api/session", { method: "DELETE" });
      invalidate();
      setSession(null);
      setOrgId("");
      setWorkspace(null);
      setProject(null);
      setItems([]);
      resetView();
    } catch (e) {
      if (token === epoch.current) handleError(e);
    } finally {
      setBusy(false);
    }
  }
  function go(next: Level) {
    setPanel(null);
    if (next === level) {
      reload();
      return;
    }
    invalidate();
    resetView();
    setItems([]);
    if (next === "workspace") {
      setWorkspace(null);
      setProject(null);
    } else if (next === "project") setProject(null);
    setLevel(next);
  }
  function selectOrg(id: string) {
    setPanel(null);
    setMemberTab("roster");
    invalidate();
    resetView();
    setItems([]);
    setOrgId(id);
    setWorkspace(null);
    setProject(null);
    setLevel("workspace");
  }
  function openSpace(row: SpaceLink, destination: "project" | "plan" | "reports") {
    invalidate();
    resetView();
    setItems([]);
    setWorkspace(row);
    setProject(null);
    setLevel("project");
    setPanel(destination === "project" ? null : destination);
    setRefresh((value) => value + 1);
  }
  function enter(row: Row, destination: "task" | "milestone" = "task") {
    if (level === "task" || level === "milestone") {
      void openDetail(row);
      return;
    }
    if (level === "workspace") {
      openSpace(row, "project");
    } else if (level === "project") {
      invalidate();
      resetView();
      setItems([]);
      setProject(row);
      setLevel(destination);
    }
  }
  async function openDetail(row: Row, edit = false) {
    const token = ++epoch.current;
    setError("");
    setLoading(true);
    setForm(null);
    setDeleting(null);
    try {
      const result = await request<Row>(
        `${collection}/${encodeURIComponent(row.id)}`,
      );
      if (token !== epoch.current) return;
      setDetail(result);
      if (edit) startEdit(result);
    } catch (e) {
      if (token === epoch.current) handleError(e);
    } finally {
      if (token === epoch.current) setLoading(false);
    }
  }
  function startEdit(row: Row) {
    setDetail(row);
    setName(row.name);
    setDescription(row.description);
    setDueOn(row.dueOn ?? "");
    setStateValue(
      level === "project"
        ? (row.stage ?? stages[0])
        : (row.status ?? statuses[0]),
    );
    setForm("edit");
    setError("");
  }
  function startNew() {
    invalidate();
    setLoading(false);
    setDetail(null);
    setName("");
    setDescription("");
    setDueOn("");
    setStateValue(level === "project" ? stages[0] : statuses[0]);
    setForm("new");
    setError("");
    setNotice("");
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError("请输入名称。");
      return;
    }
    const token = epoch.current;
    setBusy(true);
    setError("");
    const data = {
      name: name.trim(),
      description,
      ...(level === "project"
        ? { stage: stateValue }
        : level === "task" || level === "milestone"
          ? { status: stateValue }
          : {}),
      ...(level === "milestone" ? { dueOn } : {}),
      ...(form === "edit" && detail ? { version: detail.version } : {}),
    };
    try {
      await request<Row>(
        form === "edit" && detail
          ? `${collection}/${encodeURIComponent(detail.id)}`
          : collection,
        {
          method: form === "edit" ? "PATCH" : "POST",
          body: JSON.stringify(data),
        },
      );
      if (token !== epoch.current) return;
      setForm(null);
      setDetail(null);
      setNotice("保存成功。");
      setRefresh((n) => n + 1);
    } catch (e) {
      if (token === epoch.current) handleError(e);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!deleting) return;
    const token = epoch.current;
    setBusy(true);
    setError("");
    try {
      await request(`${collection}/${encodeURIComponent(deleting.id)}`, {
        method: "DELETE",
        body: JSON.stringify({ version: deleting.version }),
      });
      if (token !== epoch.current) return;
      setDeleting(null);
      setDetail(null);
      setNotice("删除成功。");
      setRefresh((n) => n + 1);
    } catch (e) {
      if (token === epoch.current) handleError(e);
    } finally {
      setBusy(false);
    }
  }
  if (checking)
    return (
      <main className="live-login">
        <p role="status">正在检查登录状态…</p>
      </main>
    );
  if (!session)
    return (
      <main className="live-login">
        <section className="live-login-card">
          <div className="live-mark">D</div>
          <p className="live-eyebrow">DeptFlow · 部门工作台</p>
          <h1>登录工作空间</h1>
          <p className="live-muted">使用组织管理员提供的账号登录。</p>
          {error && (
            <div className="live-error" role="alert">
              {error}
            </div>
          )}
          <form onSubmit={login} className="live-form">
            <label>
              邮箱
              <input
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </label>
            <label>
              密码
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </label>
            <button className="live-button live-primary" disabled={busy}>
              {busy ? "登录中…" : "登录"}
            </button>
          </form>
          <div className="live-actions"><a href="/join">申请加入组织</a><a href="/demo">查看示例工作台</a></div>
        </section>
      </main>
    );
  return (
    <div className={`live-shell ${dark ? "live-dark" : ""}`}>
      {drawerOpen && <div className="live-drawer-backdrop" aria-hidden="true" onClick={closeDrawer} />}
      <aside ref={navigation} id="live-navigation" className={`live-sidebar${drawerOpen ? " live-sidebar-open" : ""}`}
        role={drawerOpen ? "dialog" : undefined} aria-label={drawerOpen ? "工作台导航" : undefined} aria-modal={drawerOpen || undefined}>
        <div className="live-brand">
          <span className="live-mark">D</span> DeptFlow
        </div>
        <button ref={closeNav} type="button" className="live-button live-drawer-close" onClick={closeDrawer}>关闭导航</button>
        <div className="live-org">
          <label htmlFor="live-org">当前组织</label>
          <select
            id="live-org"
            value={orgId}
            onChange={(e) => { selectOrg(e.target.value); closeDrawer(); }}
          >
            <option value="" disabled>
              选择组织
            </option>
            {session.organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </select>
        </div>
        <p className="live-nav-label">工作空间</p>
        <nav aria-label="层级导航" onClick={(event) => { if ((event.target as HTMLElement).closest("button:not(:disabled)")) closeDrawer(); }}>
          <button
            className={panel === "dashboard" ? "active" : ""}
            disabled={!orgId}
            onClick={() => setPanel("dashboard")}
          >
            驾驶舱
          </button>
          <button
            className={!panel && level === "workspace" ? "active" : ""}
            onClick={() => go("workspace")}
          >
            工作空间
          </button>
          <button
            className={!panel && level === "project" ? "active" : ""}
            disabled={!workspace}
            onClick={() => go("project")}
          >
            项目
          </button>
          <button
            className={!panel && level === "task" ? "active" : ""}
            disabled={!project}
            onClick={() => go("task")}
          >
            任务
          </button>
          <button
            className={!panel && level === "milestone" ? "active" : ""}
            disabled={!project}
            onClick={() => go("milestone")}
          >
            里程碑
          </button>
          <button
            className={panel === "plan" ? "active" : ""}
            disabled={!workspace}
            onClick={() => setPanel("plan")}
          >
            周计划
          </button>
          <button
            className={panel === "reports" ? "active" : ""}
            disabled={!workspace}
            onClick={() => setPanel("reports")}
          >
            周报
          </button>
          {session.organizations.find((org) => org.id === orgId)?.role ===
            "admin" && (
            <>
              <button
                className={panel === "members" ? "active" : ""}
                onClick={() => setPanel("members")}
              >
                成员管理
              </button>
              <button
                className={panel === "ai-settings" ? "active" : ""}
                onClick={() => setPanel("ai-settings")}
              >
                AI 配置
              </button>
            </>
          )}
        </nav>
        <div className="live-sidebar-foot">
          <a href="/demo">查看示例工作台 →</a>
          <span>{session.user.name}</span>
          <span className="live-build-version">v{version}</span>
          <button onClick={() => { closeDrawer(); void logout(); }} disabled={busy}>
            退出
          </button>
        </div>
      </aside>
      <main className="live-main" inert={drawerOpen || undefined}>
        <header className="live-top">
          <div className="live-top-context">
            <button type="button" className="live-button live-drawer-toggle" ref={openNav} onClick={() => setDrawerOpen(true)} aria-controls="live-navigation" aria-expanded={drawerOpen}>打开导航</button>
            <div>
            {session.organizations.find((org) => org.id === orgId)?.name ??
              "未选择组织"}{" "}
            {workspace && ` / ${workspace.name}`}{" "}
            {project && ` / ${project.name}`}
            </div>
          </div>
          <button className="live-button" onClick={() => setDark(!dark)}>
            {dark ? "浅色主题" : "深色主题"}
          </button>
        </header>
        <div className="live-content">
          {panel === "members" ? (
            <>
              <div className="live-actions live-section" aria-label="成员管理视图">
                <button className={`live-button${memberTab === "roster" ? " live-primary" : ""}`} aria-pressed={memberTab === "roster"} onClick={() => setMemberTab("roster")}>组织成员</button>
                <button className={`live-button${memberTab === "approval" ? " live-primary" : ""}`} aria-pressed={memberTab === "approval"} onClick={() => setMemberTab("approval")}>加入审批</button>
              </div>
              {memberTab === "roster" ? <Members key={base} base={base} /> : <><h1>成员管理</h1><JoinApprovals key={base} base={base} /></>}
            </>
          ) : panel === "ai-settings" ? (
            <AiProfiles key={base} base={base} hasWorkspace={Boolean(workspace)} openReports={() => setPanel(workspace ? "reports" : "dashboard")} />
          ) : panel === "dashboard" ? (
            <Dashboard key={base} base={base} openSpace={openSpace} />
          ) : panel === "plan" && workspace ? (
            <WeeklyPlan
              key={workspaceUrl}
              workspaceUrl={workspaceUrl}
              name={workspace.name}
            />
          ) : panel === "reports" && workspace ? (
            <WeeklyReports key={workspaceUrl} workspaceUrl={workspaceUrl} name={workspace.name} />
          ) : (
            <>
              <div className="live-heading">
                <div>
                  <p className="live-eyebrow">工作空间 / {labels[level]}</p>
                  <h1>{labels[level]}</h1>
                  <p className="live-muted">
                    {level === "workspace"
                      ? "管理组织中的工作空间"
                      : level === "project"
                        ? `管理 ${workspace?.name} 的项目`
                        : `管理 ${project?.name} 的${labels[level]}`}
                  </p>
                </div>
                <div className="live-actions">
                  {level !== "workspace" && (
                    <button
                      className="live-button"
                      onClick={() =>
                        go(
                          level === "task" || level === "milestone"
                            ? "project"
                            : "workspace",
                        )
                      }
                    >
                      返回上一级
                    </button>
                  )}
                  {orgId && canWrite && (
                    <button
                      className="live-button live-primary"
                      onClick={startNew}
                    >
                      新建{labels[level]}
                    </button>
                  )}
                </div>
              </div>
              {notice && (
                <div className="live-notice" role="status">
                  {notice}
                </div>
              )}
              {error && (
                <div className="live-error" role="alert">
                  {error}{" "}
                  <button className="live-link" onClick={reload}>
                    重新加载
                  </button>
                </div>
              )}
              {!orgId ? (
                <section className="live-panel">
                  <h2>暂无可用组织</h2>
                  <p>请联系管理员分配组织权限。</p>
                </section>
              ) : (
                <div className="live-grid">
                  <section className="live-panel">
                    <div className="live-panel-head">
                      <h2>{labels[level]}列表</h2>
                      <span className="live-muted">{items.length} 项</span>
                    </div>
                    {loading ? (
                      <p role="status">正在加载…</p>
                    ) : items.length === 0 ? (
                      <p className="live-muted">
                        暂无{labels[level]}
                        {canWrite
                          ? "，可使用右上角新建。"
                          : "，请联系有权限的成员创建。"}
                      </p>
                    ) : (
                      <div className="live-table-wrap live-record-list">
                        <table>
                          <thead>
                            <tr>
                              <th>名称</th>
                              <th>描述</th>
                              <th>
                                {level === "workspace"
                                  ? "权限"
                                  : level === "project"
                                    ? "阶段"
                                    : "状态"}
                              </th>
                              {level === "milestone" && <th>到期日期</th>}
                              <th>操作</th>
                            </tr>
                          </thead>
                          <tbody>
                            {items.map((row) => (
                              <tr key={row.id}>
                                <td>
                                  <button
                                    className="live-link"
                                    onClick={() => void openDetail(row)}
                                  >
                                    {row.name}
                                  </button>
                                </td>
                                <td className="live-record-description">{row.description || "—"}</td>
                                <td>
                                  <span className="live-badge">
                                    {row.access ??
                                      row.stage ??
                                      row.status ??
                                      "—"}
                                  </span>
                                </td>
                                {level === "milestone" && <td>{row.dueOn}</td>}
                                <td>
                                  <div className="live-actions">
                                    <button
                                      className="live-link"
                                      onClick={() => enter(row)}
                                    >
                                      {level === "task" || level === "milestone"
                                        ? "详情"
                                        : "进入"}
                                    </button>
                                    {level === "project" && (
                                      <button
                                        className="live-link"
                                        onClick={() => enter(row, "milestone")}
                                      >
                                        里程碑
                                      </button>
                                    )}
                                    {level === "workspace" && (
                                      <>
                                        <button className="live-link" onClick={() => openSpace(row, "plan")}>
                                          周计划
                                        </button>
                                        <button className="live-link" onClick={() => openSpace(row, "reports")}>
                                          周报
                                        </button>
                                      </>
                                    )}
                                    {canWrite && (
                                      <>
                                        <button
                                          className="live-link"
                                          onClick={() =>
                                            void openDetail(row, true)
                                          }
                                        >
                                          编辑
                                        </button>
                                        <button
                                          className="live-link live-danger"
                                          onClick={() => {
                                            invalidate();
                                            setLoading(false);
                                            setDeleting(row);
                                            setError("");
                                          }}
                                        >
                                          删除
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                  {(form || detail) && (
                    <section className="live-panel live-detail">
                      <div className="live-panel-head">
                        <h2>
                          {form === "new"
                            ? `新建${labels[level]}`
                            : form === "edit"
                              ? `编辑${labels[level]}`
                              : `${labels[level]}详情`}
                        </h2>
                        <button
                          className="live-link"
                          onClick={() => {
                            invalidate();
                            setLoading(false);
                            setDetail(null);
                            setForm(null);
                          }}
                        >
                          关闭
                        </button>
                      </div>
                      {form ? (
                        <form className="live-form" onSubmit={save}>
                          <label htmlFor="live-name">名称</label>
                          <input
                            id="live-name"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            required
                            maxLength={160}
                          />
                          <label htmlFor="live-description">描述</label>
                          <textarea
                            id="live-description"
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            maxLength={10000}
                          />
                          {level !== "workspace" && (
                            <>
                              <label htmlFor="live-state">
                                {level === "project" ? "阶段" : "状态"}
                              </label>
                              <select
                                id="live-state"
                                value={stateValue}
                                onChange={(e) => setStateValue(e.target.value)}
                              >
                                {(level === "project" ? stages : statuses).map(
                                  (value) => (
                                    <option key={value}>{value}</option>
                                  ),
                                )}
                              </select>
                            </>
                          )}
                          {level === "milestone" && (
                            <label>
                              到期日期
                              <input
                                type="date"
                                min="0001-01-01"
                                max="9999-12-31"
                                value={dueOn}
                                required
                                onChange={(event) =>
                                  setDueOn(event.target.value)
                                }
                              />
                            </label>
                          )}
                          <div className="live-actions">
                            <button
                              className="live-button live-primary"
                              disabled={busy}
                            >
                              保存
                            </button>
                            <button
                              className="live-button"
                              type="button"
                              onClick={() => {
                                invalidate();
                                setForm(null);
                              }}
                            >
                              取消
                            </button>
                          </div>
                        </form>
                      ) : (
                        detail && (
                          <>
                            <h3>{detail.name}</h3>
                            <p>{detail.description || "暂无描述"}</p>
                            <p className="live-muted">
                              {detail.access ??
                                detail.stage ??
                                detail.status ??
                                ""}
                              {detail.dueOn && ` · 到期 ${detail.dueOn}`}
                            </p>
                            {canWrite && (
                              <div className="live-actions">
                                <button
                                  className="live-button"
                                  onClick={() => startEdit(detail)}
                                >
                                  编辑
                                </button>
                                <button
                                  className="live-button"
                                  onClick={() => setDeleting(detail)}
                                >
                                  删除
                                </button>
                              </div>
                            )}
                            {level === "task" && (
                              <TaskDeliveries key={collection + "/" + detail.id} taskUrl={collection + "/" + detail.id} />
                            )}
                          </>
                        )
                      )}
                    </section>
                  )}
                </div>
              )}
              {deleting && (
                <div className="live-overlay">
                  <section
                    className="live-dialog"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="delete-title"
                  >
                    <h2 id="delete-title">确认删除{labels[level]}？</h2>
                    <p>将删除“{deleting.name}”。请确认后继续。</p>
                    <div className="live-actions">
                      <button
                        className="live-button"
                        onClick={() => setDeleting(null)}
                      >
                        取消
                      </button>
                      <button
                        className="live-button live-delete"
                        disabled={busy}
                        onClick={remove}
                      >
                        确认删除
                      </button>
                    </div>
                  </section>
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
