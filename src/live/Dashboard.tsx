"use client";

import { useEffect, useState } from "react";
import { addDays } from "../work-week";
import { errorText, request } from "./api";

export type SpaceLink = {
  id: string;
  name: string;
  access?: "admin" | "editor" | "viewer";
};
type SpaceMetrics = SpaceLink & {
  projects: number;
  tasks: number;
  doneTasks: number;
  overdueMilestones: number;
  dueMilestones: number;
  plannedTasks: number;
  donePlannedTasks: number;
};
type Snapshot = { today: string; weekStart: string; items: SpaceMetrics[] };

export function Dashboard({
  base,
  openSpace,
}: {
  base: string;
  openSpace: (workspace: SpaceLink, destination: "project" | "plan") => void;
}) {
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void request<Snapshot>(base + "/dashboard", { signal: controller.signal })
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
  }, [base, revision]);

  const sum = (metric: Exclude<keyof SpaceMetrics, keyof SpaceLink>) =>
    data?.items.reduce((total, workspace) => total + workspace[metric], 0) ?? 0;
  return (
    <>
      <div className="live-heading">
        <div>
          <h1>管理驾驶舱</h1>
          {data && (
            <p className="live-muted">
              本周 {data.weekStart} 至 {addDays(data.weekStart, 6)} · 上海时间
            </p>
          )}
        </div>
        <button
          className="live-button"
          disabled={loading}
          onClick={() => {
            setError("");
            setLoading(true);
            setRevision((value) => value + 1);
          }}
        >
          刷新驾驶舱
        </button>
      </div>
      {error && (
        <p className="live-error" role="alert">
          {error}
        </p>
      )}
      {loading && <p role="status">正在汇总可见空间…</p>}
      {data &&
        (data.items.length ? (
          <>
            <dl className="live-metrics">
              <div className="live-panel">
                <dt>项目</dt>
                <dd>{sum("projects")}</dd>
              </div>
              <div className="live-panel">
                <dt>任务完成</dt>
                <dd>
                  {sum("doneTasks")} / {sum("tasks")}
                </dd>
              </div>
              <div className="live-panel">
                <dt>本周计划完成</dt>
                <dd>
                  {sum("donePlannedTasks")} / {sum("plannedTasks")}
                </dd>
              </div>
              <div className="live-panel">
                <dt>逾期里程碑</dt>
                <dd>{sum("overdueMilestones")}</dd>
              </div>
            </dl>
            <section className="live-panel">
              <h2>工作空间进度</h2>
              <div className="live-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>工作空间</th>
                      <th>项目数</th>
                      <th>已完成任务 / 总数</th>
                      <th>本周计划完成 / 总数</th>
                      <th>里程碑待处理</th>
                      <th>查看</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((space) => (
                      <tr key={space.id}>
                        <td>{space.name}</td>
                        <td>{space.projects}</td>
                        <td>
                          {space.doneTasks} / {space.tasks}
                        </td>
                        <td>
                          {space.donePlannedTasks} / {space.plannedTasks}
                        </td>
                        <td>
                          {space.overdueMilestones} 项逾期 ·{" "}
                          {space.dueMilestones} 项本周到期
                        </td>
                        <td>
                          <div className="live-actions">
                            <button
                              className="live-link"
                              onClick={() => openSpace(space, "project")}
                            >
                              查看项目
                            </button>
                            <button
                              className="live-link"
                              onClick={() => openSpace(space, "plan")}
                            >
                              查看周计划
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        ) : (
          <section className="live-panel">
            <h2>暂无可见工作空间</h2>
            <p className="live-muted">
              有空间访问权限后，这里会显示项目、里程碑与周计划进度。
            </p>
          </section>
        ))}
    </>
  );
}
