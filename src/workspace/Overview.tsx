import type { PlanningState } from "../planning/model";
import { healthOf, href, projects, type Project } from "./catalog";
import Icon from "./Icon";
import { deliveriesThisWeek } from "./week";

type OverviewProps = {
  state: PlanningState;
  submitted: number;
  issueClosed: boolean;
};
type Filters = { query: string; owner: string; health: string };

export function Status({ value }: { value: string }) {
  const tone =
    value.includes("阻塞") || value.includes("逾期")
      ? "coral"
      : /关注|决策|复核/.test(value)
        ? "amber"
        : "blue";
  return <span className={"badge status " + tone}>{value}</span>;
}

function ProjectTable({
  rows,
  issueClosed,
}: {
  rows: readonly Project[];
  issueClosed: boolean;
}) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>项目 / 负责人</th>
            <th>当前阶段</th>
            <th>健康状态</th>
            <th>下一里程碑</th>
            <th>计划日期</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id}>
              <td>
                <a className="project-row" href={href("project", p.id)}>
                  <span className={"project-mark " + p.color} />
                  <span>
                    <strong>{p.name}</strong>
                    <small>{p.owner}</small>
                  </span>
                </a>
              </td>
              <td>{p.stage}</td>
              <td>
                <Status value={healthOf(p.id, issueClosed)} />
              </td>
              <td>{p.milestone}</td>
              <td className="numeric">{p.due}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Dashboard({ state, submitted, issueClosed }: OverviewProps) {
  const { tasks } = state;
  const deliveries = deliveriesThisWeek(state.deliveries);
  const metrics = [
    {
      label: "进行中的项目",
      val: String(projects.length).padStart(2, "0"),
      unit: "项",
      detail: "当前工作空间",
      dest: "projects",
      icon: "projects",
    },
    {
      label: "本周验收交付",
      val: String(deliveries.length).padStart(2, "0"),
      unit: "项",
      detail: "按已验收凭据统计",
      dest: "planning",
      icon: "tasks",
    },
    {
      label: "待介入事项",
      val: issueClosed ? "01" : "02",
      unit: "项",
      detail: issueClosed ? "1 项待决策" : "1 项阻塞 · 1 项待决策",
      dest: "risks",
      icon: "flag",
    },
    {
      label: "成员周报",
      val: submitted + " / 4",
      unit: "份",
      detail: 4 - submitted + " 份尚未提交",
      dest: "reports",
      icon: "reports",
    },
  ] as const;
  return (
    <>
      <header className="page-head">
        <div>
          <div className="eyebrow">
            研发一部 <span>/</span> 第 48 周
          </div>
          <h1>管理驾驶舱</h1>
          <p>11 月 23 日至 29 日</p>
        </div>
        <a className="btn" href="#planning">
          <Icon name="planning" /> 本周计划
        </a>
      </header>
      <section className="metrics" aria-label="本周概况">
        {metrics.map((m) => (
          <a key={m.label} href={href(m.dest)}>
            <div className="metric-label">
              {m.label}
              <Icon name={m.icon} />
            </div>
            <div className="metric-value">
              {m.val}
              <small>{m.unit}</small>
            </div>
            <div className="metric-detail">{m.detail}</div>
          </a>
        ))}
      </section>
      <div className="overview-pair">
        <section className="panel">
          <div className="panel-head">
            <h2>需要我介入</h2>
            <span className="count">{issueClosed ? 1 : 2} 项待处理</span>
          </div>
          {!issueClosed && (
            <a className="attention" href="#risks/issue">
              <span className="symbol coral">
                <Icon name="risks" />
              </span>
              <div>
                <strong>联调环境尚未开放</strong>
                <small>游戏中心 · 登录与重连验证已阻塞</small>
              </div>
              <Status value="已阻塞" />
              <Icon name="chevron" size={15} />
            </a>
          )}
          <a className="attention" href="#risks/decision">
            <span className="symbol amber">
              <Icon name="flag" />
            </span>
            <div>
              <strong>确认大厅入口的发布范围</strong>
              <small>社交游戏平台 · 待确定本周验收边界</small>
            </div>
            <Status value="待决策" />
            <Icon name="chevron" size={15} />
          </a>
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>本周交付</h2>
            <span className="count">已验收 {deliveries.length} 项</span>
          </div>
          <div className="delivery-list">
            {deliveries
              .slice()
              .reverse()
              .map((d) => {
                const task = tasks.find((t) => t.id === d.taskId);
                return (
                  <a key={d.taskId} href={href("tasks", d.taskId)}>
                    <span className="delivery-check">
                      <Icon name="tick" size={14} />
                    </span>
                    <div>
                      <strong>{task?.title}</strong>
                      <small>
                        {task?.owner} · {d.evidence}
                      </small>
                    </div>
                  </a>
                );
              })}
          </div>
        </section>
      </div>
      <section className="panel">
        <div className="panel-head">
          <h2>项目进展</h2>
          <a className="text-link" href="#projects">
            全部项目 <Icon name="arrow" size={15} />
          </a>
        </div>
        <ProjectTable rows={projects} issueClosed={issueClosed} />
      </section>
    </>
  );
}

export function ProjectsView({
  issueClosed,
  filters,
  setFilters,
}: {
  issueClosed: boolean;
  filters: Filters;
  setFilters: (f: Filters) => void;
}) {
  const rows = projects.filter(
    (p) =>
      p.name.includes(filters.query.trim()) &&
      (!filters.owner || p.owner === filters.owner) &&
      (!filters.health || healthOf(p.id, issueClosed) === filters.health),
  );
  return (
    <>
      <header className="page-head">
        <div>
          <div className="eyebrow">
            研发一部 <span>/</span> 项目
          </div>
          <h1>项目列表</h1>
          <p>负责人、项目阶段与下一次交付</p>
        </div>
      </header>
      <section className="panel">
        <div className="filters">
          <label>
            项目名称
            <input
              value={filters.query}
              onChange={(e) =>
                setFilters({ ...filters, query: e.target.value })
              }
              placeholder="按名称查找"
            />
          </label>
          <label>
            负责人
            <select
              value={filters.owner}
              onChange={(e) =>
                setFilters({ ...filters, owner: e.target.value })
              }
            >
              <option value="">全部负责人</option>
              {projects.map((p) => (
                <option key={p.id}>{p.owner}</option>
              ))}
            </select>
          </label>
          <label>
            健康状态
            <select
              value={filters.health}
              onChange={(e) =>
                setFilters({ ...filters, health: e.target.value })
              }
            >
              <option value="">全部状态</option>
              {["已阻塞", "需关注", "正常", "需复核"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        </div>
        <ProjectTable rows={rows} issueClosed={issueClosed} />
        {rows.length === 0 && (
          <div className="empty">
            没有匹配的项目。{" "}
            <button
              className="btn"
              onClick={() => setFilters({ query: "", owner: "", health: "" })}
            >
              清除筛选
            </button>
          </div>
        )}
      </section>
    </>
  );
}

export function ProjectView({
  state,
  id,
  issueClosed,
}: {
  state: PlanningState;
  id: string;
  issueClosed: boolean;
}) {
  const p = projects.find((p) => p.id === id) ?? (!id ? projects[0] : null);
  if (!p)
    return (
      <section className="panel empty">
        <h1>未找到项目</h1>
        <a href="#projects">返回项目列表</a>
      </section>
    );
  const stages = [
    "方案设计",
    "评审",
    "开发",
    "测试",
    "联调",
    "待上线",
    "已上线",
    "已完成",
  ];
  const status = healthOf(p.id, issueClosed);
  return (
    <>
      <header className="page-head">
        <div>
          <a className="eyebrow" href="#projects">
            项目列表 <span>/</span> 项目详情
          </a>
          <h1>{p.name}</h1>
          <p>
            项目负责人 {p.owner}　 /　计划交付 {p.due}
          </p>
        </div>
        <Status value={status} />
      </header>
      <section className="panel">
        <div className="panel-head">
          <h2>项目生命周期</h2>
          <span className="count">当前阶段 · {p.stage}</span>
        </div>
        <ol className="stages">
          {stages.map((s, i) => (
            <li
              key={s}
              className={i <= stages.indexOf(p.stage) ? "reached" : ""}
            >
              <span />
              {s}
            </li>
          ))}
        </ol>
      </section>
      <div className="overview-pair">
        <section className="panel">
          <div className="panel-head">
            <h2>当前里程碑</h2>
          </div>
          <div className="inset">
            <h3>{p.milestone}</h3>
            <p className="muted">{p.criteria}</p>
          </div>
          <div className="panel-head">
            <h3>关联任务</h3>
          </div>
          {state.tasks
            .filter((t) => t.projectId === p.id)
            .map((t) => (
              <a className="detail-row" href={href("tasks", t.id)} key={t.id}>
                <strong>{t.title}</strong>
                <span>{t.owner}</span>
                <Status value={t.status} />
              </a>
            ))}
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>{p.id === "center" ? "阻塞详情" : "协作与跟进"}</h2>
          </div>
          <div className="inset">
            <h3>
              {p.id === "center"
                ? issueClosed
                  ? "环境问题已关闭，待复核任务"
                  : "联调环境尚未开放"
                : p.milestone}
            </h3>
            <p className="muted">
              {p.id === "center"
                ? "影响登录与重连验证。协调人：许知远。"
                : "核对计划与实际交付，查看成员工作安排。"}
            </p>
            <div className="action-stack">
              {p.id === "center" && (
                <>
                  <a href="#risks/issue">查看问题记录 →</a>
                  <a href={href("reports", "江澈")}>核对来源周报 →</a>
                  <a href="#copilot/center">查看 AI 建议 →</a>
                </>
              )}
              <a href={href("member", p.owner)}>查看负责人安排 →</a>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
