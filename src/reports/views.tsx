"use client";

import { useEffect, useRef, useState } from "react";
import {
  activeFindings,
  approveReport,
  deliveryFingerprint,
  editReport,
  exportApproved,
  generateReport,
  latestSources,
  parseBatch,
  reportKinds,
  reportMembers,
  reportTitles,
  reviewFinding,
  saveSources,
  setManagerEvidence,
  type Finding,
  type ReportDocument,
  type ReportKind,
  type ReportsState,
  type ReportTask,
} from "./model";
import "./report.css";

type Props = {
  state: ReportsState;
  onChange: (next: ReportsState) => void;
  tasks: ReportTask[];
  focus?: string;
  navigate: (page: string, focus?: string) => void;
  deliveries?: { taskId: string; evidence: string }[];
};
const decisionLabels = {
  pending: "待核对",
  confirmed: "已确认",
  deferred: "暂缓处理",
};
const projectNames: Record<string, string> = {
  center: "游戏中心",
  social: "社交游戏平台",
  infra: "游戏服务器基础设施",
};

function FindingCard({
  finding,
  tasks,
  onReview,
  navigate,
}: {
  finding: Finding;
  tasks: ReportTask[];
  onReview: (decision: Finding["decision"], taskId: string) => void;
  navigate: Props["navigate"];
}) {
  const [taskId, setTaskId] = useState(finding.taskId);
  const task = tasks.find((item) => item.id === taskId);
  return (
    <article className={`report-finding report-${finding.decision}`}>
      <div className="report-line">
        <strong>
          段落 {String(finding.paragraph).padStart(2, "0")} / {finding.kind}
        </strong>
        <span className="badge">{decisionLabels[finding.decision]}</span>
      </div>
      <p>{finding.text}</p>
      <label>
        建议关联已有任务
        <select
          aria-label={`段落 ${finding.paragraph} 关联任务`}
          value={taskId}
          onChange={(event) => setTaskId(event.target.value)}
        >
          <option value="">暂不关联任务</option>
          {tasks.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title} · {item.owner}
            </option>
          ))}
        </select>
      </label>
      {task && (
        <p className="muted">
          {projectNames[task.projectId]} · {task.owner}{" "}
          <button
            className="report-link"
            onClick={() => navigate("tasks", task.id)}
          >
            查看任务 ↗
          </button>
        </p>
      )}
      <p className="muted">
        匹配依据：本地关键词与成员匹配；原文未给出任务编号，仍需人工核实。确认只保存周报关联。
      </p>
      <div className="actions">
        <button className="btn" onClick={() => onReview("deferred", taskId)}>
          暂缓处理
        </button>
        <button
          className="btn primary"
          onClick={() => onReview("confirmed", taskId)}
        >
          确认{taskId ? "关联" : "提取项"}
        </button>
      </div>
    </article>
  );
}

function DocumentEditor({
  doc,
  kind,
  canApprove,
  onSave,
  onApprove,
  onDownload,
}: {
  doc: ReportDocument;
  kind: ReportKind;
  canApprove: boolean;
  onSave: (text: string) => void;
  onApprove: () => void;
  onDownload: (version: number) => void;
}) {
  const [content, setContent] = useState(doc.content);
  const [checked, setChecked] = useState(false);
  const [version, setVersion] = useState(
    String(doc.approved[doc.approved.length - 1]?.version ?? ""),
  );
  const dirty = content !== doc.content;
  return (
    <>
      <label className="report-editor-label">
        <span id="report-draft-content-label">{reportTitles[kind]} · 当前草稿 v{doc.version}</span>
        <textarea aria-labelledby="report-draft-content-label"
          className="report-editor"
          value={content}
          onChange={(event) => {
            setContent(event.target.value);
            setChecked(false);
          }}
        />
      </label>
      <div className="actions">
        <button
          className="btn"
          disabled={!dirty || !content.trim()}
          onClick={() => onSave(content)}
        >
          保存编辑
        </button>
        <span className="muted">{dirty ? "有未保存的编辑" : "草稿已保存"}</span>
      </div>
      <label className="report-check">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => setChecked(event.target.checked)}
        />
        我已核对来源、重大风险与报告接收范围，确认当前版本内容。
      </label>
      <div className="actions">
        <button
          className="btn primary"
          disabled={dirty || !checked || !content.trim() || !canApprove}
          onClick={onApprove}
        >
          人工审核当前版本
        </button>
        <span className="muted">
          每类报告单独审核，审核快照不会被后续编辑覆盖。
        </span>
      </div>
      <div className="report-export">
        <label>
          <span id="report-approved-version-label">已审核版本</span>
          <select aria-labelledby="report-approved-version-label"
            value={version}
            onChange={(event) => setVersion(event.target.value)}
          >
            <option value="">请选择已审核版本</option>
            {doc.approved.map((item) => (
              <option key={item.version} value={item.version}>
                v{item.version} · {item.reviewer}
              </option>
            ))}
          </select>
        </label>
        <button
          className="btn"
          disabled={!version}
          onClick={() => onDownload(Number(version))}
        >
          导出 Markdown
        </button>
      </div>
    </>
  );
}

export function ReportsView({
  state,
  onChange,
  tasks,
  focus,
  navigate,
  deliveries = [],
}: Props) {
  const intake = useRef<HTMLDetailsElement>(null);
  const sources = latestSources(state);
  const focusedSource = sources.find(
    (source) => source.member === focus || source.id === focus,
  );
  const [selectedMember, setSelectedMember] = useState(
    focusedSource?.member ?? sources[0]?.member ?? "江澈",
  );
  const [sourceVersion, setSourceVersion] = useState("latest");
  useEffect(() => {
    const member = reportMembers.find((name) => name === focus);
    if (member) {
      setSelectedMember(member);
      setSourceVersion("latest");
    }
  }, [focus]);
  const [mode, setMode] = useState<"single" | "batch">("single");
  const [inputMember, setInputMember] = useState("宋遥");
  const [input, setInput] = useState("");
  const [batchInput, setBatchInput] = useState(
    "## 宋遥\n本周进展：已完成限流配置第一轮压测，结果待验收。\n下周计划：补齐峰值流量场景。\n\n## 许知远\n阻塞与协调：待联系基础设施组核实联调环境开放时间。",
  );
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [kind, setKind] = useState<ReportKind>("department");
  const [managerEvidence, setEvidence] = useState(state.managerEvidence);
  const selected =
    sourceVersion === "latest"
      ? sources.find((source) => source.member === selectedMember)
      : state.sources.find((source) => source.id === sourceVersion);
  const findings = selected
    ? state.findings.filter((item) => item.sourceId === selected.id)
    : [];
  const latest =
    selected && sources.some((source) => source.id === selected.id);
  const pending = activeFindings(state).filter(
    (item) => item.decision !== "confirmed",
  ).length;
  const unreviewed = activeFindings(state).filter(
    (item) => item.decision === "pending",
  ).length;
  const doc = state.reports[kind];
  const run = (action: () => ReportsState, feedback: string) => {
    try {
      onChange(action());
      setError("");
      setMessage(feedback);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试。");
      setMessage("");
    }
  };
  const download = (version: number) => {
    try {
      const markdown = exportApproved(state, kind, version);
      const url = URL.createObjectURL(
        new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `DeptFlow-W48-${kind}-v${version}.md`;
      anchor.click();
      URL.revokeObjectURL(url);
      setMessage(`已导出${reportTitles[kind]}已审核 v${version}。`);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "导出失败，请重试。");
    }
  };
  return (
    <div className="reports-view">
      <header className="page-head">
        <div>
          <p className="eyebrow">2026 W48 · 11.23–11.29 · 示例数据</p>
          <h1>周报中心</h1>
          <p className="muted">
            从成员原文到可追溯的汇报，让每个结论都有依据。
          </p>
        </div>
        <button
          className="btn primary"
          onClick={() => {
            if (intake.current) {
              intake.current.open = true;
              intake.current.scrollIntoView({
                behavior: "smooth",
                block: "start",
              });
              intake.current.querySelector("select")?.focus();
            }
          }}
        >
          录入成员周报
        </button>
      </header>
      <div className="notice">
        本地规则提取演示 · 无外部 AI 调用 ·
        数据仅存当前页面内存，刷新将重置。人工核对不会修改项目阶段或任务状态。
      </div>
      <div className="report-steps" aria-label="周报处理流程">
        <span>
          01 原文录入 · {sources.length}/{reportMembers.length} 人
        </span>
        <span>02 人工核对 · 待处理 {pending} 项</span>
        <span>03 三类独立报告 · 人工审核后导出</span>
      </div>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="report-error" role="alert">
          {error}
        </p>
      )}
      <details className="panel report-intake" ref={intake}>
        <summary>
          成员周报录入{" "}
          <span className="muted">单人 / 批量 · 原文与版本保留</span>
        </summary>
        <div className="actions" aria-label="录入方式">
          <button
            className={`btn ${mode === "single" ? "primary" : ""}`}
            aria-pressed={mode === "single"}
            onClick={() => setMode("single")}
          >
            单人粘贴 / Markdown
          </button>
          <button
            className={`btn ${mode === "batch" ? "primary" : ""}`}
            aria-pressed={mode === "batch"}
            onClick={() => setMode("batch")}
          >
            批量录入
          </button>
        </div>
        {mode === "single" ? (
          <>
            <label>
              <span id="report-member-label">报告成员</span>
              <select aria-labelledby="report-member-label"
                value={inputMember}
                onChange={(event) => setInputMember(event.target.value)}
              >
                {reportMembers.map((member) => (
                  <option key={member}>{member}</option>
                ))}
              </select>
            </label>
            <label>
              <span id="report-source-label">成员原文（每个非空行为一段）</span>
              <textarea aria-labelledby="report-source-label"
                rows={5}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="本周交付：…&#10;阻塞与协调：…&#10;下周计划：…"
              />
            </label>
            <div className="actions">
              <button
                className="btn primary"
                onClick={() => {
                  try {
                    const next = saveSources(
                      state,
                      [{ member: inputMember, raw: input }],
                      tasks,
                    );
                    onChange(next);
                    setSelectedMember(inputMember);
                    setSourceVersion("latest");
                    setInput("");
                    setMessage("原文已保存为新版本，提取项待人工核对。");
                    setError("");
                  } catch (cause) {
                    setError(
                      cause instanceof Error ? cause.message : "录入失败。",
                    );
                  }
                }}
              >
                保存原文并提取
              </button>
              <button
                className="btn"
                disabled={
                  !sources.some((source) => source.member === inputMember)
                }
                onClick={() =>
                  setInput(
                    sources.find((source) => source.member === inputMember)
                      ?.raw ?? "",
                  )
                }
              >
                载入已有原文修订
              </button>
            </div>
          </>
        ) : (
          <>
            <label>
              <span id="report-batch-label">批量原文</span>
              <textarea aria-labelledby="report-batch-label"
                rows={9}
                value={batchInput}
                onChange={(event) => setBatchInput(event.target.value)}
              />
            </label>
            <p className="muted">
              每位成员以“##
              成员姓名”开头。整批校验通过后保存；当前预填内容为示例。
            </p>
            <button
              className="btn primary"
              onClick={() =>
                run(
                  () => saveSources(state, parseBatch(batchInput), tasks),
                  "本批原文已保存，各成员提取项待人工核对。",
                )
              }
            >
              保存整批并提取
            </button>
          </>
        )}
      </details>
      <section className="panel">
        <div className="report-line">
          <h2>成员提交与批次</h2>
          <span className="muted">
            共 {state.batch} 批 · 原文累计 {state.sources.length} 版
          </span>
        </div>
        <div className="report-members">
          {reportMembers.map((member) => {
            const source = sources.find((item) => item.member === member);
            return (
              <button
                key={member}
                className={`btn report-member ${member === selectedMember ? "report-member-active" : ""}`}
                onClick={() => {
                  setSelectedMember(member);
                  setSourceVersion("latest");
                }}
              >
                <strong>{member}</strong>
                <span>
                  {source
                    ? `${source.batch} · v${source.version} · 已提交`
                    : "未提交"}
                </span>
              </button>
            );
          })}
        </div>
      </section>
      <section aria-label="成员周报核对">
        <div className="report-line">
          <h2>{selectedMember} · 原文与提取项</h2>
          <label>
            <span id="report-source-version-label">原文版本</span>
            <select aria-labelledby="report-source-version-label"
              value={sourceVersion}
              onChange={(event) => setSourceVersion(event.target.value)}
            >
              <option value="latest">最新版本</option>
              {state.sources
                .filter((source) => source.member === selectedMember)
                .map((source) => (
                  <option key={source.id} value={source.id}>
                    v{source.version} · {source.batch}
                  </option>
                ))}
            </select>
          </label>
        </div>
        {!selected ? (
          <div className="panel">
            <p>该成员尚未提交周报。请选择该成员后在上方录入原文。</p>
          </div>
        ) : (
          <div className="report-compare">
            <article className="panel report-original">
              <div className="report-line">
                <h3>成员原文</h3>
                <span className="muted">
                  {selected.batch} · 原稿 v{selected.version}
                </span>
              </div>
              <p className="muted">
                来源：{selected.member} · W48 · 每段保留原文
              </p>
              {selected.raw
                .split("\n")
                .filter((line) => line.trim())
                .map((line, index) => (
                  <div className="report-paragraph" key={index}>
                    <span className="eyebrow">
                      段落 {String(index + 1).padStart(2, "0")}
                    </span>
                    <p>{line}</p>
                  </div>
                ))}
            </article>
            <article className="panel">
              <h3>核对提取项</h3>
              <p className="muted">
                本地规则 v1 · 无模型置信度。来源：{selected.member}周报 v
                {selected.version}
              </p>
              {!latest && (
                <div className="notice">
                  历史原文仅供追溯。请切回最新版本核对。
                </div>
              )}
              {findings.map((finding) =>
                latest ? (
                  <FindingCard
                    key={`${finding.id}-${finding.decision}`}
                    finding={finding}
                    tasks={tasks}
                    navigate={navigate}
                    onReview={(decision, taskId) =>
                      run(
                        () =>
                          reviewFinding(state, finding.id, decision, taskId),
                        decision === "confirmed"
                          ? "已确认周报提取项及任务关联，未修改正式任务。"
                          : "已暂缓，报告将保留待核实标记。",
                      )
                    }
                  />
                ) : (
                  <div className="report-finding" key={finding.id}>
                    <strong>
                      {finding.kind} · {decisionLabels[finding.decision]}
                    </strong>
                    <p>{finding.text}</p>
                  </div>
                ),
              )}
            </article>
          </div>
        )}
      </section>
      <details className="panel">
        <summary>
          负责人贡献依据 <span className="muted">独立记录管理行动</span>
        </summary>
        <p className="muted">
          独立记录许知远实际完成的统筹、决策或协调行动，并写明证据位置。成员请求协助不代表负责人已完成协调。
        </p>
        <label>
          <span id="report-manager-action-label">实际行动与依据</span>
          <textarea aria-labelledby="report-manager-action-label"
            rows={3}
            value={managerEvidence}
            onChange={(event) => setEvidence(event.target.value)}
            placeholder="例如：实际协调行动；对应管理日志或会议纪要；尚待验证的结果。"
          />
        </label>
        <button
          className="btn"
          onClick={() =>
            run(
              () => setManagerEvidence(state, managerEvidence),
              "负责人独立贡献依据已保存；请重新生成需要更新的报告。",
            )
          }
        >
          保存贡献依据
        </button>
      </details>
      <section className="panel" id="report-drafts">
        <div className="report-line">
          <h2>报告草稿与审核</h2>
          <span className="badge">各自编辑 · 各自审核</span>
        </div>
        <div className="report-tabs" aria-label="报告用途">
          {reportKinds.map((item) => (
            <button
              key={item}
              className={`btn ${kind === item ? "primary" : ""}`}
              aria-pressed={kind === item}
              onClick={() => setKind(item)}
            >
              {reportTitles[item]}
              {state.reports[item].approved.length > 0 ? " · 已有审核版" : ""}
            </button>
          ))}
        </div>
        {kind === "internal" && (
          <div className="report-internal">
            内部管理材料包含阻塞与计划偏差。导出前核对接收范围；原型不提供真实访问控制。
          </div>
        )}
        <p className="muted">
          仅将已确认事项写为工作事实；所有阻塞与未核实项保留提示。当前待核对 /
          暂缓共 {pending} 项。
        </p>
        <button
          className="btn primary"
          onClick={() =>
            run(
              () => generateReport(state, kind, deliveries),
              `已生成${reportTitles[kind]}新草稿，其余报告保持原版本。`,
            )
          }
        >
          {doc.content ? "重新生成此报告草稿" : "生成此报告草稿"}
        </button>
        {unreviewed > 0 && (
          <p className="notice">
            尚有 {unreviewed}{" "}
            项未核对，逐项确认或明确暂缓后才能人工审核。暂缓项会保留风险与待核实标记。
          </p>
        )}
        {doc.content ? (
          <>
            {(doc.inputRevision !== state.revision ||
              doc.evidenceFingerprint !== deliveryFingerprint(deliveries)) && (
              <p className="report-error">
                来源、提取结论、贡献依据或交付验收证据已变化。此草稿已过时，请重新生成后审核；已审核历史版仍可导出。
              </p>
            )}
            <DocumentEditor
              key={`${kind}-${doc.version}-${doc.approved.length}`}
              doc={doc}
              kind={kind}
              canApprove={
                unreviewed === 0 &&
                doc.inputRevision === state.revision &&
                doc.evidenceFingerprint === deliveryFingerprint(deliveries)
              }
              onSave={(content) =>
                run(
                  () => editReport(state, kind, content),
                  "编辑已保存为新草稿版本。",
                )
              }
              onApprove={() =>
                run(
                  () => approveReport(state, kind, deliveries),
                  "当前报告版本已人工审核，现可导出 Markdown。",
                )
              }
              onDownload={download}
            />
          </>
        ) : (
          <p className="muted">
            此用途尚无草稿。生成后可编辑、保存、人工审核，再导出已审核版本。
          </p>
        )}
      </section>
    </div>
  );
}
