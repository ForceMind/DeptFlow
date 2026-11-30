import { useEffect, useState } from "react";
import "./context.css";

type Task = {
  id: string;
  title: string;
  projectId: string;
  owner: string;
  status: string;
  hours: number;
  deadline: string;
  dependencies?: string[];
  blocker?: string;
};
type ContextProps = {
  tasks: Task[];
  focus?: string;
  navigate: (page: string, focus?: string) => void;
  issueClosed: boolean;
  issueHistory: { closed: boolean; evidence: string }[];
  onIssueClosed: (closed: boolean, evidence: string) => void;
};
const members = ["江澈", "林禾", "宋遥", "许知远"];
const projects: Record<string, string> = {
  center: "游戏中心",
  social: "社交游戏平台",
  infra: "游戏服务器基础设施",
};

export function MembersView({ tasks, focus, navigate }: ContextProps) {
  const [member, setMember] = useState(
    members.includes(focus ?? "") ? focus! : members[0],
  );
  useEffect(() => {
    if (focus && members.includes(focus)) setMember(focus);
  }, [focus]);
  const owned = tasks.filter((task) => task.owner === member);
  const hours = owned.reduce((sum, task) => sum + task.hours, 0);
  const capacity = member === "江澈" ? 30 : undefined;
  const blockedHours = owned
    .filter((task) => task.status === "已阻塞")
    .reduce((sum, task) => sum + task.hours, 0);
  return (
    <div className="context-page">
      <header className="page-head">
        <div>
          <div className="eyebrow">团队 / 成员详情</div>
          <h1>成员详情</h1>
          <p className="muted">查看成员的项目、工作安排与可用容量</p>
        </div>
        <span className="badge">示例数据</span>
      </header>
      <div className="context-layout">
        <aside className="panel context-list">
          <h2>团队成员</h2>
          {members.map((name) => (
            <button
              key={name}
              className={`context-choice ${member === name ? "is-active" : ""}`}
              onClick={() => {
                setMember(name);
                navigate("member", name);
              }}
              aria-pressed={member === name}
            >
              <span className="context-avatar">{name.slice(0, 1)}</span>
              <span>{name}</span>
              <span className="muted">›</span>
            </button>
          ))}
        </aside>
        <section className="context-main">
          <div className="panel context-summary">
            <div>
              <div className="eyebrow">成员详情</div>
              <h2>{member}</h2>
              <p className="muted">本周工作安排 · 示例容量</p>
            </div>
            <div className="context-stat">
              <strong>
                {hours} / {capacity ?? "未提供"} 小时
              </strong>
              <span className="muted">预计工作量 / 可用容量</span>
            </div>
          </div>
          <div className="notice">
            已阻塞预计工时：{blockedHours}{" "}
            小时。容量为示例值；工作负载还需结合复杂度、任务依赖和实际可用时间判断。
          </div>
          <section className="panel context-section">
            <div className="context-heading">
              <div>
                <h2>当前任务</h2>
                <p className="muted">按负责人关联的示例任务</p>
              </div>
              <button className="btn" onClick={() => navigate("tasks")}>
                查看任务看板
              </button>
            </div>
            {owned.length === 0 ? (
              <p className="muted">暂无关联任务，可在任务看板查看团队安排。</p>
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>任务</th>
                      <th>所属项目</th>
                      <th>状态</th>
                      <th>预计工时</th>
                      <th>截止日期</th>
                      <th>依赖与阻塞</th>
                    </tr>
                  </thead>
                  <tbody>
                    {owned.map((task) => (
                      <tr key={task.id}>
                        <td>
                          <button
                            className="context-link"
                            onClick={() => navigate("tasks", task.id)}
                          >
                            {task.title}
                          </button>
                        </td>
                        <td>
                          <button
                            className="context-link"
                            onClick={() => navigate("project", task.projectId)}
                          >
                            {projects[task.projectId] ?? task.projectId}
                          </button>
                        </td>
                        <td>{task.status}</td>
                        <td>{task.hours} 小时</td>
                        <td>{task.deadline}</td>
                        <td>
                          {task.dependencies
                            ? task.dependencies.length
                              ? `依赖：${task.dependencies.map((id) => tasks.find((entry) => entry.id === id)?.title ?? id).join("、")}`
                              : "无前置依赖"
                            : "依赖信息未提供"}
                          {task.blocker ? `；${task.blocker}` : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <div className="actions">
            <button className="btn" onClick={() => navigate("reports", member)}>
              查看成员周报
            </button>
            <button className="btn" onClick={() => navigate("planning")}>
              查看周计划
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

type RiskKind = "问题" | "风险" | "决策";
const riskItems: {
  id: string;
  kind: RiskKind;
  title: string;
  project: string;
  description: string;
  owner: string;
}[] = [
  {
    id: "issue",
    kind: "问题",
    title: "联调环境尚未开放",
    project: "游戏中心",
    description: "联调环境尚未开放，登录与重连验证受到阻塞。",
    owner: "许知远",
  },
  {
    id: "decision",
    kind: "决策",
    title: "大厅入口发布范围",
    project: "社交游戏平台",
    description: "确认大厅入口的发布范围和相关安排。",
    owner: "林禾",
  },
  {
    id: "risk",
    kind: "风险",
    title: "灰度窗口可能缩短",
    project: "游戏服务器基础设施",
    description: "灰度窗口可能缩短，需跟进安排及影响。",
    owner: "宋遥",
  },
];

export function RisksView({
  focus,
  navigate,
  issueClosed,
  issueHistory,
  onIssueClosed,
}: ContextProps) {
  const [filter, setFilter] = useState<"全部" | RiskKind>("全部");
  const [selected, setSelected] = useState(
    riskItems.some((entry) => entry.id === focus) ? focus! : "issue",
  );
  useEffect(() => {
    if (focus && riskItems.some((entry) => entry.id === focus)) {
      setFilter("全部");
      setSelected(focus);
    }
  }, [focus]);
  const [evidence, setEvidence] = useState("");
  const [feedback, setFeedback] = useState("");
  const visible = riskItems.filter(
    (item) => filter === "全部" || item.kind === filter,
  );
  const item = riskItems.find((entry) => entry.id === selected) ?? riskItems[0];
  function chooseFilter(next: "全部" | RiskKind) {
    setFilter(next);
    const first = riskItems.find(
      (entry) => next === "全部" || entry.kind === next,
    );
    if (first) setSelected(first.id);
    setFeedback("");
  }
  function toggleIssue() {
    if (!issueClosed && !evidence.trim()) {
      setFeedback("请先填写人工验证依据，再关闭问题。");
      return;
    }
    onIssueClosed(!issueClosed, issueClosed ? "人工重新打开" : evidence.trim());
    setFeedback(
      issueClosed
        ? "示例问题已重新打开。"
        : "已根据输入的人工验证依据关闭示例问题。",
    );
    setEvidence("");
  }
  return (
    <div className="context-page">
      <header className="page-head">
        <div>
          <div className="eyebrow">管理 / 风险与问题</div>
          <h1>风险与问题</h1>
          <p className="muted">区分尚未发生的风险、已发生的问题与待决策事项</p>
        </div>
        <span className="badge">示例数据</span>
      </header>
      <div className="context-filters" aria-label="筛选类型">
        {(["全部", "问题", "风险", "决策"] as const).map((kind) => (
          <button
            className={`btn ${filter === kind ? "primary" : ""}`}
            key={kind}
            aria-pressed={filter === kind}
            onClick={() => chooseFilter(kind)}
          >
            {kind}
          </button>
        ))}
      </div>
      <div className="context-layout">
        <section className="panel context-list">
          <h2>事项列表</h2>
          {visible.map((entry) => (
            <button
              key={entry.id}
              className={`context-risk-choice ${selected === entry.id ? "is-active" : ""}`}
              onClick={() => {
                setSelected(entry.id);
                setFeedback("");
              }}
              aria-pressed={selected === entry.id}
            >
              <span
                className={`context-kind ${entry.kind === "问题" ? "problem" : "attention"}`}
              >
                {entry.kind}
              </span>
              <span>
                <strong>{entry.title}</strong>
                <small>
                  {entry.project} ·{" "}
                  {entry.id === "issue"
                    ? issueClosed
                      ? "已关闭"
                      : "处理中"
                    : "待跟进"}
                </small>
              </span>
            </button>
          ))}
        </section>
        <section className="panel context-section">
          <div className="context-heading">
            <div>
              <span
                className={`context-kind ${item.kind === "问题" ? "problem" : "attention"}`}
              >
                {item.kind}
              </span>
              <h2>{item.title}</h2>
            </div>
            <span className="badge">
              {item.id === "issue"
                ? issueClosed
                  ? "已关闭"
                  : "处理中"
                : "待跟进"}
            </span>
          </div>
          <p>{item.description}</p>
          <dl className="context-details">
            <div>
              <dt>所属项目</dt>
              <dd>{item.project}</dd>
            </div>
            <div>
              <dt>负责人</dt>
              <dd>{item.owner}</dd>
            </div>
            <div>
              <dt>影响与跟进</dt>
              <dd>
                {item.kind === "问题"
                  ? "可能影响联调与后续验收"
                  : "需负责人持续确认"}
              </dd>
            </div>
          </dl>
          {item.id === "issue" && (
            <div className="context-validation">
              <h3>人工验证</h3>
              <p className="muted">
                演示授权人员核对修复结果后关闭；关闭状态和验证历史在页面间共享，刷新后不保留。
              </p>
              {!issueClosed && (
                <>
                  <label htmlFor="issue-evidence">验证依据</label>
                  <textarea
                    id="issue-evidence"
                    value={evidence}
                    onChange={(event) => setEvidence(event.target.value)}
                    placeholder="例如：已核对接口联调及验收记录"
                  />
                </>
              )}
              <div className="actions">
                <button className="btn primary" onClick={toggleIssue}>
                  {issueClosed ? "重新打开问题" : "确认验证并关闭"}
                </button>
                <button
                  className="btn"
                  onClick={() => navigate("project", "center")}
                >
                  查看关联项目
                </button>
                <button
                  className="btn"
                  onClick={() => navigate("reports", "江澈")}
                >
                  查看江澈周报
                </button>
                <button
                  className="btn"
                  onClick={() => navigate("tasks", "login")}
                >
                  查看登录任务
                </button>
              </div>
              <h3>验证历史</h3>
              {issueHistory.length ? (
                <ol>
                  {issueHistory.map((record, index) => (
                    <li key={index}>
                      {record.closed ? "已关闭" : "已重新打开"}：
                      {record.evidence}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="muted">暂无验证记录。</p>
              )}
              {feedback && <p role="status">{feedback}</p>}
            </div>
          )}
          {item.id !== "issue" && (
            <button
              className="btn"
              onClick={() =>
                navigate("project", item.id === "risk" ? "infra" : "social")
              }
            >
              查看关联项目
            </button>
          )}
        </section>
      </div>
    </div>
  );
}

export function CopilotView({ tasks, navigate, issueClosed }: ContextProps) {
  const login = tasks.find((task) => task.id === "login");
  const pending = tasks.filter(
    (task) => !["已完成", "已验收", "已取消"].includes(task.status),
  );
  return (
    <div className="context-page">
      <header className="page-head">
        <div>
          <div className="eyebrow">工作空间 / AI 管理助手</div>
          <h1>AI 管理助手</h1>
          <p className="muted">结合当前示例工作记录，辅助查看需要关注的事项</p>
        </div>
        <span className="badge">示例数据</span>
      </header>
      <div className="notice">
        以下为基于本地示例状态的预设分析，没有调用真实模型，也不会自动写入业务数据；结论需人工核实。
      </div>
      <section className="panel context-section context-ai">
        <div className="eyebrow">示例分析 · 当前工作状态</div>
        <h2>
          {issueClosed
            ? "联调问题已关闭，建议复核后续交付"
            : "联调环境尚未开放，需要持续跟进"}
        </h2>
        <p>
          {issueClosed
            ? "当前示例问题标记为已关闭，请结合验收记录确认后续里程碑。"
            : "联调环境尚未开放，登录与重连验证受阻；建议协调环境并核实开放依据，再决定是否关闭。"}
        </p>
        <p>
          当前共有 {pending.length} 项未标记完成或取消的示例任务
          {login
            ? `；“${login.title}”状态为${login.status}。`
            : "；未找到登录任务记录。"}
        </p>
        <p className="muted">
          不确定性：示例分析只反映当前页面内的数据，不代表真实进度或完整工作负载。
        </p>
      </section>
      <section className="panel context-section">
        <h2>查看来源与核实</h2>
        <p className="muted">打开关联记录，确认原文、项目进展与问题状态。</p>
        <div className="context-sources">
          <button
            className="context-source"
            onClick={() => navigate("reports", "江澈")}
          >
            <strong>成员周报 · 江澈</strong>
            <span>查看原文与提取结果 →</span>
          </button>
          <button
            className="context-source"
            onClick={() => navigate("project", "center")}
          >
            <strong>游戏中心项目</strong>
            <span>查看项目和里程碑 →</span>
          </button>
          <button
            className="context-source"
            onClick={() => navigate("risks", "issue")}
          >
            <strong>风险与问题</strong>
            <span>查看联调问题及人工验证 →</span>
          </button>
        </div>
      </section>
    </div>
  );
}
