"use client";

import { useEffect, useRef, useState } from "react";
import { errorText, request } from "./api";

type Task = { id: string; name: string; version: number; projectName: string };
type Decision = { id: string; version: number; decision: "confirmed" | "deferred"; taskId: string | null; taskName: string | null; taskVersion: number | null; createdAt: string };
type Item = { id: string; summary: string; evidence: string; decision: Decision | null; history: Decision[]; candidates: (Task & { reason: string })[] };
type Data = {
  config: { configured: boolean; enabled: boolean; provider: string; model: string | null; policy: { enabled: boolean; model: string; createdAt: string } | null };
  source: { id: string; version: number; body: string };
  run: { id: string; model: string; createdAt: string } | null;
  items: Item[]; tasks: Task[];
};
const textStyle = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

export function ReportAnalysis({ workspaceUrl, week, reportId, onDecision }: {
  workspaceUrl: string; week: string; reportId: string; onDecision?: () => void;
}) {
  const [data, setData] = useState<Data>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [consent, setConsent] = useState(false);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [revision, setRevision] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const endpoint = `${workspaceUrl}/report-analysis`;
  const query = `?week=${encodeURIComponent(week)}&reportId=${encodeURIComponent(reportId)}`;

  useEffect(() => {
    setData(undefined); setBusy(false); setConsent(false); setSelected({}); setError(""); setNotice("");
    return () => operation.current?.abort();
  }, [endpoint, query]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void request<Data>(endpoint + query, { signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setData(value); })
      .catch((failure: unknown) => { if (!controller.signal.aborted) { setData(undefined); setError(errorText(failure)); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint, query, revision]);

  async function mutate(payload: object, message: string, itemId?: string) {
    if (busy || loading) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await request<Data>(`${endpoint}${itemId ? "/" + encodeURIComponent(itemId) : ""}${query}`, {
        method: itemId ? "PATCH" : "POST", body: JSON.stringify(payload), signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setData(result); setNotice(message); setConsent(false);
        if (itemId) onDecision?.();
      }
    } catch (failure) {
      if (!controller.signal.aborted) { setError(errorText(failure)); setRevision((value) => value + 1); }
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }

  return <section className="live-panel live-section" aria-label="AI 提取与人工关联">
    <div className="live-panel-head">
      <h3>AI 提取与人工关联</h3>
      <button className="live-button" disabled={loading || busy} onClick={() => { setError(""); setRevision((value) => value + 1); }}>刷新分析</button>
    </div>
    {error && <p className="live-error" role="alert">{error}</p>}
    {notice && <p className="live-notice" role="status">{notice}</p>}
    {loading ? <p role="status">正在读取分析与人工决定…</p> : data ? <>
      <p className="live-muted">AI 默认关闭。授权仅适用于当前组织和指定模型；提取需手动触发。候选关系由名称匹配产生，均需人工核对，确认不会修改任务。</p>
      <p>当前状态：{data.config.enabled ? "已授权" : "已关闭"} · 模型：{data.config.model ?? "尚未配置"}</p>
      {!data.config.configured && <p className="live-muted">请在侧栏的“AI 配置”中设置地址、模型和密钥，再回到当前周报授权。</p>}
      {data.config.policy?.enabled && !data.config.enabled && <p className="live-muted">当前服务配置与原授权不匹配，请重新核对并授权。</p>}
      {!data.config.enabled && data.config.configured && <div className="live-form">
        <p className="live-muted">授权后，本组织管理员可把选中的原文版本正文发送至已配置的服务（{data.config.provider}），模型 {data.config.model}。调用可能产生服务费用；正文内已有的个人信息也会随正文发送。候选任务、姓名和邮箱等额外元数据不会附加发送。</p>
        <label><span><input type="checkbox" checked={consent} disabled={busy} onChange={(event) => setConsent(event.target.checked)} /> 我以组织管理员身份同意以上数据发送范围与当前模型</span></label>
        <button className="live-button live-primary" disabled={busy || !consent} onClick={() => void mutate({ action: "authorize" }, "当前组织与模型已授权；仍需手动触发提取。")}>授权当前模型</button>
      </div>}
      <div className="live-actions">
        {data.config.policy?.enabled && <button className="live-button" disabled={busy} onClick={() => void mutate({ action: "revoke" }, "组织 AI 授权已撤销，已有提取与人工决定保留。")}>撤销组织 AI 授权</button>}
        {!data.run && <button className="live-button live-primary" disabled={busy || !data.config.enabled} onClick={() => void mutate({ action: "extract" }, "提取已保存，请逐项核对原文并确认任务或暂缓。")}>{busy ? "正在处理…" : "发送当前原文并提取"}</button>}
      </div>
      <details className="live-section"><summary>对照原文 v{data.source.version}</summary><p style={textStyle}>{data.source.body}</p></details>
      {data.run ? <>
        <p className="live-muted">提取模型 {data.run.model} · {data.run.createdAt} · 当前原文的分析版本已固定</p>
        {!data.items.length && <p className="live-muted">未提取出可确认的工作条目。原文保留，可直接用于人工编写报告。</p>}
        {data.items.map((item) => {
          const value = selected[item.id] ?? item.decision?.taskId ?? "";
          const task = data.tasks.find((entry) => entry.id === value);
          return <article className="live-section" key={item.id} aria-label={`分析条目 ${item.summary}`}>
            <h4>{item.summary}</h4>
            <p style={textStyle}><strong>逐字证据：</strong>{item.evidence}</p>
            <p className="live-muted">{item.decision ? item.decision.decision === "confirmed" ? `已确认：${item.decision.taskName} · 任务 v${item.decision.taskVersion}` : "已暂缓，保留原文待核对" : "尚待人工决定"}</p>
            {item.candidates.length ? <ul>{item.candidates.map((candidate) => <li key={candidate.id}>{candidate.projectName} / {candidate.name}：{candidate.reason}</li>)}</ul> : <p className="live-muted">未找到名称匹配候选，可从当前空间选择任务或暂缓。</p>}
            <div className="live-form">
              <label><span>关联任务 · {item.summary}</span><select value={task ? value : ""} disabled={busy} onChange={(event) => setSelected((current) => ({ ...current, [item.id]: event.target.value }))}>
                <option value="">请选择当前空间任务</option>
                {data.tasks.map((entry) => <option value={entry.id} key={entry.id}>{entry.projectName} / {entry.name} · v{entry.version}</option>)}
              </select></label>
              <div className="live-actions">
                <button className="live-button live-primary" disabled={busy || !task} onClick={() => { if (task) void mutate({ decision: "confirmed", taskId: task.id, taskVersion: task.version }, "人工关联已确认，原决定保留在历史中。", item.id); }}>确认关联</button>
                <button className="live-button" disabled={busy} onClick={() => void mutate({ decision: "deferred", taskId: null, taskVersion: null }, "条目已暂缓，后续可重新确认。", item.id)}>暂缓关联</button>
              </div>
            </div>
            {item.history.length > 0 && <details><summary>人工决定历史（{item.history.length}）</summary><ul>{item.history.map((entry) => <li key={entry.id}>v{entry.version} · {entry.decision === "confirmed" ? `确认 ${entry.taskName}（任务 v${entry.taskVersion}）` : "暂缓"} · {entry.createdAt}</li>)}</ul></details>}
          </article>;
        })}
      </> : <p className="live-muted">当前原文尚无 AI 分析；授权后手动触发，失败时不会保存分析结果。</p>}
    </> : <p className="live-muted">无法读取分析，请刷新重试。</p>}
  </section>;
}
