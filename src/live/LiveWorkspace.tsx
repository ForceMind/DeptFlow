"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import "./live.css";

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
};
type Level = "workspace" | "project" | "task";
type Failure = { status: number; message: string };
const labels: Record<Level, string> = {
  workspace: "工作空间",
  project: "项目",
  task: "任务",
};
const stages = ["待立项", "开发", "测试", "已完成"];
const statuses = ["待开始", "进行中", "已完成"];

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
    cache: "no-store",
  });
  if (!response.ok) {
    const data: { error?: string } = await response.json().catch(() => ({}));
    throw {
      status: response.status,
      message: data.error || `请求失败（${response.status}）`,
    } satisfies Failure;
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return text ? (JSON.parse(text) as T) : (undefined as T);
}
function errorText(error: unknown): string {
  const failure = error as Failure;
  if (failure.status === 403)
    return `没有权限执行此操作。${failure.message || ""} 请联系管理员或返回上一级。`;
  if (failure.status === 404)
    return `记录不存在或已被删除。${failure.message || ""} 请返回列表刷新。`;
  if (failure.status === 409)
    return `数据已发生变化。${failure.message || ""} 请重新加载后再操作。`;
  return failure.message || "网络请求失败，请检查连接后重试。";
}

export default function LiveWorkspace() {
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [orgId, setOrgId] = useState("");
  const [workspace, setWorkspace] = useState<Row | null>(null);
  const [project, setProject] = useState<Row | null>(null);
  const [level, setLevel] = useState<Level>("workspace");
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
  const collection = orgId
    ? `/api/orgs/${encodeURIComponent(orgId)}/workspaces${level !== "workspace" && workspace ? `/${encodeURIComponent(workspace.id)}/projects` : ""}${level === "task" && project ? `/${encodeURIComponent(project.id)}/tasks` : ""}`
    : "";
  const applySession = (result: Session) => {
    setSession(result);
    setOrgId(result.organizations[0]?.id ?? "");
    setWorkspace(null);
    setProject(null);
    setLevel("workspace");
    resetView();
  };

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
    invalidate();
    resetView();
    setItems([]);
    setOrgId(id);
    setWorkspace(null);
    setProject(null);
    setLevel("workspace");
  }
  function enter(row: Row) {
    if (level === "task") {
      void openDetail(row);
      return;
    }
    invalidate();
    resetView();
    setItems([]);
    if (level === "workspace") {
      setWorkspace(row);
      setProject(null);
      setLevel("project");
    } else if (level === "project") {
      setProject(row);
      setLevel("task");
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
        : level === "task"
          ? { status: stateValue }
          : {}),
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
          <a href="/demo">查看示例工作台</a>
        </section>
      </main>
    );
  return (
    <div className={`live-shell ${dark ? "live-dark" : ""}`}>
      <aside className="live-sidebar">
        <div className="live-brand">
          <span className="live-mark">D</span> DeptFlow
        </div>
        <div className="live-org">
          <label htmlFor="live-org">当前组织</label>
          <select
            id="live-org"
            value={orgId}
            onChange={(e) => selectOrg(e.target.value)}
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
        <nav aria-label="层级导航">
          <button
            className={level === "workspace" ? "active" : ""}
            onClick={() => go("workspace")}
          >
            工作空间
          </button>
          <button
            className={level === "project" ? "active" : ""}
            disabled={!workspace}
            onClick={() => go("project")}
          >
            项目
          </button>
          <button
            className={level === "task" ? "active" : ""}
            disabled={!project}
            onClick={() => go("task")}
          >
            任务
          </button>
        </nav>
        <div className="live-sidebar-foot">
          <a href="/demo">查看示例工作台 →</a>
          <span>{session.user.name}</span>
          <button onClick={logout} disabled={busy}>
            退出
          </button>
        </div>
      </aside>
      <main className="live-main">
        <header className="live-top">
          <div>
            {session.organizations.find((org) => org.id === orgId)?.name ??
              "未选择组织"}{" "}
            {workspace && ` / ${workspace.name}`}{" "}
            {project && ` / ${project.name}`}
          </div>
          <button className="live-button" onClick={() => setDark(!dark)}>
            {dark ? "浅色主题" : "深色主题"}
          </button>
        </header>
        <div className="live-content">
          <div className="live-heading">
            <div>
              <p className="live-eyebrow">工作空间 / {labels[level]}</p>
              <h1>{labels[level]}</h1>
              <p className="live-muted">
                {level === "workspace"
                  ? "管理组织中的工作空间"
                  : level === "project"
                    ? `管理 ${workspace?.name} 的项目`
                    : `管理 ${project?.name} 的任务`}
              </p>
            </div>
            <div className="live-actions">
              {level !== "workspace" && (
                <button
                  className="live-button"
                  onClick={() => go(level === "task" ? "project" : "workspace")}
                >
                  返回上一级
                </button>
              )}
              {orgId && canWrite && (
                <button className="live-button live-primary" onClick={startNew}>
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
                  <div className="live-table-wrap">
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
                            <td>{row.description || "—"}</td>
                            <td>
                              <span className="live-badge">
                                {row.access ?? row.stage ?? row.status ?? "—"}
                              </span>
                            </td>
                            <td>
                              <div className="live-actions">
                                <button
                                  className="live-link"
                                  onClick={() => enter(row)}
                                >
                                  {level === "task" ? "详情" : "进入"}
                                </button>
                                {canWrite && (
                                  <>
                                    <button
                                      className="live-link"
                                      onClick={() => void openDetail(row, true)}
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
                          {detail.access ?? detail.stage ?? detail.status ?? ""}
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
        </div>
      </main>
    </div>
  );
}
