export type TaskStatus =
  | "待开始"
  | "进行中"
  | "已阻塞"
  | "审核中"
  | "已验收"
  | "已取消";
export interface Task {
  id: string;
  title: string;
  owner: string;
  projectId: string;
  status: TaskStatus;
  hours: number;
  deadline: string;
  criteria: string;
  dependencies: string[];
  blocker?: string;
  sourceNote?: string;
}
export interface PlanItem {
  taskId: string;
  expected: string;
  deadline: string;
  criteria: string;
}
export interface PlanSnapshot {
  version: number;
  publishedAt: string;
  items: (PlanItem & { title: string; owner: string; status: TaskStatus })[];
}
export interface Submission {
  id: number;
  taskId: string;
  evidence: string;
  description: string;
  submittedAt: string;
  status: "待验收" | "已退回" | "已验收";
  reason?: string;
  reviewer?: string;
  reviewedAt?: string;
}
export interface Delivery {
  taskId: string;
  evidence: string;
  description: string;
  owner: string;
  reviewer: string;
  acceptedAt: string;
  submissionId: number;
}
export interface ComparisonRow {
  taskId: string;
  title: string;
  expected: string;
  deadline: string;
  result: "按期验收" | "延期验收" | "未完成";
  evidence: string;
  reason: string;
}
export interface Comparison {
  planVersion: number;
  cutoff: string;
  rows: ComparisonRow[];
}
export interface PlanningState {
  tasks: Task[];
  planItems: PlanItem[];
  snapshots: PlanSnapshot[];
  submissions: Submission[];
  deliveries: Delivery[];
  comparison: Comparison | null;
  carryForwards: {
    taskId: string;
    sourceVersion: number;
    reason: string;
    nextWeek: string;
  }[];
  events: { id: number; taskId?: string; text: string }[];
  revision: number;
}
export const PROJECT_NAMES: Record<string, string> = {
  center: "游戏中心",
  social: "社交游戏平台",
  infra: "游戏服务器基础设施",
};
export const WEEK = {
  start: "2026-11-23",
  end: "2026-11-29",
  cutoff: "2026-11-30T00:00:00+08:00",
  timezone: "Asia/Shanghai",
};
export const DEMO_NOW = "2026-11-26T16:00:00+08:00";

export function createPlanning(): PlanningState {
  return {
    tasks: [
      {
        id: "login",
        title: "验证登录与重连路径",
        owner: "江澈",
        projectId: "center",
        status: "已阻塞",
        hours: 8,
        deadline: "2026-11-27",
        criteria: "登录、断线重连与异常回退均有测试记录",
        dependencies: [],
        blocker: "联调环境尚未开放，许知远协调环境资源",
        sourceNote:
          "11.24 江澈提交了登录联调测试场景；这项准备工作不代表登录与重连验证已经验收。",
      },
      {
        id: "lobby",
        title: "大厅入口原型评审",
        owner: "林禾",
        projectId: "social",
        status: "进行中",
        hours: 12,
        deadline: "2026-11-26",
        criteria: "有签认的大厅入口评审记录",
        dependencies: [],
      },
      {
        id: "load",
        title: "限流配置压测",
        owner: "宋遥",
        projectId: "infra",
        status: "已验收",
        hours: 8,
        deadline: "2026-11-24",
        criteria: "压测记录包含并发配置与异常恢复结果",
        dependencies: [],
      },
      {
        id: "fallback",
        title: "复核异常回退记录",
        owner: "林禾",
        projectId: "center",
        status: "待开始",
        hours: 4,
        deadline: "2026-11-29",
        criteria: "复核登录验收记录并签认异常回退结果",
        dependencies: ["login"],
      },
    ],
    planItems: [
      {
        taskId: "login",
        expected: "登录与重连测试记录",
        deadline: "2026-11-27",
        criteria: "登录、断线重连与异常回退均有测试记录",
      },
      {
        taskId: "load",
        expected: "限流压测记录",
        deadline: "2026-11-24",
        criteria: "压测记录包含并发配置与异常恢复结果",
      },
    ],
    snapshots: [],
    submissions: [
      {
        id: 1,
        taskId: "load",
        evidence: "示例压测记录：并发配置与异常恢复复核通过",
        description: "完成限流配置验证",
        submittedAt: "2026-11-24T10:00:00+08:00",
        status: "已验收",
        reviewer: "许知远",
        reviewedAt: "2026-11-24T15:00:00+08:00",
      },
    ],
    deliveries: [
      {
        taskId: "load",
        evidence: "示例压测记录：并发配置与异常恢复复核通过",
        description: "完成限流配置验证",
        owner: "宋遥",
        reviewer: "许知远",
        acceptedAt: "2026-11-24T15:00:00+08:00",
        submissionId: 1,
      },
    ],
    comparison: null,
    carryForwards: [],
    events: [{ id: 1, text: "已载入虚构示例；大厅入口尚未引用到本周计划" }],
    revision: 0,
  };
}

function requireText(value: string, label: string): string {
  const text = value.trim();
  if (!text) throw new Error(`请填写${label}`);
  if (text.length > 4000) throw new Error(`${label}不能超过 4000 字`);
  return text;
}
function taskOf(state: PlanningState, id: string): Task {
  const task = state.tasks.find((t) => t.id === id);
  if (!task) throw new Error("任务不存在，请返回任务列表");
  return task;
}
function change(
  state: PlanningState,
  text: string,
  patch: Partial<PlanningState>,
  taskId?: string,
): PlanningState {
  return {
    ...state,
    ...patch,
    revision: state.revision + 1,
    events: [...state.events, { id: state.events.length + 1, taskId, text }],
  };
}
function ready(state: PlanningState, task: Task) {
  const missing = task.dependencies.filter(
    (id) => state.tasks.find((t) => t.id === id)?.status !== "已验收",
  );
  if (missing.length)
    throw new Error(
      `前置任务尚未验收：${missing.map((id) => state.tasks.find((t) => t.id === id)?.title ?? id).join("、")}`,
    );
}
function validDate(value: string) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new Error("请填写有效截止日期");
}
function validTime(value: string) {
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    Number.isNaN(Date.parse(value))
  )
    throw new Error("记录时间无效，请填写有效日期");
  validDate(value.slice(0, 10));
}

export function referenceTask(
  state: PlanningState,
  taskId: string,
): PlanningState {
  const task = taskOf(state, taskId);
  if (state.planItems.some((item) => item.taskId === taskId))
    throw new Error("该任务已引用，请查看原计划条目");
  if (state.comparison) throw new Error("本周已完成周期核对，请结转到下周");
  return change(
    state,
    `引用已有任务：${task.title}`,
    {
      planItems: [
        ...state.planItems,
        {
          taskId,
          expected: task.title,
          deadline: task.deadline,
          criteria: task.criteria,
        },
      ],
    },
    taskId,
  );
}
export function updatePlanItem(
  state: PlanningState,
  taskId: string,
  patch: Pick<PlanItem, "expected" | "deadline" | "criteria">,
): PlanningState {
  taskOf(state, taskId);
  if (state.comparison) throw new Error("周期核对后不能改写本周计划");
  if (!state.planItems.some((i) => i.taskId === taskId))
    throw new Error("请先引用任务");
  validDate(patch.deadline);
  if (patch.deadline < WEEK.start || patch.deadline > WEEK.end)
    throw new Error("本周计划截止日期须在 11.23—11.29 内");
  const item = {
    taskId,
    expected: requireText(patch.expected, "预期交付"),
    deadline: patch.deadline,
    criteria: requireText(patch.criteria, "验收标准"),
  };
  return change(
    state,
    "已更新计划草稿；已发布快照保持不变",
    { planItems: state.planItems.map((i) => (i.taskId === taskId ? item : i)) },
    taskId,
  );
}
export function publishPlan(
  state: PlanningState,
  expectedRevision = state.revision,
  at = DEMO_NOW,
): PlanningState {
  if (expectedRevision !== state.revision)
    throw new Error("版本冲突，请核对当前草稿后重新发布");
  if (state.comparison) throw new Error("本周已完成周期核对，不能重新发布");
  if (!state.planItems.length) throw new Error("请先引用至少一个任务");
  validTime(at);
  const snapshot: PlanSnapshot = {
    version: state.snapshots.length + 1,
    publishedAt: at,
    items: state.planItems.map((i) => {
      const task = taskOf(state, i.taskId);
      requireText(i.expected, "预期交付");
      requireText(i.criteria, "验收标准");
      validDate(i.deadline);
      if (i.deadline < WEEK.start || i.deadline > WEEK.end)
        throw new Error("本周计划截止日期须在 11.23—11.29 内");
      return {
        ...i,
        title: task.title,
        owner: task.owner,
        status: task.status,
      };
    }),
  };
  return change(
    state,
    `已发布本周计划 v${snapshot.version}，冻结 ${snapshot.items.length} 项承诺`,
    { snapshots: [...state.snapshots, snapshot] },
  );
}
export function changeTaskStatus(
  state: PlanningState,
  taskId: string,
  status: "待开始" | "进行中" | "已阻塞",
  reason = "",
): PlanningState {
  const task = taskOf(state, taskId);
  if (
    task.status === "审核中" ||
    task.status === "已验收" ||
    task.status === "已取消"
  )
    throw new Error("该任务须通过交付审核流程变更状态");
  if (status === "进行中") ready(state, task);
  const blocker =
    status === "已阻塞" ? requireText(reason, "阻塞原因") : undefined;
  return change(
    state,
    `${task.title}：${status}${blocker ? `，${blocker}` : ""}`,
    {
      tasks: state.tasks.map((t) =>
        t.id === taskId ? { ...t, status, blocker } : t,
      ),
    },
    taskId,
  );
}
export function submitDelivery(
  state: PlanningState,
  taskId: string,
  evidence: string,
  description: string,
  at = DEMO_NOW,
): PlanningState {
  const task = taskOf(state, taskId);
  if (task.status !== "进行中")
    throw new Error("只有进行中的任务可以提交交付；请先处理阻塞或开始任务");
  ready(state, task);
  validTime(at);
  const submission: Submission = {
    id: Math.max(0, ...state.submissions.map((s) => s.id)) + 1,
    taskId,
    evidence: requireText(evidence, "交付凭据"),
    description: requireText(description, "交付说明"),
    submittedAt: at,
    status: "待验收",
  };
  return change(
    state,
    `${task.owner}已提交${task.title}，等待许知远验收`,
    {
      tasks: state.tasks.map((t) =>
        t.id === taskId ? { ...t, status: "审核中" } : t,
      ),
      submissions: [...state.submissions, submission],
    },
    taskId,
  );
}
export function reviewDelivery(
  state: PlanningState,
  submissionId: number,
  accepted: boolean,
  reason = "",
  at = DEMO_NOW,
): PlanningState {
  const submission = state.submissions.find((s) => s.id === submissionId);
  if (!submission || submission.status !== "待验收")
    throw new Error("该提交已处理或不存在，请回读最新记录");
  const task = taskOf(state, submission.taskId);
  if (task.status !== "审核中") throw new Error("任务状态已变化，请重新核对");
  validTime(at);
  if (Date.parse(at) < Date.parse(submission.submittedAt))
    throw new Error("验收时间不能早于提交时间");
  if (accepted) ready(state, task);
  else requireText(reason, "退回理由");
  const reviewed: Submission = {
    ...submission,
    status: accepted ? "已验收" : "已退回",
    reason: accepted ? undefined : reason.trim(),
    reviewer: "许知远",
    reviewedAt: at,
  };
  return change(
    state,
    accepted
      ? `许知远验收通过：${task.title}，成果归属${task.owner}`
      : `许知远退回：${task.title}；${reason.trim()}`,
    {
      tasks: state.tasks.map((t) =>
        t.id === task.id ? { ...t, status: accepted ? "已验收" : "进行中" } : t,
      ),
      submissions: state.submissions.map((s) =>
        s.id === submissionId ? reviewed : s,
      ),
      deliveries: accepted
        ? [
            ...state.deliveries,
            {
              taskId: task.id,
              evidence: submission.evidence,
              description: submission.description,
              owner: task.owner,
              reviewer: "许知远",
              acceptedAt: at,
              submissionId,
            },
          ]
        : state.deliveries,
    },
    task.id,
  );
}
export function comparePlan(
  state: PlanningState,
  version: number,
): ComparisonRow[] {
  const snapshot = state.snapshots.find((s) => s.version === version);
  if (!snapshot) throw new Error("请先发布周计划");
  return snapshot.items.map((item) => {
    const task = taskOf(state, item.taskId);
    const delivery = state.deliveries.find(
      (d) =>
        d.taskId === item.taskId &&
        Date.parse(d.acceptedAt) >=
          Date.parse(`${WEEK.start}T00:00:00+08:00`) &&
        Date.parse(d.acceptedAt) < Date.parse(WEEK.cutoff),
    );
    const late =
      delivery &&
      Date.parse(delivery.acceptedAt) >=
        Date.parse(`${item.deadline}T00:00:00+08:00`) + 86400000;
    return {
      taskId: item.taskId,
      title: item.title,
      expected: item.expected,
      deadline: item.deadline,
      result: delivery ? (late ? "延期验收" : "按期验收") : "未完成",
      evidence: delivery?.evidence ?? "尚无截止时点前的验收凭据",
      reason: delivery
        ? late
          ? "验收时间晚于计划截止日"
          : ""
        : (task.blocker ?? "待补充未完成原因"),
    };
  });
}
export function closeComparison(
  state: PlanningState,
  reasons: Record<string, string>,
): PlanningState {
  if (state.comparison) throw new Error("本周核对已冻结，请查看历史结果");
  const snapshot = state.snapshots.at(-1);
  if (!snapshot) throw new Error("请先发布周计划");
  if (
    JSON.stringify(
      snapshot.items.map(({ taskId, expected, deadline, criteria }) => ({
        taskId,
        expected,
        deadline,
        criteria,
      })),
    ) !== JSON.stringify(state.planItems)
  )
    throw new Error("草稿已有变更，请先发布新版本再核对");
  const rows = comparePlan(state, snapshot.version).map((row) =>
    row.result === "未完成"
      ? {
          ...row,
          reason: requireText(
            reasons[row.taskId] ?? "",
            `「${row.title}」未完成原因`,
          ),
        }
      : row,
  );
  return change(state, `已冻结 v${snapshot.version} 周期末对比（示例回放）`, {
    comparison: { planVersion: snapshot.version, cutoff: WEEK.cutoff, rows },
  });
}
export function carryForward(
  state: PlanningState,
  taskId: string,
): PlanningState {
  const row = state.comparison?.rows.find((r) => r.taskId === taskId);
  if (!row || row.result !== "未完成")
    throw new Error("只可结转已核对的未完成计划");
  if (state.carryForwards.some((c) => c.taskId === taskId))
    throw new Error("该任务已结转，请查看下周引用");
  return change(
    state,
    `已将${row.title}引用到 11.30—12.06；原周结果保持未完成`,
    {
      carryForwards: [
        ...state.carryForwards,
        {
          taskId,
          sourceVersion: state.comparison!.planVersion,
          reason: row.reason,
          nextWeek: "2026-11-30",
        },
      ],
    },
    taskId,
  );
}
