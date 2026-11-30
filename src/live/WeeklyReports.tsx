"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { addDays, mondayOf, todayInShanghai } from "../work-week";
import { errorText, request, type Failure } from "./api";
import { ReportImport } from "./ReportImport";
import { ReportAnalysis } from "./ReportAnalysis";

type Decision = "accepted" | "returned";
type Report = {
  id: string;
  authorId: string;
  authorName: string;
  version: number;
  body: string;
  decision: Decision | null;
  note: string | null;
  createdAt: string;
  reviewedAt: string | null;
  importBatchId: string | null;
  importRow: number | null;
};
type Reports = {
  items: Report[];
  userId: string;
  canSubmit: boolean;
  canReview: boolean;
};
type Source = {
  id: string;
  authorId: string;
  authorName: string;
  version: number;
  body: string;
  importBatchId: string | null;
  importRow: number | null;
};
type ReportKind = "department" | "manager";
const reportNames: Record<ReportKind, string> = {
  department: "部门工作周报",
  manager: "负责人个人周报",
};
type AnalysisDecision = {
  sourceId: string;
  decisionId: string;
  decision: "confirmed" | "deferred";
  summary: string;
  evidence: string;
  taskName: string | null;
  taskVersion: number | null;
};
type Summary = {
  id: string;
  version: number;
  body: string;
  createdAt: string;
  sources: Source[];
  managerContribution: string;
  analysisSnapshot: AnalysisDecision[];
};
type Summaries = {
  items: Summary[];
  eligible: Source[];
  analysisSnapshot: AnalysisDecision[];
  confirmationToken: string;
};
const textStyle = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

export function WeeklyReports({
  workspaceUrl,
  name,
}: {
  workspaceUrl: string;
  name: string;
}) {
  const [week, setWeek] = useState(() => mondayOf(todayInShanghai()));
  const [data, setData] = useState<Reports>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [body, setBody] = useState("");
  const [reviewing, setReviewing] = useState("");
  const [analysisId, setAnalysisId] = useState("");
  const [analysisRevision, setAnalysisRevision] = useState(0);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const endpoint = `${workspaceUrl}/reports`;
  const blocked = busy || summaryBusy;

  useEffect(() => {
    return () => operation.current?.abort();
  }, [endpoint, week]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setReviewing("");
    setNote("");
    void request<Reports>(`${endpoint}?week=${week}`, {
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
  }, [endpoint, week, revision]);

  const latestByAuthor = new Map<string, Report>();
  for (const item of data?.items ?? []) {
    const current = latestByAuthor.get(item.authorId);
    if (!current || item.version > current.version)
      latestByAuthor.set(item.authorId, item);
  }
  const ownLatest = latestByAuthor.get(data?.userId ?? "");
  const items = [...(data?.items ?? [])].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.version - a.version,
  );

  function changeWeek(value: string) {
    if (blocked || !value || value === week) return;
    setLoading(true);
    setData(undefined);
    setBody("");
    setReviewing("");
    setNote("");
    setError("");
    setNotice("");
    setAnalysisId("");
    setWeek(value);
  }

  async function mutate(
    id: string | undefined,
    payload: object,
    success: string,
  ) {
    if (blocked || loading) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(
        `${endpoint}${id ? "/" + encodeURIComponent(id) : ""}?week=${week}`,
        {
          method: id ? "PATCH" : "POST",
          body: JSON.stringify(payload),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      if (!id) setBody("");
      setReviewing("");
      setNote("");
      setNotice(success);
      setLoading(true);
      setRevision((value) => value + 1);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(errorText(failure));
      if ((failure as Failure).status === 409 || (failure as Failure).status === 403) {
        setLoading(true);
        setRevision((value) => value + 1);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data?.canSubmit) return;
    if (!body.trim()) {
      setError("请填写周报正文。");
      return;
    }
    await mutate(undefined, { body: body.trim() }, "周报已提交，等待管理员审核。此前修订仍可查看。");
  }

  async function review(item: Report, decision: Decision) {
    if (!data?.canReview || item.decision !== null ||
      latestByAuthor.get(item.authorId)?.id !== item.id) return;
    if (decision === "returned" && !note.trim()) {
      setError("退回周报时请填写审核意见，说明需要补充的内容。");
      return;
    }
    await mutate(
      item.id,
      { decision, note: note.trim() },
      decision === "accepted"
        ? "周报已审核通过，可作为本周汇总来源。"
        : "周报已退回，作者可提交新修订，原记录保留。",
    );
  }

  return (
    <>
      <div className="live-heading">
        <div>
          <h1>周报中心</h1>
          <p className="live-muted">
            {name} · {week} 至 {addDays(week, 6)} · 上海时间
          </p>
        </div>
        <div className="live-actions">
          <button
            className="live-button"
            disabled={blocked || week <= "0001-01-01"}
            onClick={() => changeWeek(addDays(week, -7))}
          >
            上一周
          </button>
          <button className="live-button" disabled={blocked} onClick={() => changeWeek(mondayOf(todayInShanghai()))}>
            本周
          </button>
          <button
            className="live-button"
            disabled={blocked || week >= "9999-12-20"}
            onClick={() => changeWeek(addDays(week, 7))}
          >
            下一周
          </button>
        </div>
      </div>
      <section className="live-panel live-section" aria-label="周报修订与审核">
        <div className="live-panel-head">
          <h2>周报修订与审核</h2>
          <button
            className="live-button"
            disabled={blocked || loading}
            onClick={() => {
              setError("");
              setNotice("");
              setRevision((value) => value + 1);
            }}
          >
            刷新周报
          </button>
        </div>
        {error && <p className="live-error" role="alert">{error}</p>}
        {notice && <p className="live-notice" role="status">{notice}</p>}
        {loading ? <p role="status">正在读取周报…</p> : data ? (
          <>
            <p className="live-muted">
              {data.canReview ? "当前可审核本空间成员的周报。" : "当前仅显示本人周报。"}
              每次提交都会保留独立版本，等待审核期间不能重复提交。
            </p>
            {data.canSubmit ? (
              <form className="live-form live-section" onSubmit={submit}>
                <h3>{ownLatest ? "提交周报修订" : "提交周报"}</h3>
                <label>
                  <span>周报正文</span>
                  <textarea
                    value={body}
                    onChange={(event) => setBody(event.target.value)}
                    maxLength={6000}
                    required
                    disabled={blocked}
                    placeholder="记录本周进展、交付、阻塞与下周安排"
                  />
                </label>
                <div className="live-actions">
                  <button className="live-button live-primary" disabled={blocked}>
                    {busy ? "正在保存…" : ownLatest ? "提交周报修订" : "提交周报"}
                  </button>
                </div>
              </form>
            ) : ownLatest?.decision === null ? (
              <p className="live-muted">本人最新周报待审核，审核完成后可提交新修订。</p>
            ) : (
              <p className="live-muted">当前无提交权限，可查看已有周报记录。</p>
            )}
            <h3>周报历史 · {items.length} 个修订</h3>
            {!items.length && <p className="live-muted">本周尚无周报记录。</p>}
            {items.map((item) => (
              <article
                className="live-section"
                key={item.id}
                aria-label={`${item.authorName} 周报 v${item.version}`}
              >
                <div className="live-panel-head">
                  <h4>{item.authorName} · 周报 v{item.version}</h4>
                  <span className="live-badge">
                    {item.decision === "accepted" ? "已审核" : item.decision === "returned" ? "已退回" : "待审核"}
                  </span>
                </div>
                <p className="live-muted">提交时间 <time dateTime={item.createdAt}>{item.createdAt}</time></p>
                <p className="live-muted">
                  {item.importBatchId ? `CSV 导入 · 第 ${item.importRow} 条 · 批次 ${item.importBatchId}` : "来源：成员提交"}
                </p>
                <p style={textStyle}>{item.body}</p>
                {item.decision !== null && (
                  <>
                    <p className="live-muted">
                      审核时间 {item.reviewedAt ? <time dateTime={item.reviewedAt}>{item.reviewedAt}</time> : "—"}
                    </p>
                    <p style={textStyle}><strong>审核意见：</strong>{item.note || "—"}</p>
                  </>
                )}
                {data.canReview && item.decision === null && latestByAuthor.get(item.authorId)?.id === item.id && (
                  reviewing === item.id ? (
                    <div className="live-form">
                      <label>
                        <span>审核意见（退回必填）</span>
                        <textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} disabled={blocked} />
                      </label>
                      <div className="live-actions">
                        <button className="live-button" disabled={blocked} onClick={() => void review(item, "returned")}>
                          退回周报
                        </button>
                        <button className="live-button live-primary" disabled={blocked} onClick={() => void review(item, "accepted")}>
                          审核通过
                        </button>
                        <button className="live-button" disabled={blocked} onClick={() => { setReviewing(""); setNote(""); }}>
                          取消审核
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      className="live-button"
                      disabled={blocked}
                      onClick={() => {
                        setReviewing(item.id);
                        setNote("");
                        setError("");
                        setNotice("");
                      }}
                    >
                      审核周报
                    </button>
                  )
                )}
                {data.canReview && (
                  <>
                    <button className="live-button" onClick={() => setAnalysisId(analysisId === item.id ? "" : item.id)}>
                      {analysisId === item.id ? "收起 AI 分析" : "AI 提取与任务关联"}
                    </button>
                    {analysisId === item.id && (
                      <ReportAnalysis key={item.id} workspaceUrl={workspaceUrl} week={week} reportId={item.id}
                        onDecision={() => setAnalysisRevision((value) => value + 1)} />
                    )}
                  </>
                )}
              </article>
            ))}
          </>
        ) : null}
      </section>
      {data?.canReview && (
        <ReportImport
          key={`${workspaceUrl}:${week}:import`}
          workspaceUrl={workspaceUrl}
          week={week}
          disabled={busy || loading || summaryBusy}
          onImported={() => setRevision((value) => value + 1)}
        />
      )}
      {data?.canReview && (
        <ReportSummaries
          key={`${workspaceUrl}:${week}`}
          workspaceUrl={workspaceUrl}
          week={week}
          reportRevision={revision + analysisRevision}
          disabled={busy || loading}
          onBusyChange={setSummaryBusy}
        />
      )}
    </>
  );
}

function ReportSummaries({
  workspaceUrl,
  week,
  reportRevision,
  disabled,
  onBusyChange,
}: {
  workspaceUrl: string;
  week: string;
  reportRevision: number;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const [data, setData] = useState<Summaries>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<ReportKind>("department");
  const [drafts, setDrafts] = useState<Record<ReportKind, string>>({ department: "", manager: "" });
  const [contribution, setContribution] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const endpoint = `${workspaceUrl}/report-summaries?week=${week}&kind=${kind}`;
  const body = drafts[kind];
  const title = reportNames[kind];
  const setBody = (value: string) => setDrafts((current) => ({ ...current, [kind]: value }));

  function choose(next: ReportKind) {
    if (busy || next === kind) return;
    setLoading(true);
    setData(undefined);
    setError("");
    setNotice("");
    setKind(next);
  }

  useEffect(() => {
    return () => operation.current?.abort();
  }, [endpoint, week]);

  useEffect(() => {
    onBusyChange(busy);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setData(undefined);
    void request<Summaries>(endpoint, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(errorText(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [endpoint, week, reportRevision, revision]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data?.eligible.length || disabled || loading || busy) return;
    if (!body.trim()) {
      setError("请填写报告正文。");
      return;
    }
    if (kind === "manager" && !contribution.trim()) {
      setError("请填写本人履责与贡献。");
      return;
    }
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(endpoint, {
        method: "POST",
        body: JSON.stringify({
          body: body.trim(),
          sourceIds: data.eligible.map((item) => item.id),
          confirmationToken: data.confirmationToken,
          ...(kind === "manager" ? { managerContribution: contribution.trim() } : {}),
        }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setBody("");
      if (kind === "manager") setContribution("");
      setNotice(`${title}已保存，正文、原文来源和人工关联已固定。`);
      setLoading(true);
      setRevision((value) => value + 1);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(errorText(failure));
      if ((failure as Failure).status === 409 || (failure as Failure).status === 403) {
        setLoading(true);
        setRevision((value) => value + 1);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="live-panel live-section" aria-label="固定来源周报">
      <div className="live-panel-head">
        <h2>报告与固定来源</h2>
        <button
          className="live-button"
          disabled={busy || disabled || loading}
          onClick={() => {
            setError("");
            setNotice("");
            setRevision((value) => value + 1);
          }}
        >
          刷新汇总来源
        </button>
      </div>
      <div className="live-actions" aria-label="报告类型">
        {(["department", "manager"] as const).map((option) => (
          <button key={option} className={`live-button${kind === option ? " live-primary" : ""}`}
            aria-pressed={kind === option} disabled={busy || disabled} onClick={() => choose(option)}>
            {reportNames[option]}
          </button>
        ))}
      </div>
      <p className="live-muted">
        仅纳入每位作者最新且已审核的周报。最新修订待审核或已退回时，不纳入本次来源。
        保存时固定全部来源的版本、原文和已记录的人工关联决定。
      </p>
      {error && <p className="live-error" role="alert">{error}</p>}
      {notice && <p className="live-notice" role="status">{notice}</p>}
      {loading ? <p role="status">正在读取汇总与来源…</p> : data ? (
        <>
          <h3>本次可用来源 · {data.eligible.length} 份</h3>
          {data.eligible.length ? (
            <>
              {data.eligible.map((source) => (
                <details className="live-section" key={source.id}>
                  <summary>{source.authorName} · 周报 v{source.version}</summary>
                  <p style={textStyle}>{source.body}</p>
                </details>
              ))}
              <DecisionSources decisions={data.analysisSnapshot} sources={data.eligible} />
              <form className="live-form live-section" onSubmit={save}>
                <label>
                  <span>{kind === "department" ? "部门周报正文" : "团队进展与下周安排"}</span>
                  <textarea
                    value={body}
                    onChange={(event) => setBody(event.target.value)}
                    required
                    maxLength={6000}
                    disabled={busy || disabled}
                    placeholder={kind === "department" ? "记录部门成果、进展、风险及下周计划" : "记录与本人职责相关的团队进展及后续安排"}
                  />
                </label>
                {kind === "manager" && <label>
                  <span>本人履责与贡献</span>
                  <textarea value={contribution} onChange={(event) => setContribution(event.target.value)}
                    required maxLength={4000} disabled={busy || disabled} placeholder="填写本人统筹、决策或协调及相应事实" />
                </label>}
                <p className="live-muted">保存将引用上方全部 {data.eligible.length} 份来源，请先核对原文。</p>
                <div className="live-actions">
                  <button className="live-button live-primary" disabled={busy || disabled}>
                    {busy ? "正在保存…" : `保存${title}`}
                  </button>
                </div>
              </form>
            </>
          ) : <p className="live-muted">暂无可纳入的已审核周报，审核通过后可保存报告。</p>}
          <h3>{title}历史 · {data.items.length} 个版本</h3>
          {!data.items.length && <p className="live-muted">本周尚无{title}。</p>}
          {[...data.items].sort((a, b) => b.version - a.version).map((item) => (
            <article className="live-section" key={item.id} aria-label={`${title} v${item.version}`}>
              <h4>{title} v{item.version}</h4>
              <p className="live-muted">保存时间 <time dateTime={item.createdAt}>{item.createdAt}</time></p>
              <p style={textStyle}>{item.body}</p>
              {item.managerContribution && <>
                <h5>本人履责与贡献</h5>
                <p style={textStyle}>{item.managerContribution}</p>
              </>}
              <details>
                <summary>查看固定来源（{item.sources.length}）</summary>
                {item.sources.map((source) => (
                  <article className="live-section" key={source.id} aria-label={`${source.authorName} 来源 v${source.version}`}>
                    <h4>{source.authorName} · 周报 v{source.version}</h4>
                    <p className="live-muted">{source.importBatchId ? `CSV 导入 · 第 ${source.importRow} 条 · 批次 ${source.importBatchId}` : "成员提交"}</p>
                    <p style={textStyle}>{source.body}</p>
                  </article>
                ))}
              </details>
              <DecisionSources decisions={item.analysisSnapshot} sources={item.sources} />
            </article>
          ))}
        </>
      ) : null}
    </section>
  );
}

function DecisionSources({ decisions, sources }: { decisions: AnalysisDecision[]; sources: Source[] }) {
  if (!decisions.length) return null;
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  return <details className="live-section">
    <summary>人工关联记录（{decisions.length}）</summary>
    {decisions.map((entry) => {
      const source = sourceById.get(entry.sourceId);
      return <article className="live-section" key={entry.decisionId}>
        <h5>{entry.summary}</h5>
        <p className="live-muted">{source?.authorName} · 原文 v{source?.version}</p>
        <blockquote style={textStyle}>{entry.evidence}</blockquote>
        <p>{entry.decision === "confirmed" ? `已关联 ${entry.taskName} · 任务 v${entry.taskVersion}` : "已暂缓关联"}</p>
      </article>;
    })}
  </details>;
}
