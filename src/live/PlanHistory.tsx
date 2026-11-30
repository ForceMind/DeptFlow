"use client";

import { useEffect, useRef, useState } from "react";
import { errorText, request, type Failure } from "./api";

type Version = { id: string; version: number; createdAt: string };
type PublishedPlan = Version & {
  items: {
    taskId: string;
    taskName: string;
    projectName: string;
    status: string;
    plannedOn: string;
    expectedDelivery: string;
  }[];
};
type Versions = {
  items: Version[];
  draftToken: string | null;
  canPublish: boolean;
};

export function PlanHistory({
  workspaceUrl,
  week,
  draftRevision,
  draftBusy,
  onBusyChange,
}: {
  workspaceUrl: string;
  week: string;
  draftRevision: number;
  draftBusy: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const [data, setData] = useState<Versions>();
  const [detail, setDetail] = useState<PublishedPlan>();
  const [selectedId, setSelectedId] = useState("");
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const [detailRevision, setDetailRevision] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const endpoint = `${workspaceUrl}/plan-versions`;

  useEffect(() => {
    return () => operation.current?.abort();
  }, [endpoint, week]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setData(undefined);
    void request<Versions>(`${endpoint}?week=${week}`, {
      signal: controller.signal,
    })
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
  }, [endpoint, week, draftRevision, revision]);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    setDetailLoading(true);
    setDetail(undefined);
    setDetailError("");
    void request<PublishedPlan>(
      `${endpoint}/${encodeURIComponent(selectedId)}?week=${week}`,
      { signal: controller.signal },
    )
      .then((result) => {
        if (!controller.signal.aborted) setDetail(result);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setDetailError(errorText(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => controller.abort();
  }, [endpoint, week, selectedId, detailRevision]);

  useEffect(() => {
    onBusyChange(busy);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);

  async function publish() {
    if (!data?.canPublish || !data.draftToken || loading || draftBusy || busy)
      return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const published = await request<PublishedPlan>(`${endpoint}?week=${week}`, {
        method: "POST",
        body: JSON.stringify({ draftToken: data.draftToken }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setSelectedId(published.id);
      setDetail(published);
      setNotice(`已发布周计划 v${published.version}，发布时的任务字段已冻结。`);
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
    <section className="live-panel live-section" aria-label="周计划发布与历史">
      <div className="live-panel-head">
        <h2>发布与历史版本</h2>
        <div className="live-actions">
          <button
            className="live-button"
            disabled={busy || draftBusy || loading}
            onClick={() => {
              setError("");
              setNotice("");
              setRevision((value) => value + 1);
            }}
          >
            刷新发布区
          </button>
          {data?.canPublish && (
            <button
              className="live-button live-primary"
              disabled={busy || draftBusy || loading || !data.draftToken}
              onClick={() => void publish()}
            >
              {busy ? "正在发布…" : "发布周计划"}
            </button>
          )}
        </div>
      </div>
      <p className="live-muted">
        发布会冻结当前草稿的任务名称、所属项目、状态、计划日期和预期交付。发布新版本或编辑草稿不会覆盖旧版。
      </p>
      {error && (
        <p className="live-error" role="alert">{error}</p>
      )}
      {notice && (
        <p className="live-notice" role="status">{notice}</p>
      )}
      {loading ? (
        <p role="status">正在读取发布状态…</p>
      ) : data ? (
        <>
          {!data.canPublish ? (
            <p className="live-muted">当前角色可查看历史版本，不能发布周计划。</p>
          ) : !data.draftToken ? (
            <p className="live-muted">当前草稿没有可发布的变化。</p>
          ) : null}
          {data.items.length ? (
            <div className="live-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>发布版本</th>
                    <th>发布时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item) => (
                    <tr key={item.id}>
                      <td>v{item.version}</td>
                      <td>
                        <time dateTime={item.createdAt}>{item.createdAt}</time>
                      </td>
                      <td>
                        <button
                          className="live-link"
                          aria-pressed={selectedId === item.id}
                          onClick={() => {
                            setSelectedId(item.id);
                            setDetailRevision((value) => value + 1);
                          }}
                        >
                          查看 v{item.version}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="live-muted">本周尚无已发布版本。</p>
          )}
        </>
      ) : null}
      {detailLoading && <p role="status">正在读取历史快照…</p>}
      {detailError && (
        <p className="live-error" role="alert">
          {detailError}{" "}
          <button
            className="live-link"
            onClick={() => setDetailRevision((value) => value + 1)}
          >
            重试读取版本
          </button>
        </p>
      )}
      {detail && !detailLoading && (
        <section aria-label={`周计划 v${detail.version} 冻结快照`}>
          <h3>已发布 v{detail.version} · 冻结快照</h3>
          <p className="live-muted">
            版本标识 {detail.id} · 发布时间{" "}
            <time dateTime={detail.createdAt}>{detail.createdAt}</time>
          </p>
          {detail.items.length ? (
            <div className="live-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>任务</th>
                    <th>所属项目</th>
                    <th>计划日期</th>
                    <th>预期交付</th>
                    <th>发布时状态</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.items.map((item) => (
                    <tr key={item.taskId}>
                      <td>
                        {item.taskName}
                        <br />
                        <small>任务标识 {item.taskId}</small>
                      </td>
                      <td>{item.projectName}</td>
                      <td>{item.plannedOn}</td>
                      <td style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                        {item.expectedDelivery || "—"}
                      </td>
                      <td>
                        <span className="live-badge">{item.status}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="live-muted">此版本发布时没有计划条目。</p>
          )}
        </section>
      )}
    </section>
  );
}
