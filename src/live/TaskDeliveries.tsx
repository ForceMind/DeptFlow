"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorText, request, type Failure } from "./api";

type Delivery = {
  id: string;
  version: number;
  description: string;
  evidence: string;
  submittedBy: string;
  createdAt: string;
  decision: "accepted" | "returned" | null;
  note: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
};
type Deliveries = { items: Delivery[]; canSubmit: boolean; canReview: boolean };

export function TaskDeliveries({ taskUrl }: { taskUrl: string }) {
  const [data, setData] = useState<Deliveries>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [description, setDescription] = useState("");
  const [evidence, setEvidence] = useState("");
  const [note, setNote] = useState("");
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const endpoint = `${taskUrl}/deliveries`;

  useEffect(() => {
    setDescription("");
    setEvidence("");
    setNote("");
    setChecked(false);
    setError("");
    setNotice("");
    setBusy(false);
    return () => operation.current?.abort();
  }, [endpoint]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setData(undefined);
    void request<Deliveries>(endpoint, { signal: controller.signal })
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
  }, [endpoint, revision]);

  const items = [...(data?.items ?? [])].sort((a, b) => b.version - a.version);
  const latest = items[0];
  const canSubmit = data?.canSubmit && (!latest || latest.decision === "returned");

  useEffect(() => {
    setNote("");
    setChecked(false);
  }, [latest?.id, latest?.decision]);

  async function mutate(id: string | undefined, body: object) {
    if (busy) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(id ? `${endpoint}/${encodeURIComponent(id)}` : endpoint, {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!id) {
        setDescription("");
        setEvidence("");
      }
      setNote("");
      setChecked(false);
      setNotice(
        !id
          ? "交付已提交，等待管理员验收。"
          : (body as { decision: string }).decision === "accepted"
            ? "交付已验收，审核记录已保留。"
            : "交付已退回，原记录保留，可补交新版本。",
      );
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
    if (!canSubmit) return;
    if (!description.trim() || !evidence.trim()) {
      setError("请填写交付说明和交付凭据。");
      return;
    }
    await mutate(undefined, {
      description: description.trim(),
      evidence: evidence.trim(),
    });
  }

  async function review(decision: "accepted" | "returned") {
    if (!latest || latest.decision !== null || !data?.canReview) return;
    if (decision === "returned" && !note.trim()) {
      setError("退回交付时请填写审核意见，说明需要补充的内容。");
      return;
    }
    if (decision === "accepted" && !checked) {
      setError("请先核对交付凭据并勾选确认。");
      return;
    }
    await mutate(latest.id, { decision, note: note.trim() });
  }

  return (
    <section className="live-section" aria-label="任务交付与验收">
      <div className="live-panel-head">
        <h3>交付与验收</h3>
        <button
          className="live-link"
          disabled={busy || loading}
          onClick={() => {
            setError("");
            setNotice("");
            setNote("");
            setChecked(false);
            setRevision((value) => value + 1);
          }}
        >
          刷新交付记录
        </button>
      </div>
      {error && (
        <p className="live-error" role="alert">{error}</p>
      )}
      {notice && (
        <p className="live-notice" role="status">{notice}</p>
      )}
      {loading ? (
        <p role="status">正在读取交付记录…</p>
      ) : data ? (
        <>
          {canSubmit && (
            <form className="live-form live-section" onSubmit={submit}>
              <h4>{latest ? "补交交付" : "提交交付"}</h4>
              <label>
                <span>交付说明</span>
                <textarea
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  maxLength={6000}
                  required
                  disabled={busy}
                />
              </label>
              <label>
                <span>交付凭据</span>
                <textarea
                  value={evidence}
                  onChange={(event) => setEvidence(event.target.value)}
                  maxLength={2000}
                  required
                  disabled={busy}
                  placeholder="填写可核对的记录名称、版本和完成结果"
                />
              </label>
              <p className="live-muted">
                仅保存凭据文本。补交会新增版本，保留此前的提交和审核记录。
              </p>
              <button className="live-button live-primary" disabled={busy}>
                {busy ? "正在保存…" : latest ? "补交并重新提交" : "提交交付"}
              </button>
            </form>
          )}
          {latest?.decision === null && (
            <p className="live-muted">当前交付待管理员验收，审核完成前不能补交。</p>
          )}
          {latest?.decision === "accepted" && (
            <p className="live-muted">当前交付已验收，不能重复提交。</p>
          )}
          {!data.canSubmit && !latest && (
            <p className="live-muted">当前角色可查看交付记录，不能提交交付。</p>
          )}
          <h4>提交与审核记录 · {items.length} 个版本</h4>
          {!items.length && <p className="live-muted">尚无交付记录。</p>}
          {items.map((item) => (
            <article
              className="live-section"
              key={item.id}
              aria-label={`交付 v${item.version}`}
            >
              <div className="live-panel-head">
                <strong>交付 v{item.version}</strong>
                <span className="live-badge">
                  {item.decision === "accepted"
                    ? "已验收"
                    : item.decision === "returned" ? "已退回" : "待验收"}
                </span>
              </div>
              <p className="live-muted">
                提交人 {item.submittedBy} ·{" "}
                <time dateTime={item.createdAt}>{item.createdAt}</time>
              </p>
              <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                <strong>交付说明：</strong>{item.description}
              </p>
              <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                <strong>交付凭据：</strong>{item.evidence}
              </p>
              {item.decision !== null && (
                <>
                  <p className="live-muted">
                    审核人 {item.reviewedBy ?? "—"} ·{" "}
                    {item.reviewedAt ? (
                      <time dateTime={item.reviewedAt}>{item.reviewedAt}</time>
                    ) : "—"}
                  </p>
                  <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                    <strong>审核意见：</strong>{item.note || "—"}
                  </p>
                </>
              )}
              {data.canReview && item.id === latest?.id && item.decision === null && (
                <div className="live-form">
                  <label>
                    <span>审核意见（退回必填）</span>
                    <textarea
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                      maxLength={2000}
                      disabled={busy}
                    />
                  </label>
                  <div>
                    <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(event) => setChecked(event.target.checked)}
                        disabled={busy}
                        style={{ width: "auto" }}
                      />
                      我已核对交付凭据
                    </label>
                  </div>
                  <div className="live-actions">
                    <button
                      className="live-button"
                      disabled={busy}
                      onClick={() => void review("returned")}
                    >
                      退回交付
                    </button>
                    <button
                      className="live-button live-primary"
                      disabled={busy}
                      onClick={() => void review("accepted")}
                    >
                      验收通过
                    </button>
                  </div>
                </div>
              )}
            </article>
          ))}
        </>
      ) : null}
    </section>
  );
}
