"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { AiSettings, type Settings } from "./AiSettings";
import { errorText, request, type Failure } from "./api";

type Profile = {
  id: string; name: string; baseUrl: string; modelIds: string[]; revision: number;
  keyConfigured: boolean; source: "custom" | "legacy" | "environment";
};
type Assignment = {
  profileId: string | null; modelId: string | null; revision: number; configured: boolean; authorized: boolean;
};
type Draft = { profile?: Profile; name: string; baseUrl: string; modelIds: string[]; apiKey: string };
const modelLimit = 100;

export function AiProfiles({ base, openReports, hasWorkspace }: { base: string; openReports: () => void; hasWorkspace: boolean }) {
  const url = `${base}/ai`;
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [assignment, setAssignment] = useState<Assignment>();
  const [routeDraft, setRouteDraft] = useState<{ profileId: string; modelId: string }>();
  const [draft, setDraft] = useState<Draft>();
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [manualModel, setManualModel] = useState("");
  const [testModel, setTestModel] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [confirm, setConfirm] = useState<"archive" | "clear">();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [probeResult, setProbeResult] = useState("");
  const probe = useRef<AbortController>(null);
  const refresh = useRef<AbortController>(null);
  const openReadOnly = useRef<Profile>(undefined);
  const choice = routeDraft?.profileId ?? assignment?.profileId ?? "";
  const modelChoice = routeDraft?.modelId ?? assignment?.modelId ?? "";
  const current = profiles.find((profile) => profile.id === choice);
  const editable = draft && (!draft.profile || draft.profile.source === "custom");
  const testModels = !draft ? [] : editable ? draft.modelIds : [...new Set([...draft.modelIds, ...suggestions])];

  async function load(keepChoice = false) {
    refresh.current?.abort();
    const controller = new AbortController();
    refresh.current = controller;
    const { signal } = controller;
    setLoading(true);
    try {
      const [list, routes] = await Promise.all([
        request<{ items: Profile[] }>(`${url}/profiles`, { signal }),
        request<{ items: Assignment[] }>(`${url}/assignments`, { signal }),
      ]);
      if (signal.aborted) return;
      setProfiles(list.items);
      syncReadOnly(list.items.find((profile) => profile.source !== "custom"));
      setAssignment(routes.items[0]);
      if (!keepChoice) setRouteDraft(undefined);
    } catch (failure) {
      if (!signal.aborted) setError(errorText(failure));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    return () => { refresh.current?.abort(); probe.current?.abort(); };
  }, [url]);

  function cancelProbe() {
    probe.current?.abort();
    setProbing(false);
    setProbeResult("");
  }

  function edit(profile?: Profile) {
    openReadOnly.current = profile?.source === "custom" ? undefined : profile;
    cancelProbe();
    setError("");
    setNotice("");
    setSuggestions([]);
    setManualModel("");
    setTestModel(profile?.modelIds[0] ?? "");
    setShowKey(false);
    setConfirm(undefined);
    setDraft({ profile, name: profile?.name ?? "", baseUrl: profile?.baseUrl ?? "", modelIds: profile?.modelIds ?? [], apiKey: "" });
  }

  function closeDraft() {
    openReadOnly.current = undefined;
    cancelProbe();
    setDraft(undefined);
    setConfirm(undefined);
  }

  function syncReadOnly(profile?: Profile) {
    const displayed = openReadOnly.current;
    if (!displayed) return;
    if (!profile) closeDraft();
    else if (profile.id !== displayed.id || profile.revision !== displayed.revision ||
      profile.baseUrl !== displayed.baseUrl || profile.modelIds[0] !== displayed.modelIds[0] ||
      profile.keyConfigured !== displayed.keyConfigured) edit(profile);
  }

  function applyLegacySettings(settings: Settings) {
    const source = settings.source === "environment" ? "environment" : "legacy";
    const profile: Profile = {
      id: source, source, name: source === "legacy" ? "当前配置" : "服务器环境配置",
      baseUrl: settings.baseUrl, modelIds: [settings.model], revision: settings.revision, keyConfigured: settings.keyConfigured,
    };
    setProfiles((items) => [profile, ...items.filter((item) => item.source === "custom")]);
    syncReadOnly(profile);
    void load(true);
  }

  function changeDraft(next: Draft) {
    cancelProbe();
    setSuggestions([]);
    setDraft(next);
  }

  function changeModels(modelIds: string[]) {
    if (!draft) return;
    cancelProbe();
    setDraft({ ...draft, modelIds });
    if (!modelIds.includes(testModel)) setTestModel(modelIds[0] ?? "");
  }

  async function probeProvider(action: "model-list" | "model-test") {
    if (!draft || probing) return;
    const address = draft.baseUrl.trim().replace(/\/+$/, "");
    const sameSaved = draft.profile && address === draft.profile.baseUrl && !draft.apiKey.trim();
    const input = sameSaved ? { profileId: draft.profile!.id, revision: draft.profile!.revision }
      : { baseUrl: address, apiKey: draft.apiKey.trim() };
    if (!sameSaved && (!address || !draft.apiKey.trim())) {
      setProbeResult("请输入 HTTPS 地址和 API Key 后再试。");
      return;
    }
    cancelProbe();
    const controller = new AbortController();
    probe.current = controller;
    setProbing(true);
    try {
      const result = await request<{ modelIds?: string[]; modelId?: string; latencyMs?: number; profileRevision: number | null }>(`${url}/${action}`, {
        method: "POST", signal: controller.signal, body: JSON.stringify({ ...input, ...(action === "model-test" ? { modelId: testModel } : {}) }),
      });
      if (controller.signal.aborted || result.profileRevision !== (sameSaved ? draft.profile!.revision : null)) return;
      if (action === "model-list") {
        setSuggestions(result.modelIds ?? []);
        setProbeResult(result.modelIds?.length
          ? `读取到 ${result.modelIds.length} 个模型。${editable ? "勾选要保存的模型。" : "可从测试模型中选择。"}`
          : editable ? "服务未返回模型，可手动添加。" : "服务未返回模型，可测试已保存的模型。");
      } else setProbeResult(`测试通过 · ${result.modelId} · ${result.latencyMs} ms`);
    } catch (failure) {
      if (!controller.signal.aborted) setProbeResult((failure as Failure).code === "MODELS_UNSUPPORTED"
        ? editable ? "服务不提供模型列表，请手动填写模型 ID。" : "服务不提供模型列表，可测试已保存的模型。"
        : errorText(failure));
    } finally {
      if (!controller.signal.aborted) setProbing(false);
    }
  }

  async function saveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || saving) return;
    if (!draft.modelIds.length) { setError("请至少添加一个模型 ID。"); return; }
    setSaving(true);
    setError("");
    cancelProbe();
    try {
      const profile = await request<Profile>(`${url}/profiles${draft.profile ? `/${draft.profile.id}` : ""}`, {
        method: draft.profile ? "PATCH" : "POST",
        body: JSON.stringify({ name: draft.name, baseUrl: draft.baseUrl.trim(), modelIds: draft.modelIds,
          ...(draft.profile ? { revision: draft.profile.revision } : {}), ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}) }),
      });
      edit(profile);
      setNotice(`配置已保存（版本 ${profile.revision}）。`);
      await load(true);
    } catch (failure) { setError(errorText(failure)); }
    finally { setSaving(false); }
  }

  async function finishConfirm() {
    if (!draft?.profile || !confirm || saving) return;
    const profile = draft.profile;
    setSaving(true);
    setError("");
    cancelProbe();
    try {
      if (confirm === "archive") {
        await request(`${url}/profiles/${profile.id}/archive`, { method: "POST", body: JSON.stringify({ revision: profile.revision }) });
        setDraft(undefined);
        setNotice("配置已归档。");
      } else {
        const result = await request<Profile>(`${url}/profiles/${profile.id}`, { method: "PATCH", body: JSON.stringify({ revision: profile.revision, clearKey: true }) });
        edit(result);
        setNotice("密钥已清除。");
      }
      await load();
    } catch (failure) { setError(errorText(failure)); }
    finally { setSaving(false); setConfirm(undefined); }
  }

  async function saveRoute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!assignment || saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await request<Assignment>(`${url}/assignments/report-extraction`, {
        method: "PUT", body: JSON.stringify({ revision: assignment.revision, profileId: choice || null, modelId: choice ? modelChoice : null }),
      });
      setAssignment(result);
      setRouteDraft(undefined);
      setNotice(!result.profileId ? "周报 AI 提取已停用。" : result.authorized ? "功能分配已保存。" : "功能分配已保存。请在周报中重新授权。");
      void load(true);
    } catch (failure) { setError(errorText(failure)); }
    finally { setSaving(false); }
  }

  return (
    <>
      <div className="live-heading">
        <h1>AI 配置</h1>
        <div className="live-actions">
          <button className="live-button" disabled={loading || saving} onClick={() => { closeDraft(); setError(""); void load(); }}>重新加载</button>
          <button className="live-button live-primary" disabled={loading || saving} onClick={() => edit()}>添加配置</button>
        </div>
      </div>
      {loading && <p role="status">正在读取 AI 配置…</p>}
      {error && <p className="live-error" role="alert">{error}</p>}
      {notice && <p className="live-notice" role="status">{notice}</p>}
      <div className="live-settings-grid">
        <section className="live-panel live-section" aria-label="已保存连接">
          <h2>已保存连接</h2>
          {!loading && !profiles.length && <p>还没有连接，可添加 OpenAI 兼容配置。</p>}
          {profiles.map((profile) => (
            <button key={profile.id} type="button" className="live-button live-profile-choice" aria-pressed={draft?.profile?.id === profile.id} disabled={saving} onClick={() => edit(profile)}>
              <strong>{profile.name}</strong><span>{profile.modelIds.length} 个模型 · {profile.keyConfigured ? "密钥已设置" : "密钥未设置"}</span>
            </button>
          ))}
        </section>
        {draft ? <section className="live-panel live-section" aria-label="连接详情">
          <div className="live-panel-head"><h2>{draft.profile ? draft.profile.name : "添加配置"}</h2><button className="live-button" disabled={saving} onClick={closeDraft}>关闭</button></div>
          <form className="live-form" onSubmit={saveDraft}>
            {editable && <label>配置名称<input maxLength={60} required value={draft.name} disabled={saving} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>}
            <label>OpenAI 兼容地址<input type="url" required value={draft.baseUrl} readOnly={!editable} disabled={saving} onChange={(event) => changeDraft({ ...draft, baseUrl: event.target.value })} placeholder="https://gateway.example.com/v1" /></label>
            {editable && <>
              <label>API Key<input type={showKey ? "text" : "password"} autoComplete="new-password" spellCheck={false} value={draft.apiKey} disabled={saving} onChange={(event) => changeDraft({ ...draft, apiKey: event.target.value })} placeholder={draft.profile?.keyConfigured ? "留空保留已设置的密钥" : "输入 API Key"} /></label>
              <div className="live-actions"><button type="button" className="live-button" disabled={!draft.apiKey || saving} onClick={() => setShowKey(!showKey)}>{showKey ? "隐藏密钥" : "显示密钥"}</button></div>
            </>}
            <div className="live-actions"><button type="button" className="live-button" disabled={probing || saving} onClick={() => void probeProvider("model-list")}>获取模型列表</button></div>
            {editable && <>
              {suggestions.length > 0 && <fieldset className="live-model-options">
                <legend>选择要保存的模型</legend>
                <div className="live-model-options-list">
                  {suggestions.map((model) => {
                    const selected = draft.modelIds.includes(model);
                    return <label key={model}>
                      <input type="checkbox" checked={selected} disabled={saving || (!selected && draft.modelIds.length >= modelLimit)}
                        onChange={(event) => changeModels(event.target.checked ? [...draft.modelIds, model] : draft.modelIds.filter((id) => id !== model))} />
                      <span>{model}</span>
                    </label>;
                  })}
                </div>
              </fieldset>}
              <label>模型 ID<input maxLength={200} value={manualModel} disabled={saving} onChange={(event) => setManualModel(event.target.value)} /></label>
              <div className="live-actions"><button type="button" className="live-button" disabled={saving || !manualModel.trim() || draft.modelIds.includes(manualModel.trim()) || draft.modelIds.length >= modelLimit} onClick={() => { changeModels([...draft.modelIds, manualModel.trim()]); setManualModel(""); }}>添加模型</button></div>
              {draft.modelIds.length >= modelLimit && <p className="live-muted">一个配置最多保存 {modelLimit} 个模型。</p>}
            </>}
            <ul className="live-model-list" aria-label="已选模型">{draft.modelIds.map((model) => <li key={model}><span>{model}</span>{editable && <button type="button" className="live-link" disabled={saving} onClick={() => changeModels(draft.modelIds.filter((item) => item !== model))} aria-label={`移除模型 ${model}`}>移除</button>}</li>)}</ul>
            <label>测试模型<select value={testModels.includes(testModel) ? testModel : ""} disabled={saving} onChange={(event) => { cancelProbe(); setTestModel(event.target.value); }}><option value="">选择模型</option>{testModels.map((model) => <option key={model}>{model}</option>)}</select></label>
            <div className="live-actions">
              <button type="button" className="live-button" disabled={!testModels.includes(testModel) || probing || saving} onClick={() => void probeProvider("model-test")}>测试连接</button>
              {editable && <button type="submit" className="live-button live-primary" disabled={saving}>保存配置</button>}
              {draft.profile?.source === "custom" && <>
                <button type="button" className="live-button" disabled={saving || !draft.profile.keyConfigured} onClick={() => setConfirm("clear")}>清除密钥</button>
                <button type="button" className="live-button" disabled={saving} onClick={() => setConfirm("archive")}>归档配置</button>
              </>}
            </div>
            {probing && <p role="status">正在连接服务…</p>}
            {probeResult && <p role="status" className="live-notice">{probeResult}</p>}
          </form>
          {confirm && <div role="alertdialog" aria-label={confirm === "clear" ? "确认清除密钥" : "确认归档配置"} className="live-section">
            <p>{confirm === "clear" ? "清除后此连接不能调用模型。" : "归档后无法再选择此配置。"}</p>
            <div className="live-actions"><button className="live-button" disabled={saving} onClick={() => setConfirm(undefined)}>取消</button><button className="live-button live-delete" disabled={saving} onClick={() => void finishConfirm()}>确认{confirm === "clear" ? "清除" : "归档"}</button></div>
          </div>}
        </section> : <section className="live-panel live-section"><h2>连接详情</h2><p>选择已保存连接或添加配置。</p></section>}
      </div>
      {assignment && <section className="live-panel live-section" aria-label="功能分配">
        <h2>功能分配</h2><h3>周报提取</h3>
        <p className="live-muted">{assignment.authorized ? "已授权" : assignment.configured ? "待在周报中授权" : "未启用"}</p>
        <form className="live-form" onSubmit={saveRoute}>
          <label>周报使用的配置<select value={choice} disabled={saving || loading} onChange={(event) => {
            const id = event.target.value;
            setRouteDraft({ profileId: id, modelId: profiles.find((profile) => profile.id === id)?.modelIds[0] ?? "" });
          }}><option value="">停用周报 AI 提取</option>{profiles.filter((profile) => profile.keyConfigured || profile.id === choice).map((profile) => <option key={profile.id} value={profile.id} disabled={!profile.keyConfigured}>{profile.name}</option>)}</select></label>
          <label>周报使用的模型<select value={modelChoice} disabled={saving || loading || !current} onChange={(event) => setRouteDraft({ profileId: choice, modelId: event.target.value })}><option value="">选择模型</option>{current?.modelIds.map((model) => <option key={model}>{model}</option>)}</select></label>
          <div className="live-actions"><button className="live-button live-primary" disabled={saving || loading || Boolean(choice && (!current?.keyConfigured || !current.modelIds.includes(modelChoice)))}>保存功能分配</button>
            {assignment.configured && !assignment.authorized && <button type="button" className="live-button" onClick={openReports}>{hasWorkspace ? "前往周报授权" : "选择周报所在工作空间"}</button>}
          </div>
        </form>
      </section>}
      <details className="live-panel live-section" onToggle={(event) => { if (!event.currentTarget.open) void load(true); }}><summary>管理原有单配置</summary><AiSettings base={base} onSaved={applyLegacySettings} /></details>
    </>
  );
}
