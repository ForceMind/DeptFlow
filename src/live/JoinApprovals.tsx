"use client";

import { useEffect, useState } from "react";
import { errorText, request, type Failure } from "./api";

type JoinLink = { id: string; expiresAt: string; revokedAt: string | null };
type Status = "pending" | "approved" | "rejected";
type Applicant = {
  id: string; name: string; email: string; status: Status; applicantType: "existing" | "new";
  revision: number; activationRequired: boolean; submittedAt: string; decidedAt: string | null;
};
type Issued = { activationUrl: string; expiresAt: string };
const statusLabels: Record<Status, string> = { pending: "待审批", approved: "已批准", rejected: "已拒绝" };

export function JoinApprovals({ base }: { base: string }) {
  const [links, setLinks] = useState<JoinLink[]>([]);
  const [items, setItems] = useState<Applicant[]>([]);
  const [status, setStatus] = useState<Status>("pending");
  const [cursor, setCursor] = useState<string | null>(null);
  const [shared, setShared] = useState<{ url: string; expiresAt: string; id: string }>();
  const [issued, setIssued] = useState<(Issued & { forName: string })>();
  const [verified, setVerified] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showLinks, setShowLinks] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const queue = `${base}/join-applications`;
  const linksUrl = `${base}/join-links`;

  async function refresh(signal?: AbortSignal, after?: string) {
    setLoading(true);
    try {
      const query = new URLSearchParams({ status });
      if (after) query.set("cursor", after);
      const [applications, existingLinks] = await Promise.all([
        request<{ items: Applicant[]; nextCursor: string | null }>(`${queue}?${query}`, { signal }),
        request<{ items: JoinLink[] }>(linksUrl, { signal }),
      ]);
      if (signal?.aborted) return;
      setItems((previous) => after ? [...previous, ...applications.items] : applications.items);
      setCursor(applications.nextCursor);
      setLinks(existingLinks.items);
      if (!after) setVerified([]);
    } catch (failure) {
      if (!signal?.aborted) setError(errorText(failure));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [base, status]);

  async function createLink() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request<{ id: string; url: string; expiresAt: string }>(linksUrl, {
        method: "POST", body: JSON.stringify({ expiresAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString() }),
      });
      setShared(result);
      await refresh();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  async function revokeLink(id: string) {
    setBusy(true);
    setError("");
    try {
      await request(`${linksUrl}/${id}/revoke`, { method: "POST" });
      if (shared?.id === id) setShared(undefined);
      setNotice("申请链接已撤销，已提交的申请仍可审批。");
      await refresh();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  async function decide(item: Applicant, decision: "approve" | "reject" | "reissue") {
    if (decision === "approve" && item.applicantType === "new" && !verified.includes(item.id)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request<Partial<Issued>>(`${queue}/${item.id}${decision === "reissue" ? "/activation/reissue" : "/decision"}`, {
        method: "POST", ...(decision === "reissue" ? {} : { body: JSON.stringify({ decision, revision: item.revision, identityConfirmed: verified.includes(item.id) }) }),
      });
      if (result.activationUrl && result.expiresAt) setIssued({ activationUrl: result.activationUrl, expiresAt: result.expiresAt, forName: item.name });
      setNotice(decision === "reject" ? "申请已拒绝。" : decision === "reissue" ? "已重新签发激活链接。" : "申请已批准。");
      await refresh();
    } catch (failure) {
      setError(errorText(failure));
      if ((failure as Failure).code === "APPLICATION_ALREADY_DECIDED") await refresh();
    } finally { setBusy(false); }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("链接已复制。");
    } catch { setNotice("请从链接栏手动复制。"); }
  }

  return (
    <>
      <section className="live-panel live-section" aria-label="加入审批">
        <div className="live-panel-head"><h2>加入审批</h2><button className="live-button" onClick={() => setShowLinks(!showLinks)} aria-expanded={showLinks}>组织申请链接</button></div>
        {showLinks && <div className="live-join-card">
          <div className="live-actions"><button className="live-button live-primary" disabled={busy || loading} onClick={() => void createLink()}>生成 7 天申请链接</button></div>
          {shared && <div className="live-form">
            <label>申请链接<input value={shared.url} readOnly onFocus={(event) => event.currentTarget.select()} /></label>
            <button className="live-button" onClick={() => void copy(shared.url)}>复制申请链接</button>
          </div>}
          {!links.length && !loading && <p>暂无申请链接。</p>}
          {links.map((link) => <div className="live-actions" key={link.id}>
            <span>{link.revokedAt ? "已撤销" : "到期"} <time dateTime={link.revokedAt ?? link.expiresAt}>{new Date(link.revokedAt ?? link.expiresAt).toLocaleString("zh-CN")}</time></span>
            {!link.revokedAt && <button className="live-button" disabled={busy || loading} onClick={() => void revokeLink(link.id)}>撤销链接</button>}
          </div>)}
        </div>}
        <div className="live-actions">
          <label>申请状态 <select value={status} disabled={busy || loading} onChange={(event) => { setItems([]); setCursor(null); setError(""); setStatus(event.target.value as Status); }}>
            {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <button className="live-button" disabled={busy || loading} onClick={() => { setError(""); void refresh(); }}>刷新申请</button>
        </div>
        {error && <p role="alert" className="live-error">{error}</p>}
        {notice && <p role="status" className="live-notice">{notice}</p>}
        {issued && <section className="live-join-card" aria-label="一次性激活链接">
          <h3>交给已核验的申请人 {issued.forName}</h3>
          <p>有效期至 <time dateTime={issued.expiresAt}>{new Date(issued.expiresAt).toLocaleString("zh-CN")}</time></p>
          <div className="live-form"><label>激活链接<input readOnly value={issued.activationUrl} onFocus={(event) => event.currentTarget.select()} /></label></div>
          <div className="live-actions"><button className="live-button live-primary" onClick={() => void copy(issued.activationUrl)}>复制激活链接</button><button className="live-button" onClick={() => setIssued(undefined)}>关闭链接</button></div>
        </section>}
        {loading && <p role="status">正在读取申请…</p>}
        {!loading && !items.length && <p>暂无{statusLabels[status]}申请。</p>}
        {items.map((item) => (
          <article key={item.id} className="live-join-card" aria-label={`${item.name}的加入申请`}>
            <div className="live-panel-head"><h3>{item.name}</h3><span className="live-badge">{item.activationRequired ? "待激活" : statusLabels[item.status]}</span></div>
            <p>{item.email} · {item.applicantType === "new" ? "新账号" : "已有账号"}</p>
            <p className="live-muted">提交于 <time dateTime={item.submittedAt}>{new Date(item.submittedAt).toLocaleString("zh-CN")}</time>{item.decidedAt && <> · 审理于 <time dateTime={item.decidedAt}>{new Date(item.decidedAt).toLocaleString("zh-CN")}</time></>}</p>
            {item.status === "pending" && <>
              {item.applicantType === "new" && <label className="live-check"><input type="checkbox" disabled={busy || loading} checked={verified.includes(item.id)} onChange={(event) => setVerified(event.target.checked ? [...verified, item.id] : verified.filter((id) => id !== item.id))} />我已核验申请人邮箱归属</label>}
              <div className="live-actions">
                <button className="live-button live-primary" disabled={busy || loading || (item.applicantType === "new" && !verified.includes(item.id))} onClick={() => void decide(item, "approve")}>批准加入</button>
                <button className="live-button" disabled={busy || loading} onClick={() => void decide(item, "reject")}>拒绝申请</button>
              </div>
            </>}
            {item.activationRequired && <button className="live-button" disabled={busy || loading} onClick={() => void decide(item, "reissue")}>重新签发激活链接</button>}
          </article>
        ))}
        {cursor && <button className="live-button" disabled={busy || loading} onClick={() => void refresh(undefined, cursor)}>加载更多申请</button>}
      </section>
    </>
  );
}
