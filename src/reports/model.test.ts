import { describe, expect, it } from "vitest";
import {
  activeFindings,
  approveReport,
  createReports,
  editReport,
  exportApproved,
  generateReport,
  latestSources,
  parseBatch,
  reviewFinding,
  saveSources,
  setManagerEvidence,
  submittedMembers,
  type ReportTask,
} from "./model";

const tasks: ReportTask[] = [
  {
    id: "login",
    title: "验证登录与重连路径",
    owner: "江澈",
    projectId: "center",
    status: "blocked",
  },
];
const reviewed = () => {
  let state = createReports();
  for (const finding of activeFindings(state))
    state = reviewFinding(
      state,
      finding.id,
      finding.kind === "阻塞与协调" ? "deferred" : "confirmed",
      finding.taskId,
    );
  return state;
};

describe("成员周报原文与人工核对", () => {
  it("保留原文版本，修订后只采用最新来源且必须重新确认", () => {
    const original = createReports();
    const finding = activeFindings(original)[0]!;
    const confirmed = reviewFinding(original, finding.id, "confirmed", "login");
    const revised = saveSources(
      confirmed,
      [{ member: "江澈", raw: "阻塞与协调：登录联调环境仍未开放。" }],
      tasks,
    );
    expect(
      revised.sources.find((source) => source.id === finding.sourceId)?.raw,
    ).toBe(original.sources[0]!.raw);
    expect(
      latestSources(revised).find((source) => source.member === "江澈")
        ?.version,
    ).toBe(2);
    expect(
      activeFindings(revised).find((item) => item.sourceId === "江澈-v2")
        ?.decision,
    ).toBe("pending");
    expect(() =>
      reviewFinding(revised, finding.id, "confirmed", "login"),
    ).toThrow("原文已更新");
    expect(tasks[0]!.status).toBe("blocked");
    expect(submittedMembers(revised).sort()).toEqual(
      ["林禾", "江澈", "宋遥"].sort(),
    );
  });

  it("批次原子校验，不接收未知成员、空原文或重复成员", () => {
    const state = createReports();
    expect(() =>
      saveSources(
        state,
        parseBatch("## 宋遥\n已完成限流压测。\n## 未知成员\n其他。"),
        tasks,
      ),
    ).toThrow();
    expect(() => saveSources(state, parseBatch("## 宋遥\n"), tasks)).toThrow();
    expect(() =>
      saveSources(state, parseBatch("## 宋遥\n一\n## 宋遥\n二"), tasks),
    ).toThrow("重复");
    expect(() => parseBatch("宋遥\n未按格式录入")).toThrow();
    expect(state.batch).toBe(1);
    expect(() =>
      saveSources(
        state,
        [{ member: "江澈", raw: state.sources[0]!.raw }],
        tasks,
      ),
    ).toThrow("相同");
    const batch = saveSources(
      state,
      parseBatch("## 宋遥\n本周限流压测完成。\n## 许知远\n协调联调环境。"),
      tasks,
    );
    expect(submittedMembers(batch)).toHaveLength(4);
    expect(
      latestSources(batch).filter((source) => source.batch === "B002"),
    ).toHaveLength(2);
  });

  it("已有任务仅给出候选，暂缓决定可恢复为确认", () => {
    const state = createReports();
    const finding = activeFindings(state).find(
      (item) => item.kind === "阻塞与协调",
    )!;
    expect(finding.taskId).toBe("login");
    expect(finding.decision).toBe("pending");
    const deferred = reviewFinding(
      state,
      finding.id,
      "deferred",
      finding.taskId,
    );
    expect(
      activeFindings(deferred).find((item) => item.id === finding.id)?.decision,
    ).toBe("deferred");
    const confirmed = reviewFinding(deferred, finding.id, "confirmed", "login");
    expect(
      activeFindings(confirmed).find((item) => item.id === finding.id)
        ?.decision,
    ).toBe("confirmed");
  });
});

describe("三类报告编辑、审核与快照导出", () => {
  it("分别生成和审核，待核实及重大阻塞保留来源与段落", () => {
    const unreviewed = generateReport(createReports(), "department");
    expect(() => approveReport(unreviewed, "department")).toThrow("待核对");
    const state = generateReport(reviewed(), "department");
    expect(state.reports.department.content).toContain("联调环境还没开");
    expect(state.reports.department.content).toContain("江澈周报 v1 · 段落 02");
    expect(state.reports.department.content).toContain("[暂缓]");
    expect(state.reports.manager.content).toBe("");
    expect(() => exportApproved(state, "department")).toThrow("尚无已审核版本");
    const approved = approveReport(state, "department");
    expect(exportApproved(approved, "department")).toContain("已人工审核 · v1");
    expect(() => exportApproved(approved, "manager")).toThrow();
  });

  it("审核快照不随草稿编辑覆盖，重新审核后可指定旧版本导出", () => {
    const generated = generateReport(reviewed(), "department");
    const approved = approveReport(generated, "department");
    const oldExport = exportApproved(approved, "department", 1);
    const edited = editReport(
      approved,
      "department",
      `${approved.reports.department.content}\n\n人工补充：等待协调结果。`,
    );
    expect(exportApproved(edited, "department")).toBe(oldExport);
    const next = approveReport(edited, "department");
    expect(next.reports.department.approved).toHaveLength(2);
    expect(exportApproved(next, "department")).toContain("人工补充");
    expect(exportApproved(next, "department", 1)).toBe(oldExport);
    expect(approveReport(next, "department")).toBe(next);
    expect(() => exportApproved(next, "department", 999)).toThrow();
  });

  it("来源或核对变更后拒绝审核过时草稿，重新生成即可恢复", () => {
    const generated = generateReport(reviewed(), "department");
    const finding = activeFindings(generated)[0]!;
    const changed = reviewFinding(
      generated,
      finding.id,
      "confirmed",
      finding.taskId,
    );
    expect(() => approveReport(changed, "department")).toThrow("已更新");
    const regenerated = generateReport(changed, "department");
    expect(
      approveReport(regenerated, "department").reports.department.approved,
    ).toHaveLength(1);
    expect(() => approveReport(createReports(), "department")).toThrow(
      "请先生成",
    );
  });

  it("交付验收证据变化使草稿失效，审核快照保留原始证据", () => {
    const evidence = [{ taskId: "lobby", evidence: "验收 v1" }];
    const generated = generateReport(reviewed(), "department", evidence);
    const approved = approveReport(generated, "department", evidence);
    const changed = [{ taskId: "lobby", evidence: "验收 v2" }];
    expect(() => approveReport(approved, "department", changed)).toThrow(
      "证据已变化",
    );
    expect(exportApproved(approved, "department")).toContain("验收 v1");
    const next = generateReport(approved, "department", changed);
    expect(
      exportApproved(approveReport(next, "department", changed), "department"),
    ).toContain("验收 v2");
  });

  it("负责人贡献依据独立，内部分析带接收范围提示并保留交付证据", () => {
    const noEvidence = generateReport(createReports(), "manager");
    expect(noEvidence.reports.manager.content).toContain("暂无独立贡献依据");
    const evidence = setManagerEvidence(
      noEvidence,
      "许知远已主持环境协调会；依据：示例管理日志 L-48。",
    );
    const manager = generateReport(evidence, "manager");
    expect(manager.reports.manager.content).toContain("示例管理日志 L-48");
    const internal = generateReport(manager, "internal", [
      { taskId: "lobby", evidence: "示例评审记录已验收" },
    ]);
    expect(internal.reports.internal.content).toContain("核对接收范围");
    expect(internal.reports.internal.content).toContain(
      "任务 lobby：示例评审记录已验收",
    );
    expect(internal.reports.manager).toBe(manager.reports.manager);
    expect(internal.reports.department.content).toBe("");
  });
});
