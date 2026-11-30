"use client";

import { useEffect, useState, type FormEvent } from "react";
import { request, errorText } from "./api";

type GrantRole = "viewer" | "editor";
type Member = {
  id: string;
  name: string;
  email: string;
  role: "admin" | "member";
  grants: { workspaceId: string; role: GrantRole }[];
};
type Roster = { items: Member[]; workspaces: { id: string; name: string }[] };

export function Members({ base }: { base: string }) {
  const url = base + "/members";
  const [data, setData] = useState<Roster>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [memberId, setMemberId] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [role, setRole] = useState<GrantRole | "">("");
  const [removing, setRemoving] = useState<Member>();
  const selected = data?.items.find((item) => item.id === memberId);
  const prior =
    selected?.grants.find((grant) => grant.workspaceId === workspaceId)?.role ??
    null;

  async function refresh(signal?: AbortSignal) {
    setLoading(true);
    try {
      const result = await request<Roster>(url, { signal });
      if (!signal?.aborted) setData(result);
    } catch (failure) {
      if (!signal?.aborted) {
        setData(undefined);
        setError(errorText(failure));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [url]);

  async function mutate(
    path: string,
    init: RequestInit,
    success: string,
    onSuccess?: () => void,
  ) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request(url + path, init);
      onSuccess?.();
      setMessage(success);
      await refresh();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void mutate(
      "",
      {
        method: "POST",
        body: JSON.stringify(Object.fromEntries(fields)),
      },
      "成员已创建。",
      () => form.reset(),
    );
  }

  function grant(event: FormEvent) {
    event.preventDefault();
    if (!selected || !workspaceId) return;
    void mutate(
      "/" + selected.id,
      {
        method: "PATCH",
        body: JSON.stringify({
          workspaceId,
          role: role || null,
          previousRole: prior,
        }),
      },
      role ? "空间授权已保存。" : "空间授权已撤销。",
    );
  }

  return (
    <>
      <div className="live-heading">
        <h1>成员管理</h1>
        <button
          className="live-button"
          disabled={busy || loading}
          onClick={() => {
            setError("");
            void refresh();
          }}
        >
          刷新成员
        </button>
      </div>
      {error && (
        <p className="live-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="live-notice" role="status">
          {message}
        </p>
      )}
      {loading && <p role="status">正在读取成员…</p>}
      {data && (
        <>
          <section className="live-panel live-section">
            <h2>组织成员</h2>
            <div className="live-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>成员</th>
                    <th>邮箱</th>
                    <th>权限</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((member) => (
                    <tr key={member.id}>
                      <td>{member.name}</td>
                      <td>{member.email}</td>
                      <td>
                        {member.role === "admin"
                          ? "组织管理员"
                          : member.grants.length
                            ? member.grants
                                .map(
                                  (item) =>
                                    `${data.workspaces.find((workspace) => workspace.id === item.workspaceId)?.name ?? "空间"} · ${item.role === "editor" ? "编辑" : "只读"}`,
                                )
                                .join("、")
                            : "无空间授权"}
                      </td>
                      <td>
                        {member.role === "member" && (
                          <button
                            type="button"
                            className="live-link live-danger"
                            disabled={busy || loading}
                            onClick={() => setRemoving(member)}
                          >
                            移出组织
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <div className="live-grid">
            <section className="live-panel">
              <h2>创建成员</h2>
              <form className="live-form" onSubmit={add}>
                <label>
                  成员姓名
                  <input name="name" required maxLength={120} />
                </label>
                <label>
                  成员邮箱
                  <input name="email" type="email" required maxLength={254} />
                </label>
                <label>
                  初始口令
                  <input
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    required
                  />
                </label>
                <button
                  className="live-button live-primary"
                  disabled={busy || loading}
                >
                  创建成员
                </button>
              </form>
            </section>
            <section className="live-panel">
              <h2>工作空间授权</h2>
              <form className="live-form" onSubmit={grant}>
                <label htmlFor="grant-member">选择成员</label>
                <select
                  id="grant-member"
                  value={memberId}
                  required
                  onChange={(event) => {
                    const id = event.target.value;
                    setMemberId(id);
                    setRole(
                      data.items
                        .find((item) => item.id === id)
                        ?.grants.find(
                          (item) => item.workspaceId === workspaceId,
                        )?.role ?? "",
                    );
                  }}
                >
                  <option value="">请选择</option>
                  {data.items
                    .filter((member) => member.role === "member")
                    .map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name}（{member.email}）
                      </option>
                    ))}
                </select>
                <label htmlFor="grant-workspace">选择工作空间</label>
                <select
                  id="grant-workspace"
                  value={workspaceId}
                  required
                  onChange={(event) => {
                    const id = event.target.value;
                    setWorkspaceId(id);
                    setRole(
                      selected?.grants.find((item) => item.workspaceId === id)
                        ?.role ?? "",
                    );
                  }}
                >
                  <option value="">请选择</option>
                  {data.workspaces.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.name}
                    </option>
                  ))}
                </select>
                <label htmlFor="grant-role">空间权限</label>
                <select
                  id="grant-role"
                  value={role}
                  onChange={(event) =>
                    setRole(event.target.value as GrantRole | "")
                  }
                >
                  <option value="">无授权</option>
                  <option value="viewer">只读</option>
                  <option value="editor">编辑</option>
                </select>
                <button
                  className="live-button live-primary"
                  disabled={
                    busy ||
                    loading ||
                    !selected ||
                    !workspaceId ||
                    (role || null) === prior
                  }
                >
                  保存授权
                </button>
              </form>
            </section>
          </div>
        </>
      )}
      {removing && (
        <div className="live-overlay">
          <section
            className="live-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="remove-member-title"
          >
            <h2 id="remove-member-title">确认移出组织？</h2>
            <p>“{removing.name}”将失去本组织及其空间的访问权限。</p>
            <div className="live-actions">
              <button
                className="live-button"
                disabled={busy}
                onClick={() => setRemoving(undefined)}
              >
                取消
              </button>
              <button
                className="live-button live-delete"
                disabled={busy}
                onClick={() =>
                  void mutate(
                    "/" + removing.id,
                    { method: "DELETE" },
                    "成员已移出。",
                    () => {
                      if (memberId === removing.id) {
                        setMemberId("");
                        setRole("");
                      }
                      setRemoving(undefined);
                    },
                  )
                }
              >
                确认移出
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
