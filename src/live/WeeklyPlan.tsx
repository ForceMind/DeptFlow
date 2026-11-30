"use client";

import { useEffect, useState, type FormEvent } from "react";
import { addDays, mondayOf, todayInShanghai } from "../work-week";
import { errorText, request } from "./api";
import { PlanHistory } from "./PlanHistory";

type Entry = {
  id: string;
  taskId: string;
  taskName: string;
  projectName: string;
  status: string;
  plannedOn: string;
  expectedDelivery: string;
  version: number;
};
type Plan = {
  items: Entry[];
  candidates: { id: string; name: string; projectName: string }[];
  access: "admin" | "editor" | "viewer";
};

export function WeeklyPlan({
  workspaceUrl,
  name,
}: {
  workspaceUrl: string;
  name: string;
}) {
  const [week, setWeek] = useState(() => mondayOf(todayInShanghai()));
  const [data, setData] = useState<Plan>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<Entry>();
  const [removing, setRemoving] = useState<Entry>();
  const [form, setForm] = useState(false);
  const [revision, setRevision] = useState(0);
  const end = addDays(week, 6);
  const endpoint = (id?: string) =>
    `${workspaceUrl}/plans${id ? "/" + id : ""}?week=${week}`;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void request<Plan>(`${workspaceUrl}/plans?week=${week}`, {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setData(undefined);
          setError(errorText(failure));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [workspaceUrl, week, revision]);

  function changeWeek(value: string) {
    if (!value || value === week) return;
    setLoading(true);
    setData(undefined);
    setError("");
    setNotice("");
    setForm(false);
    setEditing(undefined);
    setRemoving(undefined);
    setWeek(value);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    await mutate(editing, editing ? "PATCH" : "POST", {
      ...fields,
      ...(editing ? { version: editing.version } : {}),
    });
  }

  async function mutate(item: Entry | undefined, method: string, body: object) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(endpoint(item?.id), { method, body: JSON.stringify(body) });
      setRemoving(undefined);
      setEditing(undefined);
      setForm(false);
      setNotice(method === "DELETE" ? "已从周计划移除。" : "周计划已保存。");
      setLoading(true);
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const canEdit = data && data.access !== "viewer";
  return (
    <>
      <div className="live-heading">
        <div>
          <h1>周计划</h1>
          <p className="live-muted">
            {name} · {week} 至 {end} · 上海时间
          </p>
        </div>
        <div className="live-actions">
          <button
            className="live-button"
            disabled={busy || publishing || week <= "0001-01-01"}
            onClick={() => changeWeek(addDays(week, -7))}
          >
            上一周
          </button>
          <button
            className="live-button"
            disabled={busy || publishing}
            onClick={() => changeWeek(mondayOf(todayInShanghai()))}
          >
            本周
          </button>
          <button
            className="live-button"
            disabled={busy || publishing || week >= "9999-12-20"}
            onClick={() => changeWeek(addDays(week, 7))}
          >
            下一周
          </button>
          {canEdit && (
            <button
              className="live-button live-primary"
              disabled={loading || busy || publishing || !data.candidates.length}
              onClick={() => {
                setEditing(undefined);
                setForm(true);
              }}
            >
              引用已有任务
            </button>
          )}
        </div>
      </div>
      {error && (
        <div className="live-error" role="alert">
          {error}{" "}
          <button
            className="live-link"
            disabled={busy || publishing}
            onClick={() => {
              setError("");
              setForm(false);
              setRemoving(undefined);
              setRevision((value) => value + 1);
            }}
          >
            刷新计划
          </button>
        </div>
      )}
      {notice && (
        <p className="live-notice" role="status">
          {notice}
        </p>
      )}
      <div className="live-grid live-section">
        <section className="live-panel">
          <h2>本周安排</h2>
          {loading ? (
            <p role="status">正在读取周计划…</p>
          ) : data?.items.length ? (
            <div className="live-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>任务</th>
                    <th>计划日期</th>
                    <th>预期交付</th>
                    <th>当前状态</th>
                    {canEdit && <th>操作</th>}
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((entry) => (
                    <tr key={entry.id}>
                      <td>
                        {entry.taskName}
                        <br />
                        <small>{entry.projectName}</small>
                      </td>
                      <td>{entry.plannedOn}</td>
                      <td>{entry.expectedDelivery || "—"}</td>
                      <td>
                        <span className="live-badge">{entry.status}</span>
                      </td>
                      {canEdit && (
                        <td>
                          <div className="live-actions">
                            <button
                              className="live-link"
                              disabled={busy || publishing}
                              onClick={() => {
                                setEditing(entry);
                                setForm(true);
                              }}
                            >
                              编辑
                            </button>
                            <button
                              className="live-link live-danger"
                              disabled={busy || publishing}
                              onClick={() => setRemoving(entry)}
                            >
                              移除
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            data && (
              <p className="live-muted">
                暂无计划。
                {canEdit &&
                  !data.candidates.length &&
                  "可先在当前空间的项目内创建任务。"}
              </p>
            )
          )}
        </section>
        {form && canEdit && (
          <section className="live-panel">
            <h2>{editing ? "编辑计划" : "引用任务"}</h2>
            <form
              className="live-form"
              key={editing?.id ?? "new"}
              onSubmit={save}
            >
              {editing ? (
                <p>{editing.taskName}</p>
              ) : (
                <label>
                  现有任务
                  <select name="taskId" defaultValue="" required>
                    <option value="">请选择任务</option>
                    {data.candidates.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.projectName} / {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                计划日期
                <input
                  type="date"
                  name="plannedOn"
                  min={week}
                  max={end}
                  required
                  defaultValue={editing?.plannedOn ?? week}
                />
              </label>
              <label>
                预期交付
                <textarea
                  name="expectedDelivery"
                  maxLength={10000}
                  defaultValue={editing?.expectedDelivery}
                />
              </label>
              <div className="live-actions">
                <button
                  className="live-button live-primary"
                  disabled={busy || publishing}
                >
                  保存计划
                </button>
                <button
                  className="live-button"
                  type="button"
                  disabled={busy || publishing}
                  onClick={() => setForm(false)}
                >
                  取消
                </button>
              </div>
            </form>
          </section>
        )}
      </div>
      <PlanHistory
        key={`${workspaceUrl}:${week}`}
        workspaceUrl={workspaceUrl}
        week={week}
        draftRevision={revision}
        draftBusy={busy || loading || form || !!removing}
        onBusyChange={setPublishing}
      />
      {removing && (
        <div className="live-overlay">
          <section
            className="live-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="remove-plan-title"
          >
            <h2 id="remove-plan-title">从周计划移除任务？</h2>
            <p>移除“{removing.taskName}”的本周安排，任务可在项目内继续维护。</p>
            <div className="live-actions">
              <button
                className="live-button"
                disabled={busy || publishing}
                onClick={() => setRemoving(undefined)}
              >
                取消
              </button>
              <button
                className="live-button live-delete"
                disabled={busy || publishing}
                onClick={() =>
                  void mutate(removing, "DELETE", { version: removing.version })
                }
              >
                确认移除
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
