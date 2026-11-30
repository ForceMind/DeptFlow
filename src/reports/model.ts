export const reportMembers = ["江澈", "林禾", "宋遥", "许知远"] as const;
export const reportKinds = ["department", "manager", "internal"] as const;
export type ReportKind = (typeof reportKinds)[number];
export const reportTitles: Record<ReportKind, string> = {
  department: "部门工作周报",
  manager: "负责人个人周报",
  internal: "内部管理分析报告",
};
export type ReportTask = {
  id: string;
  title: string;
  owner: string;
  projectId: string;
  status: string;
};
export type ReportSource = {
  id: string;
  member: string;
  version: number;
  raw: string;
  batch: string;
};
export type Finding = {
  id: string;
  sourceId: string;
  paragraph: number;
  text: string;
  kind: "成果与进展" | "阻塞与协调" | "下周计划";
  decision: "pending" | "confirmed" | "deferred";
  taskId: string;
};
export type ReportSnapshot = {
  version: number;
  content: string;
  inputRevision: number;
  evidenceFingerprint: string;
  reviewer: string;
};
export type ReportDocument = {
  content: string;
  version: number;
  inputRevision: number;
  evidenceFingerprint: string;
  approved: ReportSnapshot[];
};
export type ReportsState = {
  sources: ReportSource[];
  findings: Finding[];
  revision: number;
  batch: number;
  managerEvidence: string;
  reports: Record<ReportKind, ReportDocument>;
};

const emptyDocument = (): ReportDocument => ({
  content: "",
  version: 0,
  inputRevision: 0,
  evidenceFingerprint: "[]",
  approved: [],
});
export function deliveryFingerprint(
  deliveries: { taskId: string; evidence: string }[],
): string {
  return JSON.stringify(
    deliveries
      .map((item) => [item.taskId, item.evidence])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}
export function latestSources(state: ReportsState): ReportSource[] {
  return state.sources.filter(
    (source) =>
      !state.sources.some(
        (next) =>
          next.member === source.member && next.version > source.version,
      ),
  );
}
export function activeFindings(state: ReportsState): Finding[] {
  const ids = new Set(latestSources(state).map((source) => source.id));
  return state.findings.filter((finding) => ids.has(finding.sourceId));
}
export function submittedMembers(state: ReportsState): string[] {
  return latestSources(state).map((source) => source.member);
}
export function classifyParagraph(text: string): Finding["kind"] {
  if (/下周|下一步|下阶段/.test(text)) return "下周计划";
  if (/阻塞|没开|未开放|无法|延期|风险|不足|协调|没法|未完成/.test(text))
    return "阻塞与协调";
  return "成果与进展";
}
export function suggestTask(
  text: string,
  member: string,
  tasks: ReportTask[],
): string {
  const own = tasks.filter((task) => task.owner === member);
  const keys: Record<string, RegExp> = {
    login: /登录|重连|联调环境/,
    lobby: /大厅|原型/,
    load: /限流|压测/,
  };
  return own.find((task) => keys[task.id]?.test(text))?.id ?? "";
}
export function saveSources(
  state: ReportsState,
  inputs: { member: string; raw: string }[],
  tasks: ReportTask[],
): ReportsState {
  if (
    !inputs.length ||
    inputs.some(
      (input) =>
        !reportMembers.includes(
          input.member as (typeof reportMembers)[number],
        ) || !input.raw.trim(),
    )
  )
    throw new Error("请选择成员并填写非空周报原文。");
  if (new Set(inputs.map((input) => input.member)).size !== inputs.length)
    throw new Error("同一批次不可重复录入同一成员。");
  for (const input of inputs) {
    if (
      latestSources(state).some(
        (source) =>
          source.member === input.member && source.raw === input.raw.trim(),
      )
    )
      throw new Error(
        `${input.member}的原文与最新版本相同，无需重复保存。请修改内容，或直接核对已有版本。`,
      );
  }
  const batch = state.batch + 1;
  const sources: ReportSource[] = [];
  const findings: Finding[] = [];
  for (const input of inputs) {
    const version =
      Math.max(
        0,
        ...state.sources
          .filter((source) => source.member === input.member)
          .map((source) => source.version),
      ) + 1;
    const source: ReportSource = {
      id: `${input.member}-v${version}`,
      member: input.member,
      version,
      raw: input.raw.trim(),
      batch: `B${String(batch).padStart(3, "0")}`,
    };
    sources.push(source);
    source.raw
      .split(/\n/)
      .filter((line) => line.trim())
      .forEach((line, index) => {
        const text = line.trim();
        findings.push({
          id: `${source.id}-p${index + 1}`,
          sourceId: source.id,
          paragraph: index + 1,
          text,
          kind: classifyParagraph(text),
          decision: "pending",
          taskId: suggestTask(text, source.member, tasks),
        });
      });
  }
  return {
    ...state,
    sources: [...state.sources, ...sources],
    findings: [...state.findings, ...findings],
    revision: state.revision + 1,
    batch,
  };
}
export function parseBatch(text: string): { member: string; raw: string }[] {
  const blocks = text
    .trim()
    .split(/(?=^##\s+)/m)
    .filter(Boolean);
  if (!blocks.length) throw new Error("请按“## 成员姓名”分段填写。");
  return blocks.map((block) => {
    const [heading = "", ...lines] = block.split("\n");
    const member = heading.replace(/^##\s+/, "").trim();
    if (!heading.startsWith("## "))
      throw new Error("每位成员请以“## 成员姓名”开头。");
    return { member, raw: lines.join("\n").trim() };
  });
}
export function reviewFinding(
  state: ReportsState,
  id: string,
  decision: Finding["decision"],
  taskId: string,
): ReportsState {
  if (!activeFindings(state).some((finding) => finding.id === id))
    throw new Error("原文已更新，请核对最新提取项。");
  return {
    ...state,
    revision: state.revision + 1,
    findings: state.findings.map((finding) =>
      finding.id === id ? { ...finding, decision, taskId } : finding,
    ),
  };
}
export function setManagerEvidence(
  state: ReportsState,
  evidence: string,
): ReportsState {
  return { ...state, managerEvidence: evidence, revision: state.revision + 1 };
}
function citation(state: ReportsState, finding: Finding): string {
  const source = state.sources.find((item) => item.id === finding.sourceId)!;
  return `${source.member}周报 v${source.version} · 段落 ${String(finding.paragraph).padStart(2, "0")} · ${source.batch}${finding.taskId ? ` · 关联任务 ${finding.taskId}` : ""}`;
}
export function generateReport(
  state: ReportsState,
  kind: ReportKind,
  deliveries: { taskId: string; evidence: string }[] = [],
): ReportsState {
  if (!latestSources(state).length) throw new Error("请先录入成员周报。");
  const items = activeFindings(state);
  const confirmed = items.filter((item) => item.decision === "confirmed");
  const list = (rows: Finding[]) =>
    rows.length
      ? rows
          .map(
            (item) =>
              `- ${item.decision === "confirmed" ? "" : item.decision === "deferred" ? "[暂缓核实] " : "[待核实] "}${item.text}\n  来源：${citation(state, item)}`,
          )
          .join("\n")
      : "- 暂无已核对记录。";
  const risks = items.filter((item) => item.kind === "阻塞与协调");
  const uncertainties = items.filter((item) => item.decision !== "confirmed");
  const shared = `\n\n## 重大阻塞与风险\n${list(risks)}\n\n## 待核实与暂缓项\n${uncertainties.length ? uncertainties.map((item) => `- [${item.decision === "deferred" ? "暂缓" : "待核对"}] ${item.text}\n  来源：${citation(state, item)}`).join("\n") : "- 当前提取项均已人工核对。"}`;
  const deliveryText = deliveries.length
    ? deliveries
        .map(
          (delivery) =>
            `- 任务 ${delivery.taskId}：${delivery.evidence}（来源：任务交付验收记录）`,
        )
        .join("\n")
    : "- 暂无已验收交付证据；成员自述不等于交付验收。";
  let body: string;
  if (kind === "manager")
    body = `## 负责人实际管理行动（人工录入依据）\n${state.managerEvidence.trim() || "暂无独立贡献依据，不能将团队成果归为负责人个人贡献。"}\n\n## 团队成果（保留成员归属）\n${list(confirmed.filter((item) => item.kind === "成果与进展"))}\n\n## 下一阶段协调工作\n${list(confirmed.filter((item) => item.kind === "下周计划"))}`;
  else if (kind === "internal")
    body = `> 内部管理材料：含阻塞、计划偏差和资源判断，导出后请核对接收范围。\n\n## 需介入事项\n${list(risks)}\n\n## 计划与交付证据\n${deliveryText}\n\n## 管理判断边界\n仅展示本周来源，尚无跨周趋势证据；不据此评价个人绩效。`;
  else
    body = `## 部门成果与项目进展\n${list(confirmed.filter((item) => item.kind === "成果与进展"))}\n\n## 已验收交付\n${deliveryText}\n\n## 下周计划\n${list(confirmed.filter((item) => item.kind === "下周计划"))}`;
  const content = `# ${reportTitles[kind]}\n\n2026 W48 · 11.23–11.29 · 示例数据\n\n本地规则整理草稿；来源 ${latestSources(state).length} 位成员，须人工审核。\n\n${body}${shared}\n\n## 来源版本清单\n${latestSources(
    state,
  )
    .map(
      (source) =>
        `- ${source.member} · 原文 v${source.version} · ${source.batch}`,
    )
    .join("\n")}`;
  const doc = state.reports[kind];
  return {
    ...state,
    reports: {
      ...state.reports,
      [kind]: {
        ...doc,
        content,
        version: doc.version + 1,
        inputRevision: state.revision,
        evidenceFingerprint: deliveryFingerprint(deliveries),
      },
    },
  };
}
export function editReport(
  state: ReportsState,
  kind: ReportKind,
  content: string,
): ReportsState {
  const doc = state.reports[kind];
  return {
    ...state,
    reports: {
      ...state.reports,
      [kind]: { ...doc, content, version: doc.version + 1 },
    },
  };
}
export function approveReport(
  state: ReportsState,
  kind: ReportKind,
  deliveries: { taskId: string; evidence: string }[] = [],
): ReportsState {
  const doc = state.reports[kind];
  if (!doc.content.trim()) throw new Error("请先生成并保存报告草稿。");
  if (doc.inputRevision !== state.revision)
    throw new Error("来源或核对结果已更新，请重新生成草稿后审核。");
  if (doc.evidenceFingerprint !== deliveryFingerprint(deliveries))
    throw new Error("交付验收证据已变化，请重新生成草稿后审核。");
  if (activeFindings(state).some((item) => item.decision === "pending"))
    throw new Error("仍有待核对提取项，请逐项确认或明确暂缓后再审核。");
  if (doc.approved.some((snapshot) => snapshot.version === doc.version))
    return state;
  const snapshot: ReportSnapshot = {
    version: doc.version,
    content: doc.content,
    inputRevision: doc.inputRevision,
    evidenceFingerprint: doc.evidenceFingerprint,
    reviewer: "许知远（示例）",
  };
  return {
    ...state,
    reports: {
      ...state.reports,
      [kind]: { ...doc, approved: [...doc.approved, snapshot] },
    },
  };
}
export function exportApproved(
  state: ReportsState,
  kind: ReportKind,
  version?: number,
): string {
  const snapshots = state.reports[kind].approved;
  const approved =
    version === undefined
      ? snapshots[snapshots.length - 1]
      : snapshots.find((item) => item.version === version);
  if (!approved) throw new Error("该报告尚无已审核版本，不能导出。");
  return `${approved.content}\n\n---\n已人工审核 · v${approved.version} · ${approved.reviewer}\n来源快照版本 ${approved.inputRevision}\n`;
}
export function createReports(): ReportsState {
  const state: ReportsState = {
    sources: [],
    findings: [],
    revision: 0,
    batch: 0,
    managerEvidence: "",
    reports: {
      department: emptyDocument(),
      manager: emptyDocument(),
      internal: emptyDocument(),
    },
  };
  const tasks: ReportTask[] = [
    {
      id: "login",
      title: "验证登录与重连路径",
      owner: "江澈",
      projectId: "center",
      status: "blocked",
    },
    {
      id: "lobby",
      title: "大厅入口原型评审",
      owner: "林禾",
      projectId: "social",
      status: "in-progress",
    },
    {
      id: "load",
      title: "限流配置压测",
      owner: "宋遥",
      projectId: "infra",
      status: "in-progress",
    },
  ];
  return saveSources(
    state,
    [
      {
        member: "江澈",
        raw: "本周交付：整理了游戏中心登录联调场景，已提交测试清单。\n阻塞与协调：联调环境还没开，登录和重连验证暂时没法做。请许知远协助找基础设施组确认开放时间。\n下周计划：环境就绪后，补齐断线重连与异常回退的验证。",
      },
      {
        member: "林禾",
        raw: "本周进展：大厅入口原型已提交评审，等待验收反馈。\n下周计划：根据评审意见完善大厅入口原型。",
      },
      {
        member: "宋遥",
        raw: "本周交付：限流配置压测已验收，依据为示例压测报告 L-48。\n下周计划：观察限流配置在峰值流量下的运行情况。",
      },
    ],
    tasks,
  );
}
