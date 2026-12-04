"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { request, errorText, type Failure } from "./api";

export type Settings = {
  baseUrl: string;
  model: string;
  keyConfigured: boolean;
  revision: number;
  source: "custom" | "environment" | "none";
};

type Update = {
  baseUrl: string;
  model: string;
  key?: string;
  clearKey?: true;
  revision: number;
};

type Props = { base: string; onSaved: (settings: Settings) => void };

export function AiSettings(props: Props) {
  return <AiSettingsForm key={props.base} {...props} />;
}

function AiSettingsForm({ base, onSaved }: Props) {
  const [saved, setSaved] = useState<Settings>();
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [loading, setLoading] = useState(Boolean(base));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const url = base + "/ai-settings";
  const addressChanged = Boolean(
    saved &&
      baseUrl.trim().replace(/\/+$/, "") !== saved.baseUrl.replace(/\/+$/, ""),
  );
  const keyRequired = Boolean(saved && (!saved.keyConfigured || addressChanged));
  const disabled = loading || busy;

  function apply(result: Settings) {
    setSaved(result);
    setBaseUrl(result.baseUrl);
    setModel(result.model);
    setKey("");
    setConflict(false);
  }

  async function load() {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setKey("");
    setError("");
    setNotice("");
    setConfirming(false);
    try {
      const result = await request<Settings>(url, { signal: controller.signal });
      if (!controller.signal.aborted) apply(result);
    } catch (failure) {
      if (!controller.signal.aborted) {
        setSaved(undefined);
        setBaseUrl("");
        setModel("");
        setError(errorText(failure));
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    if (base) void load();
    return () => pending.current?.abort();
  }, [base]);

  async function update(payload: Update, clearing: boolean) {
    if (disabled || conflict) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request<Settings>(url, {
        method: "PATCH",
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        apply(result);
        onSaved(result);
        setConfirming(false);
        setNotice(
          `${clearing ? "密钥已清除" : "配置已保存"}（版本 ${result.revision}）。保存配置不会发送周报；提取前仍需在对应周报中重新授权。`,
        );
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setConfirming(false);
        if ((failure as Failure).status === 409) {
          setConflict(true);
          setError(
            "配置已被其他管理员修改，本次未保存，输入已保留。请记录需要保留的输入，再点击“重新加载配置”读取最新版本；重新加载会放弃当前输入并清空 API Key。",
          );
        } else setError(errorText(failure));
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!saved || disabled || conflict) return;
    const address = baseUrl.trim().replace(/\/+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(address);
    } catch {
      setError("请输入有效的 HTTPS 基础地址。");
      return;
    }
    if (parsed.protocol !== "https:") {
      setError("服务地址必须使用 HTTPS。");
      return;
    }
    if (!model.trim() || (keyRequired && !key.trim())) {
      setError(
        !model.trim()
          ? "请填写服务商提供的模型 ID。"
          : "首次配置或更换服务地址时，请填写新 API Key。",
      );
      return;
    }
    void update(
      {
        baseUrl: address,
        model: model.trim(),
        ...(key.trim() ? { key: key.trim() } : {}),
        revision: saved.revision,
      },
      false,
    );
  }

  return (
    <>
      <div className="live-heading">
        <h2>原有单配置</h2>
        {base && (
          <button
            className="live-button"
            disabled={disabled}
            onClick={() => void load()}
          >
            重新加载配置
          </button>
        )}
      </div>
      {error && (
        <p className="live-error" role="alert">{error}</p>
      )}
      {notice && (
        <p className="live-notice" role="status">{notice}</p>
      )}
      {!base && <p>请先选择组织。</p>}
      {loading && <p role="status">正在读取 AI 配置…</p>}
      {saved && !loading && (
        <section className="live-panel live-section" aria-labelledby="ai-connection-title">
          <div className="live-heading">
            <h2 id="ai-connection-title">服务连接</h2>
            <span className="live-badge">
              {saved.keyConfigured ? "密钥已设置" : "密钥未设置"}
            </span>
          </div>
          <p>
            当前来源：
            {saved.source === "custom"
              ? "本组织配置"
              : saved.source === "environment"
                ? "服务器环境配置"
                : "尚未配置"}
            {" · "}版本 {saved.revision}
          </p>
          {saved.source === "none" && (
            <p>尚未配置 AI 服务。填写地址、模型和密钥后保存。</p>
          )}
          <form className="live-form" onSubmit={save}>
            <div className="live-form" style={{ gap: 7 }}>
              <label htmlFor="ai-base-url">OpenAI 兼容地址</label>
              <input
                id="ai-base-url"
                name="baseUrl"
                type="url"
                required
                disabled={disabled}
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder="https://gateway.example.com/v1"
                aria-describedby="ai-base-url-help"
              />
              <small id="ai-base-url-help">
                填 HTTPS 基础地址，系统调用其 Chat Completions 接口。
              </small>
            </div>
            <div className="live-form" style={{ gap: 7 }}>
              <label htmlFor="ai-model">模型 ID</label>
              <input
                id="ai-model"
                name="model"
                required
                disabled={disabled}
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder="填写服务商提供的模型 ID"
                aria-describedby="ai-model-help"
              />
              <small id="ai-model-help">填写服务商提供的模型 ID。</small>
            </div>
            <div className="live-form" style={{ gap: 7 }}>
              <label htmlFor="ai-api-key">API Key</label>
              <input
                id="ai-api-key"
                name="apiKey"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                required={keyRequired}
                disabled={disabled}
                value={key}
                onChange={(event) => setKey(event.target.value)}
                placeholder={saved.keyConfigured ? "留空保留已设置的密钥" : "输入新 API Key"}
                aria-describedby="ai-api-key-help"
              />
              <small id="ai-api-key-help">
                {addressChanged
                  ? "服务地址已更改，必须填写新密钥。"
                  : "地址不变时，留空保留已设置的密钥。"}
                密钥不会回显；重新加载、保存成功或切换组织后清空输入。
              </small>
            </div>
            <div className="live-actions">
              <button
                type="submit"
                className="live-button live-primary"
                disabled={disabled || conflict}
              >
                {busy ? "正在保存…" : "保存配置"}
              </button>
              <button
                type="button"
                className="live-link live-danger"
                disabled={disabled || conflict || !saved.keyConfigured}
                onClick={() => setConfirming(true)}
              >
                清除密钥
              </button>
            </div>
            <p className="live-notice">
              保存配置不会发送周报。授权和提取仍在相应周报内操作；配置修改后须重新授权。
            </p>
          </form>
        </section>
      )}
      {confirming && saved && (
        <div className="live-overlay">
          <section
            className="live-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ai-clear-title"
          >
            <h2 id="ai-clear-title">确认清除密钥？</h2>
            <p>
              清除后，本组织将无法使用当前密钥进行 AI 提取。此操作只清除已保存的密钥，不会保存表单中尚未提交的地址、模型或新密钥。
            </p>
            <div className="live-actions">
              <button
                type="button"
                className="live-button"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="live-button live-delete"
                disabled={busy}
                onClick={() => void update({
                  baseUrl: saved.baseUrl,
                  model: saved.model,
                  revision: saved.revision,
                  clearKey: true,
                }, true)}
              >
                {busy ? "正在清除…" : "确认清除密钥"}
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
