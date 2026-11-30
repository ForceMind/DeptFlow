"use client";

import { useEffect, useState } from "react";
import {
  carryForward,
  changeTaskStatus,
  closeComparison,
  comparePlan,
  DEMO_NOW,
  PROJECT_NAMES,
  publishPlan,
  referenceTask,
  reviewDelivery,
  submitDelivery,
  updatePlanItem,
  WEEK,
  type PlanItem,
  type PlanningState,
  type Task,
  type TaskStatus,
} from "./model";
import "./planning.css";

export interface PlanningViewProps {
  state: PlanningState;
  onChange: (next: PlanningState) => void;
  focus?: string;
  navigate: (page: string, focus?: string) => void;
}
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "操作未完成，请检查输入后重试";
const statusClass = (status: string) =>
  status.includes("阻塞") ||
  status.includes("未完成") ||
  status.includes("退回")
    ? "planning-danger"
    : status.includes("验收")
      ? "planning-accent"
      : "";
function confirmLeave(dirty: boolean) {
  return (
    !dirty ||
    window.confirm("有尚未保存的输入，离开将丢弃这些输入。确定离开吗？")
  );
}
function useUnsavedInput(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      const anchor =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (anchor && !confirmLeave(true)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", click, true);
    };
  }, [dirty]);
}

export function PlanningView({
  state,
  onChange,
  focus,
  navigate: go,
}: PlanningViewProps) {
  const [selected, setSelected] = useState("lobby");
  const [edits, setEdits] = useState<Record<string, PlanItem>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"current" | "history">("current");
  const [historyVersion, setHistoryVersion] = useState(1);
  const dirty = Object.keys(edits).length > 0;
  useUnsavedInput(dirty);
  const navigate = (page: string, target?: string) => {
    if (confirmLeave(dirty)) go(page, target);
  };
  const latest = state.snapshots.at(-1);
  const preview =
    state.comparison?.rows ??
    (latest ? comparePlan(state, latest.version) : []);
  useEffect(() => {
    if (focus && state.tasks.some((t) => t.id === focus)) setSelected(focus);
  }, [focus, state.tasks]);
  function run(action: () => PlanningState, success: string) {
    try {
      const next = action();
      onChange(next);
      setError("");
      setMessage(success);
    } catch (failure) {
      setError(errorMessage(failure));
      setMessage("");
    }
  }
  function withEdits() {
    return Object.values(edits).reduce(
      (current, item) => updatePlanItem(current, item.taskId, item),
      state,
    );
  }
  function edit(
    item: PlanItem,
    field: "expected" | "criteria" | "deadline",
    value: string,
  ) {
    setEdits((current) => ({
      ...current,
      [item.taskId]: { ...(current[item.taskId] ?? item), [field]: value },
    }));
  }
  function publish() {
    run(() => {
      const next = publishPlan(withEdits());
      setEdits({});
      return next;
    }, "已发布并冻结快照；后续交付不会改写发布时的任务状态。");
  }
  return (
    <div className="planning-page">
      <div className="page-head">
        <div>
          <p className="eyebrow">研发一部 / 第 48 周</p>
          <h1>周计划管理</h1>
          <p className="muted">
            11.23—11.29 · Asia/Shanghai ·{" "}
            {latest ? `已发布 v${latest.version}` : "草稿尚未发布"}
          </p>
        </div>
        <div className="actions">
          <button className="btn" onClick={() => navigate("tasks", "lobby")}>
            查看交付验收
          </button>
          <button
            className="btn primary"
            disabled={!!state.comparison}
            onClick={publish}
          >
            发布周计划{latest ? ` v${latest.version + 1}` : " v1"}
          </button>
        </div>
      </div>
      <p className="notice">
        示例数据 · 纯内存演示，刷新会重置。可编辑草稿与回放 11.23—11.29
        的交付；周期末核对是演示回放，不代表实时发生。
      </p>
      {error && (
        <p className="notice planning-danger" role="alert">
          {error}；输入已保留。
        </p>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      <div className="planning-tabs" role="group" aria-label="计划视图">
        <button
          className={`btn ${tab === "current" ? "primary" : ""}`}
          onClick={() => setTab("current")}
        >
          计划与实际
        </button>
        <button
          className={`btn ${tab === "history" ? "primary" : ""}`}
          onClick={() => setTab("history")}
        >
          历史快照（{state.snapshots.length}）
        </button>
      </div>
      {tab === "current" ? (
        <>
          <section
            className="panel planning-section"
            aria-labelledby="draft-heading"
          >
            <div className="planning-section-head">
              <div>
                <h2 id="draft-heading">本周交付承诺</h2>
                <p className="muted">
                  引用已有任务，不复制任务；草稿修改需保存或随发布一起保存。
                </p>
              </div>
              <span className="badge">{state.planItems.length} 项引用</span>
            </div>
            <div className="planning-reference">
              <label>
                <span id="plan-reference-label">选择已有任务</span>
                <select aria-labelledby="plan-reference-label"
                  value={selected}
                  onChange={(event) => setSelected(event.target.value)}
                >
                  {state.tasks.map((task) => (
                    <option key={task.id} value={task.id}>
                      {task.title} · {task.owner}
                      {state.planItems.some((i) => i.taskId === task.id)
                        ? " · 已引用"
                        : ""}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="btn"
                disabled={!!state.comparison}
                onClick={() =>
                  run(
                    () => referenceTask(state, selected),
                    "已引用原任务，负责人及验收标准已带入。",
                  )
                }
              >
                引用任务
              </button>
            </div>
            <div className="table-scroll">
              <table className="planning-table">
                <thead>
                  <tr>
                    <th>引用的已有任务</th>
                    <th>预期交付</th>
                    <th>计划截止</th>
                    <th>验收标准</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {state.planItems.map((item) => {
                    const task = state.tasks.find((t) => t.id === item.taskId)!;
                    const draft = edits[item.taskId] ?? item;
                    return (
                      <tr key={item.taskId} data-task-id={item.taskId}>
                        <td>
                          <strong>{task.title}</strong>
                          <small className="muted">
                            {task.owner} · {PROJECT_NAMES[task.projectId]}
                          </small>
                          <span className={`badge ${statusClass(task.status)}`}>
                            {task.status}
                          </span>
                        </td>
                        <td>
                          <input
                            aria-label={`${task.title}预期交付`}
                            disabled={!!state.comparison}
                            value={draft.expected}
                            onChange={(e) =>
                              edit(item, "expected", e.target.value)
                            }
                          />
                        </td>
                        <td>
                          <input
                            aria-label={`${task.title}计划截止日期`}
                            type="date"
                            min={WEEK.start}
                            max={WEEK.end}
                            disabled={!!state.comparison}
                            value={draft.deadline}
                            onChange={(e) =>
                              edit(item, "deadline", e.target.value)
                            }
                          />
                        </td>
                        <td>
                          <textarea
                            aria-label={`${task.title}验收标准`}
                            rows={2}
                            disabled={!!state.comparison}
                            value={draft.criteria}
                            onChange={(e) =>
                              edit(item, "criteria", e.target.value)
                            }
                          />
                        </td>
                        <td>
                          <button
                            className="btn"
                            onClick={() => navigate("tasks", task.id)}
                          >
                            查看交付
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!state.comparison && (
              <div className="planning-footer">
                <span className="muted">
                  {Object.keys(edits).length
                    ? "有未保存的草稿输入"
                    : "当前草稿已保存到演示内存"}
                </span>
                <button
                  className="btn"
                  onClick={() =>
                    run(() => {
                      const next = withEdits();
                      setEdits({});
                      return next;
                    }, "草稿已保存；发布后才生成历史快照。")
                  }
                >
                  保存计划草稿
                </button>
              </div>
            )}
          </section>
          <section
            className="panel planning-section"
            aria-labelledby="comparison-heading"
          >
            <div className="planning-section-head">
              <div>
                <h2 id="comparison-heading">计划与实际</h2>
                <p className="muted">
                  {state.comparison
                    ? `已冻结 v${state.comparison.planVersion} 的周期末结果`
                    : latest
                      ? `基于发布 v${latest.version} 和现有验收记录；截止 11.29 24:00`
                      : "发布计划后可对照承诺与实际凭据"}
                </p>
              </div>
              {latest && !state.comparison && (
                <button
                  className="btn"
                  onClick={() => {
                    if (Object.keys(edits).length) {
                      setError("请先保存并发布草稿变更，再冻结周期末对比");
                      return;
                    }
                    run(
                      () => closeComparison(state, reasons),
                      "周期末对比已冻结；后续验收不能抹去原周偏差。",
                    );
                  }}
                >
                  冻结周期末对比
                </button>
              )}
            </div>
            {!latest ? (
              <p className="muted">
                尚无发布版本。先引用大厅入口任务并发布 v1。
              </p>
            ) : (
              <div className="table-scroll">
                <table className="planning-table">
                  <thead>
                    <tr>
                      <th>发布时承诺</th>
                      <th>周期结果</th>
                      <th>实际凭据 / 未完成原因</th>
                      <th>后续操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((row) => (
                      <tr key={row.taskId}>
                        <td>
                          <strong>{row.title}</strong>
                          <small className="muted">
                            {row.deadline} · {row.expected}
                          </small>
                        </td>
                        <td>
                          <span className={`badge ${statusClass(row.result)}`}>
                            {row.result}
                          </span>
                        </td>
                        <td>
                          {row.result === "未完成" && !state.comparison ? (
                            <label>
                              未完成原因
                              <textarea
                                aria-label={`${row.title}未完成原因`}
                                rows={2}
                                placeholder={row.reason}
                                value={reasons[row.taskId] ?? ""}
                                onChange={(e) =>
                                  setReasons((current) => ({
                                    ...current,
                                    [row.taskId]: e.target.value,
                                  }))
                                }
                              />
                            </label>
                          ) : (
                            <>
                              <p>{row.evidence}</p>
                              {row.reason && (
                                <small className="muted">{row.reason}</small>
                              )}
                            </>
                          )}
                        </td>
                        <td>
                          {state.comparison && row.result === "未完成" ? (
                            <button
                              className="btn"
                              disabled={state.carryForwards.some(
                                (c) => c.taskId === row.taskId,
                              )}
                              onClick={() =>
                                run(
                                  () => carryForward(state, row.taskId),
                                  "下周已引用同一个任务，原周快照与未完成结果保留。",
                                )
                              }
                            >
                              {state.carryForwards.some(
                                (c) => c.taskId === row.taskId,
                              )
                                ? "已结转"
                                : "结转到下周"}
                            </button>
                          ) : (
                            <button
                              className="btn"
                              onClick={() => navigate("tasks", row.taskId)}
                            >
                              查看任务
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          {state.carryForwards.length > 0 && (
            <section className="panel planning-section">
              <h2>下周引用 · 11.30—12.06</h2>
              <p className="muted">
                本演示仅展示结转引用，不创建第二份任务。原周结果保持冻结。
              </p>
              {state.carryForwards.map((item) => (
                <div className="planning-history-row" key={item.taskId}>
                  <button
                    className="btn"
                    onClick={() => navigate("tasks", item.taskId)}
                  >
                    {state.tasks.find((t) => t.id === item.taskId)?.title}
                  </button>
                  <span>
                    来源 v{item.sourceVersion} · {item.reason}
                  </span>
                </div>
              ))}
            </section>
          )}
        </>
      ) : (
        <section className="panel planning-section">
          <div className="planning-section-head">
            <h2>不可变发布记录</h2>
            {state.snapshots.length > 0 && (
              <label>
                <span id="plan-version-label">快照版本</span>
                <select aria-labelledby="plan-version-label"
                  value={historyVersion}
                  onChange={(e) => setHistoryVersion(Number(e.target.value))}
                >
                  {state.snapshots.map((snapshot) => (
                    <option key={snapshot.version} value={snapshot.version}>
                      v{snapshot.version}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {!state.snapshots.length ? (
            <p className="muted">还没有快照。发布周计划后可回看当时状态。</p>
          ) : (
            state.snapshots
              .filter((s) => s.version === historyVersion)
              .map((snapshot) => (
                <div key={snapshot.version}>
                  <p className="muted">
                    发布回放时间 {snapshot.publishedAt} ·
                    负责人、日期和标准均为发布当时的值。
                  </p>
                  <div className="table-scroll">
                    <table className="planning-table">
                      <thead>
                        <tr>
                          <th>任务</th>
                          <th>负责人</th>
                          <th>发布时状态</th>
                          <th>截止日期</th>
                          <th>交付与标准</th>
                        </tr>
                      </thead>
                      <tbody>
                        {snapshot.items.map((item) => (
                          <tr key={item.taskId}>
                            <td>{item.title}</td>
                            <td>{item.owner}</td>
                            <td>{item.status}</td>
                            <td>{item.deadline}</td>
                            <td>
                              {item.expected}
                              <small>{item.criteria}</small>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))
          )}
        </section>
      )}
    </div>
  );
}

export function TasksView({
  state,
  onChange,
  focus,
  navigate,
}: PlanningViewProps) {
  const [selected, setSelected] = useState(focus ?? "lobby");
  const [project, setProject] = useState("all");
  const [owner, setOwner] = useState("all");
  const [taskDirty, setTaskDirty] = useState(false);
  useEffect(() => {
    if (focus) setSelected(focus);
  }, [focus]);
  const task = state.tasks.find((t) => t.id === selected);
  const filtered = state.tasks.filter(
    (t) =>
      (project === "all" || t.projectId === project) &&
      (owner === "all" || t.owner === owner),
  );
  const columns: TaskStatus[] = [
    "待开始",
    "进行中",
    "已阻塞",
    "审核中",
    "已验收",
  ];
  return (
    <div className="planning-page">
      <div className="page-head">
        <div>
          <p className="eyebrow">研发一部 / 团队协作</p>
          <h1>任务看板</h1>
          <p className="muted">
            第 48 周 · 提交与验收分开，交付成果保留实际归属
          </p>
        </div>
        <button
          className="btn"
          onClick={() => {
            if (confirmLeave(taskDirty)) navigate("planning");
          }}
        >
          返回周计划
        </button>
      </div>
      <p className="notice">
        示例数据 ·
        操作仅保留在本次页面会话。角色按钮用于体验流程，不代表真实身份验证或权限控制。
      </p>
      <div className="planning-filters">
        <label>
          <span id="task-project-filter-label">项目</span>
          <select aria-labelledby="task-project-filter-label" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="all">全部项目</option>
            {Object.entries(PROJECT_NAMES).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span id="task-member-filter-label">成员</span>
          <select aria-labelledby="task-member-filter-label" value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="all">全部成员</option>
            {[...new Set(state.tasks.map((t) => t.owner))].map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <span className="muted">
          共 {filtered.length} 项 · 点击任务查看凭据与状态操作
        </span>
      </div>
      {!filtered.length ? (
        <div className="panel planning-section">
          <h2>没有符合条件的任务</h2>
          <button
            className="btn"
            onClick={() => {
              setProject("all");
              setOwner("all");
            }}
          >
            清除筛选
          </button>
        </div>
      ) : (
        <div className="planning-board">
          {columns.map((status) => (
            <section
              className="planning-column"
              key={status}
              aria-label={status}
            >
              <h2>
                {status}
                <span className="muted">
                  {filtered.filter((t) => t.status === status).length}
                </span>
              </h2>
              {filtered
                .filter((t) => t.status === status)
                .map((t) => (
                  <button
                    key={t.id}
                    className={`planning-card ${selected === t.id ? "selected" : ""}`}
                    onClick={() => {
                      if (confirmLeave(taskDirty)) setSelected(t.id);
                    }}
                    aria-pressed={selected === t.id}
                  >
                    <small className="muted">
                      {PROJECT_NAMES[t.projectId]}
                    </small>
                    <strong>{t.title}</strong>
                    <span className={`badge ${statusClass(t.status)}`}>
                      {t.status}
                    </span>
                    <span>
                      {t.owner} · {t.hours}h · {t.deadline.slice(5)}
                    </span>
                    {t.blocker && (
                      <small className="planning-danger">{t.blocker}</small>
                    )}
                  </button>
                ))}
            </section>
          ))}
        </div>
      )}
      {task ? (
        <TaskDetail
          key={task.id}
          task={task}
          state={state}
          onChange={onChange}
          navigate={navigate}
          onDirty={setTaskDirty}
        />
      ) : (
        <p className="notice" role="alert">
          未找到该任务，请选择看板中的任务。
        </p>
      )}
    </div>
  );
}

function TaskDetail({
  task,
  state,
  onChange,
  navigate: go,
  onDirty,
}: PlanningViewProps & { task: Task; onDirty: (value: boolean) => void }) {
  const [evidence, setEvidence] = useState("");
  const [description, setDescription] = useState("");
  const [reason, setReason] = useState("");
  const [blocker, setBlocker] = useState(task.blocker ?? "");
  const [nextStatus, setNextStatus] = useState<"待开始" | "进行中" | "已阻塞">(
    "进行中",
  );
  const [checked, setChecked] = useState(false);
  const [date, setDate] = useState(DEMO_NOW.slice(0, 10));
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const dirty =
    task.status === "进行中"
      ? !!(evidence || description)
      : task.status === "审核中"
        ? !!reason
        : false;
  useUnsavedInput(dirty);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  const navigate = (page: string, target?: string) => {
    if (confirmLeave(dirty)) go(page, target);
  };
  const pending = state.submissions.find(
    (s) => s.taskId === task.id && s.status === "待验收",
  );
  const history = state.submissions.filter((s) => s.taskId === task.id);
  const frozen = state.snapshots
    .at(-1)
    ?.items.find((i) => i.taskId === task.id);
  const missing = task.dependencies.filter(
    (id) => state.tasks.find((t) => t.id === id)?.status !== "已验收",
  );
  function run(action: () => PlanningState, text: string) {
    try {
      onChange(action());
      setError("");
      setMessage(text);
      setChecked(false);
    } catch (failure) {
      setError(errorMessage(failure));
      setMessage("");
    }
  }
  const at = `${date}T16:00:00+08:00`;
  return (
    <section
      className="panel planning-section planning-detail"
      aria-labelledby="task-detail-title"
    >
      <div className="planning-section-head">
        <div>
          <p className="eyebrow">任务详情 · {PROJECT_NAMES[task.projectId]}</p>
          <h2 id="task-detail-title">{task.title}</h2>
          <p className="muted">
            {task.owner} · 预计 {task.hours} 小时 · 截止 {task.deadline}
          </p>
        </div>
        <span className={`badge ${statusClass(task.status)}`}>
          {task.status}
        </span>
      </div>
      <div className="planning-detail-grid">
        <div>
          <h3>验收条件</h3>
          <p>{frozen?.criteria ?? task.criteria}</p>
          <p className="muted">
            {frozen
              ? "对照最近发布计划的冻结标准"
              : "尚未发布到周计划；当前显示任务标准"}
          </p>
          {task.sourceNote && (
            <p className="muted">原文提交记录（示例）：{task.sourceNote}</p>
          )}
          {task.dependencies.length > 0 && (
            <p>
              前置依赖：
              {task.dependencies
                .map((id) => state.tasks.find((t) => t.id === id)?.title ?? id)
                .join("、")}
              <span className={missing.length ? "planning-danger" : "muted"}>
                {" "}
                · {missing.length ? "未验收，不能开始或提交" : "均已验收"}
              </span>
            </p>
          )}
          {task.blocker && (
            <p className="notice planning-danger">
              阻塞：{task.blocker}
              <button
                className="btn"
                onClick={() => navigate("risks", task.id)}
              >
                查看问题记录
              </button>
            </p>
          )}
        </div>
        <div className="planning-task-links">
          <button className="btn" onClick={() => navigate("planning", task.id)}>
            查看周计划与实际
          </button>
          <button className="btn" onClick={() => navigate("dashboard")}>
            回读驾驶舱
          </button>
        </div>
      </div>
      {error && (
        <p className="notice planning-danger" role="alert">
          {error}；输入已保留。
        </p>
      )}
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {!["审核中", "已验收", "已取消"].includes(task.status) && (
        <div className="planning-status-controls">
          <label>
            <span id="task-status-label">更改状态</span>
            <select aria-labelledby="task-status-label"
              value={nextStatus}
              onChange={(e) =>
                setNextStatus(e.target.value as typeof nextStatus)
              }
            >
              <option>待开始</option>
              <option>进行中</option>
              <option>已阻塞</option>
            </select>
          </label>
          {nextStatus === "已阻塞" && (
            <label>
              阻塞原因
              <input
                value={blocker}
                onChange={(e) => setBlocker(e.target.value)}
              />
            </label>
          )}
          <button
            className="btn"
            onClick={() =>
              run(
                () => changeTaskStatus(state, task.id, nextStatus, blocker),
                "任务状态已更新，其他页面可回读。",
              )
            }
          >
            保存任务状态
          </button>
        </div>
      )}
      {(task.status === "进行中" || task.status === "审核中") && (
        <label className="planning-date">
          演示记录日期
          <input
            type="date"
            aria-label="演示记录日期"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <small className="muted">
            固定案例回放日期，用于比较计划期限；不代表真实发生时间。
          </small>
        </label>
      )}
      {task.status === "进行中" && (
        <form
          className="planning-delivery-form"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => submitDelivery(state, task.id, evidence, description, at),
              "已提交交付，等待许知远人工验收；尚未计入已验收成果。",
            );
          }}
        >
          <h3>
            {history.some((s) => s.status === "已退回")
              ? "补交交付"
              : "成员提交交付"}
          </h3>
          <label>
            <span id="delivery-description-label">交付说明</span>
            <textarea aria-labelledby="delivery-description-label"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="说明实际完成了什么"
            />
          </label>
          <label>
            <span id="delivery-evidence-label">交付凭据</span>
            <textarea aria-labelledby="delivery-evidence-label"
              rows={2}
              value={evidence}
              onChange={(e) => setEvidence(e.target.value)}
              placeholder="填写可核对的示例记录名称、版本及验收内容，不上传真实资料"
            />
          </label>
          <p className="muted">
            演示只保存凭据文本，不提供真实附件上传或外部链接验证。
          </p>
          <button className="btn primary" type="submit">
            {history.some((s) => s.status === "已退回")
              ? "补交并重新提交"
              : "提交交付"}
          </button>
        </form>
      )}
      {pending && (
        <div className="planning-review">
          <h3>许知远 · 待人工验收</h3>
          <p>
            <strong>交付说明：</strong>
            {pending.description}
          </p>
          <p>
            <strong>提交凭据：</strong>
            {pending.evidence}
          </p>
          <label className="planning-checkbox">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />
            我已对照验收标准核对凭据
          </label>
          <label>
            <span id="review-reason-label">退回理由</span>
            <textarea aria-labelledby="review-reason-label"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="退回时必须说明缺少什么"
            />
          </label>
          <div className="actions">
            <button
              className="btn"
              onClick={() =>
                run(
                  () => reviewDelivery(state, pending.id, false, reason, at),
                  "已记录退回理由，任务恢复进行中，原提交版本保留。",
                )
              }
            >
              退回交付
            </button>
            <button
              className="btn primary"
              onClick={() => {
                if (!checked) {
                  setError("请先对照验收标准核对凭据并勾选确认");
                  return;
                }
                run(
                  () => reviewDelivery(state, pending.id, true, "", at),
                  `验收通过，交付归属${task.owner}，周计划和驾驶舱可回读。`,
                );
              }}
            >
              验收通过
            </button>
          </div>
        </div>
      )}
      <div className="planning-submissions">
        <h3>交付与审核记录 · {history.length} 个版本</h3>
        {!history.length ? (
          <p className="muted">尚无交付记录。提交凭据后才会产生审核版本。</p>
        ) : (
          [...history].reverse().map((submission, index) => (
            <article className="planning-submission" key={submission.id}>
              <div className="planning-section-head">
                <strong>
                  提交 v{history.length - index} · {task.owner}
                </strong>
                <span className={`badge ${statusClass(submission.status)}`}>
                  {submission.status}
                </span>
              </div>
              <p>{submission.description}</p>
              <p>凭据：{submission.evidence}</p>
              <small className="muted">
                提交时间 {submission.submittedAt}
                {submission.reviewer
                  ? ` · 审核人 ${submission.reviewer} · ${submission.reviewedAt}`
                  : ""}
              </small>
              {submission.reason && (
                <p className="planning-danger">退回理由：{submission.reason}</p>
              )}
            </article>
          ))
        )}
      </div>
    </section>
  );
}
