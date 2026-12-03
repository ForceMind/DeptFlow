"use client";

import { useEffect, useState, type FormEvent } from "react";
import "./live.css";
import { errorText, request, type Failure } from "./api";

const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
type Session = { user: { name: string } };
type Receipt = { status: "pending" | "approved" | "rejected"; activationRequired?: boolean };

export function JoinPage({ activate = false }: { activate?: boolean }) {
  const [token, setToken] = useState("");
  const [receipt, setReceipt] = useState("");
  const [organization, setOrganization] = useState("");
  const [status, setStatus] = useState<Receipt>();
  const [session, setSession] = useState<Session>();
  const [existing, setExisting] = useState(false);
  const [checking, setChecking] = useState(!activate);
  const [busy, setBusy] = useState(false);
  const [activated, setActivated] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const fragment = window.location.hash.slice(1);
    if (tokenFormat.test(fragment)) setToken(fragment);
    if (!activate) {
      if (fragment.startsWith("receipt=") && tokenFormat.test(fragment.slice(8))) setReceipt(fragment.slice(8));
      void request<Session>("/api/session", { signal: controller.signal })
        .then((result) => { if (!controller.signal.aborted) { setSession(result); setExisting(true); } })
        .catch(() => {})
        .finally(() => { if (!controller.signal.aborted) setChecking(false); });
    }
    return () => controller.abort();
  }, [activate]);

  useEffect(() => {
    if (activate || !token) return;
    const controller = new AbortController();
    setOrganization("");
    setError("");
    void request<{ organizationLabel: string }>("/api/join/link-check", {
      method: "POST", body: JSON.stringify({ joinToken: token }), signal: controller.signal,
    }).then((result) => { if (!controller.signal.aborted) setOrganization(result.organizationLabel); }).catch((failure) => {
      if (!controller.signal.aborted) setError((failure as Failure).message || errorText(failure));
    });
    return () => controller.abort();
  }, [activate, token]);

  async function showStatus(value: string) {
    if (!tokenFormat.test(value)) { setError("请输入有效的申请回执。"); return; }
    setError("");
    setBusy(true);
    try {
      setStatus(await request<Receipt>("/api/join/application-status", { method: "POST", body: JSON.stringify({ receipt: value }) }));
      setReceipt(value);
      window.history.replaceState(null, "", `/join#receipt=${value}`);
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  async function submitApplication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const fields = new FormData(event.currentTarget);
    try {
      const result = await request<Receipt & { receipt: string }>("/api/join/applications", {
        method: "POST", body: JSON.stringify(existing ? { joinToken: token } : { joinToken: token, name: fields.get("name"), email: fields.get("email") }),
      });
      setStatus(result);
      setReceipt(result.receipt);
      setToken("");
      window.history.replaceState(null, "", `/join#receipt=${result.receipt}`);
    } catch (failure) {
      if ((failure as Failure).status === 401) setSession(undefined);
      setError(errorText(failure));
    } finally { setBusy(false); }
  }

  async function logIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      setSession(await request<Session>("/api/session", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form))) }));
      form.reset();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }

  async function finishActivation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get("password") ?? "");
    if (password !== fields.get("confirmPassword")) { setError("两次输入的密码需要一致。"); return; }
    if ([...password].length < 12 || new TextEncoder().encode(password).byteLength > 72) {
      setError("密码至少 12 个字符，UTF-8 最多 72 字节。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await request("/api/join/activate", { method: "POST", body: JSON.stringify({ activationToken: token, password }) });
      form.reset();
      setToken("");
      setActivated(true);
      window.history.replaceState(null, "", "/join/activate");
    } catch (failure) { setError((failure as Failure).message || errorText(failure)); }
    finally { setBusy(false); }
  }

  function pasteLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("joinUrl") ?? "");
    try {
      const url = new URL(value);
      const fragment = url.hash.slice(1);
      if (url.origin !== window.location.origin || url.pathname !== "/join" || !tokenFormat.test(fragment)) throw new Error();
      window.history.replaceState(null, "", `/join#${fragment}`);
      setToken(fragment);
    } catch { setError("请粘贴本工作台管理员提供的完整申请链接。"); }
  }

  const showApplication = token && organization && !status;
  return (
    <main className="live-login">
      <section className="live-login-card" aria-label={activate ? "激活新账号" : "加入组织"}>
        <div className="live-mark" aria-hidden="true">D</div>
        <h1>{activate ? "激活新账号" : "申请加入组织"}</h1>
        {error && <p className="live-error" role="alert">{error}</p>}
        {activate ? <>
          {activated ? <p className="live-notice" role="status">账号已激活，请使用新密码登录。</p> : token ? <form className="live-form" onSubmit={finishActivation}>
            <label>新密码<input type="password" autoComplete="new-password" name="password" required disabled={busy} /></label>
            <label>确认新密码<input type="password" autoComplete="new-password" name="confirmPassword" required disabled={busy} /></label>
            <p>至少 12 个字符，UTF-8 最多 72 字节。</p>
            <button className="live-button live-primary" disabled={busy}>{busy ? "正在激活…" : "激活账号"}</button>
          </form> : <p>请打开管理员核验后发给你的一次性激活链接。</p>}
        </> : <>
          {showApplication ? <>
            <p>组织 · {organization}</p>
            {checking ? <p role="status">正在检查登录状态…</p> : <>
              {!session && <div className="live-actions">
                <button className="live-button" type="button" aria-pressed={!existing} disabled={busy} onClick={() => { setError(""); setExisting(false); }}>我是新成员</button>
                <button className="live-button" type="button" aria-pressed={existing} disabled={busy} onClick={() => { setError(""); setExisting(true); }}>我已有账号</button>
              </div>}
              {existing && !session ? <form className="live-form" onSubmit={logIn}>
                <label>邮箱<input type="email" name="email" autoComplete="username" required disabled={busy} /></label>
                <label>密码<input type="password" name="password" autoComplete="current-password" required disabled={busy} /></label>
                <button className="live-button live-primary" disabled={busy}>登录后申请</button>
              </form> : <form className="live-form" onSubmit={submitApplication}>
                {session ? <p>以 {session.user.name} 的账号申请</p> : <>
                  <label>姓名<input name="name" autoComplete="name" required maxLength={120} disabled={busy} /></label>
                  <label>邮箱<input type="email" name="email" autoComplete="email" required maxLength={254} disabled={busy} /></label>
                  <p>管理员核验邮箱后会交付激活链接，由你设置密码。</p>
                </>}
                <button className="live-button live-primary" disabled={busy}>{busy ? "正在提交…" : "提交申请"}</button>
              </form>}
            </>}
          </> : !token && !status && !receipt ? <form className="live-form" onSubmit={pasteLink}>
            <label>组织申请链接<input name="joinUrl" type="url" required /></label>
            <button className="live-button live-primary">打开申请</button>
          </form> : token && !organization && !error && <p role="status">正在验证申请链接…</p>}

          {status && <p role="status" className="live-notice">{status.status === "approved" ? status.activationRequired ? "已批准，请使用管理员给你的激活链接。" : "申请已通过，可以登录。" : status.status === "rejected" ? "申请未通过，请联系管理员。" : "申请已提交，等待管理员审核。"}</p>}
          {(!showApplication || status) && <form className="live-form" onSubmit={(event) => {
            event.preventDefault();
            void showStatus(String(new FormData(event.currentTarget).get("receipt") ?? "").trim());
          }}>
            <label>申请回执<input name="receipt" key={receipt} defaultValue={receipt} required onFocus={(event) => event.currentTarget.select()} /></label>
            <button className="live-button" disabled={busy}>查询申请状态</button>
          </form>}
        </>}
        <a href="/">返回工作台登录</a>
      </section>
    </main>
  );
}
