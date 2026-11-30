import { describe, expect, it } from "vitest";
import {
  carryForward,
  changeTaskStatus,
  closeComparison,
  comparePlan,
  createPlanning,
  publishPlan,
  referenceTask,
  reviewDelivery,
  submitDelivery,
  updatePlanItem,
} from "./model";

describe("本周计划引用与快照", () => {
  it("保留准备场景原文记录，不把提交记录当作已验收成果", () => {
    const state = createPlanning();
    expect(state.tasks.find((task) => task.id === "login")).toMatchObject({
      hours: 8,
      status: "已阻塞",
    });
    expect(
      state.tasks.find((task) => task.id === "login")?.sourceNote,
    ).toContain("测试场景");
    expect(
      state.deliveries.some((delivery) => delivery.taskId === "login"),
    ).toBe(false);
  });
  it("大厅从零引用，重复引用拒绝，任务本身不复制", () => {
    const original = createPlanning();
    const next = referenceTask(original, "lobby");
    expect(original.planItems).toHaveLength(2);
    expect(next.planItems).toHaveLength(3);
    expect(next.tasks).toEqual(original.tasks);
    expect(() => referenceTask(next, "lobby")).toThrow("已引用");
    expect(() => referenceTask(next, "missing")).toThrow("不存在");
  });
  it("发布冻结当时负责人、状态、日期与标准，草稿修订产生新版本", () => {
    const first = publishPlan(referenceTask(createPlanning(), "lobby"));
    const snapshot = structuredClone(first.snapshots[0]);
    let revised = updatePlanItem(first, "lobby", {
      expected: "评审稿 v2",
      deadline: "2026-11-28",
      criteria: "签认评审记录 v2",
    });
    revised = submitDelivery(revised, "lobby", "评审记录", "大厅原型完成");
    revised = reviewDelivery(revised, revised.submissions.at(-1)!.id, true);
    revised = publishPlan(revised);
    expect(revised.snapshots[0]).toEqual(snapshot);
    expect(
      revised.snapshots[0].items.find((i) => i.taskId === "lobby")?.status,
    ).toBe("进行中");
    expect(
      revised.snapshots[1].items.find((i) => i.taskId === "lobby"),
    ).toMatchObject({
      deadline: "2026-11-28",
      status: "已验收",
      criteria: "签认评审记录 v2",
    });
    expect(() => publishPlan(revised, 0)).toThrow("版本冲突");
  });
  it("空计划、无效日期、周期外日期与空标准不能发布或保存", () => {
    const state = createPlanning();
    expect(() => publishPlan({ ...state, planItems: [] })).toThrow("至少一个");
    for (const deadline of ["2026-02-30", "invalid", "2026-12-01"])
      expect(() =>
        updatePlanItem(state, "login", {
          expected: "测试",
          criteria: "标准",
          deadline,
        }),
      ).toThrow();
    expect(() =>
      updatePlanItem(state, "login", {
        expected: " ",
        criteria: "标准",
        deadline: "2026-11-27",
      }),
    ).toThrow("预期交付");
  });
  it("未发布草稿变更不能作为已发布周期核对", () => {
    const published = publishPlan(createPlanning());
    const changed = updatePlanItem(published, "login", {
      expected: "修订后的交付",
      deadline: "2026-11-28",
      criteria: "修订标准",
    });
    expect(() => closeComparison(changed, { login: "环境未开放" })).toThrow(
      "先发布新版本",
    );
  });
});

describe("成员交付与负责人验收", () => {
  it("保留退回版本并支持补交，只有验收通过才产生交付成果", () => {
    const original = createPlanning();
    let state = submitDelivery(
      original,
      "lobby",
      "原型评审稿 v1",
      "大厅入口已提交",
    );
    const firstId = state.submissions.at(-1)!.id;
    expect(state.tasks.find((t) => t.id === "lobby")?.status).toBe("审核中");
    expect(state.deliveries).toHaveLength(1);
    expect(() => reviewDelivery(state, firstId, false, " ")).toThrow(
      "退回理由",
    );
    state = reviewDelivery(state, firstId, false, "缺少评审签认");
    expect(state.tasks.find((t) => t.id === "lobby")?.status).toBe("进行中");
    expect(state.submissions.find((s) => s.id === firstId)).toMatchObject({
      status: "已退回",
      reason: "缺少评审签认",
    });
    state = submitDelivery(
      state,
      "lobby",
      "原型评审稿 v2：签认记录",
      "补交签认评审记录",
    );
    const secondId = state.submissions.at(-1)!.id;
    state = reviewDelivery(state, secondId, true);
    expect(state.deliveries.find((d) => d.taskId === "lobby")).toMatchObject({
      evidence: "原型评审稿 v2：签认记录",
      owner: "林禾",
      reviewer: "许知远",
    });
    expect(state.submissions.filter((s) => s.taskId === "lobby")).toHaveLength(
      2,
    );
    expect(() => reviewDelivery(state, secondId, true)).toThrow("已处理");
    expect(original.tasks.find((t) => t.id === "lobby")?.status).toBe("进行中");
  });
  it("缺少凭据或说明不能提交，不伪造审核成功", () => {
    const state = createPlanning();
    expect(() => submitDelivery(state, "lobby", " ", "完成说明")).toThrow(
      "交付凭据",
    );
    expect(() => submitDelivery(state, "lobby", "凭据", " ")).toThrow(
      "交付说明",
    );
    expect(() => submitDelivery(state, "login", "凭据", "说明")).toThrow(
      "只有进行中",
    );
    expect(() =>
      submitDelivery(state, "lobby", "凭据", "说明", "T16:00:00+08:00"),
    ).toThrow("记录时间无效");
    const pending = submitDelivery(state, "lobby", "凭据", "说明");
    expect(() => submitDelivery(pending, "lobby", "凭据", "说明")).toThrow(
      "只有进行中",
    );
    expect(() => changeTaskStatus(pending, "lobby", "进行中")).toThrow(
      "审核流程",
    );
    expect(() =>
      reviewDelivery(
        pending,
        pending.submissions.at(-1)!.id,
        true,
        "",
        "2026-11-25T00:00:00Z",
      ),
    ).toThrow("不能早于");
    expect(state.deliveries.map((d) => d.taskId)).toEqual(["load"]);
  });
  it("前置任务未验收时拒绝开始、提交和验收", () => {
    let state = createPlanning();
    expect(() => changeTaskStatus(state, "fallback", "进行中")).toThrow(
      "前置任务尚未验收",
    );
    state = {
      ...state,
      tasks: state.tasks.map((t) =>
        t.id === "fallback" ? { ...t, status: "进行中" } : t,
      ),
    };
    expect(() => submitDelivery(state, "fallback", "凭据", "说明")).toThrow(
      "前置任务尚未验收",
    );
    state = changeTaskStatus(state, "login", "进行中");
    state = submitDelivery(state, "login", "登录测试记录", "联调已完成");
    state = reviewDelivery(state, state.submissions.at(-1)!.id, true);
    expect(() => changeTaskStatus(state, "fallback", "进行中")).not.toThrow();
    state = submitDelivery(state, "fallback", "异常回退复核记录", "复核通过");
    const pendingId = state.submissions.at(-1)!.id;
    state = {
      ...state,
      tasks: state.tasks.map((t) =>
        t.id === "login" ? { ...t, status: "已阻塞" } : t,
      ),
    };
    expect(() => reviewDelivery(state, pendingId, true)).toThrow(
      "前置任务尚未验收",
    );
  });
  it("记录阻塞必须说明原因，恢复进行中清理旧阻塞说明", () => {
    const state = createPlanning();
    expect(() => changeTaskStatus(state, "lobby", "已阻塞")).toThrow(
      "阻塞原因",
    );
    const blocked = changeTaskStatus(state, "lobby", "已阻塞", "缺少评审材料");
    expect(blocked.tasks.find((t) => t.id === "lobby")?.blocker).toBe(
      "缺少评审材料",
    );
    const resumed = changeTaskStatus(blocked, "lobby", "进行中");
    expect(
      resumed.tasks.find((t) => t.id === "lobby")?.blocker,
    ).toBeUndefined();
  });
});

describe("周期末事实、日期边界与结转", () => {
  it("核对要求未完成原因，结转引用原任务，之后的交付不覆盖冻结结果", () => {
    let state = publishPlan(referenceTask(createPlanning(), "lobby"));
    expect(() => closeComparison(state, {})).toThrow("未完成原因");
    state = closeComparison(state, {
      login: "环境未开放",
      lobby: "评审尚未完成",
    });
    const frozen = structuredClone(state.comparison);
    state = carryForward(state, "lobby");
    expect(state.carryForwards[0]).toMatchObject({
      taskId: "lobby",
      sourceVersion: 1,
    });
    expect(() => carryForward(state, "lobby")).toThrow("已结转");
    expect(() => carryForward(state, "load")).toThrow("未完成计划");
    expect(() => publishPlan(state)).toThrow("周期核对");
    state = submitDelivery(
      state,
      "lobby",
      "补齐签认记录",
      "完成评审",
      "2026-12-01T10:00:00+08:00",
    );
    state = reviewDelivery(
      state,
      state.submissions.at(-1)!.id,
      true,
      "",
      "2026-12-01T11:00:00+08:00",
    );
    expect(state.comparison).toEqual(frozen);
    expect(state.tasks).toHaveLength(4);
    expect(
      state.comparison?.rows.find((r) => r.taskId === "lobby")?.result,
    ).toBe("未完成");
  });
  it("按中国时区截止日区分按期、延期和周期结束之后的验收", () => {
    const base = publishPlan(referenceTask(createPlanning(), "lobby"));
    for (const [at, expected] of [
      ["2026-11-26T23:59:59+08:00", "按期验收"],
      ["2026-11-27T00:00:00+08:00", "延期验收"],
      ["2026-11-30T00:00:00+08:00", "未完成"],
    ] as const) {
      let state = submitDelivery(base, "lobby", "评审签认记录", "评审完成", at);
      state = reviewDelivery(state, state.submissions.at(-1)!.id, true, "", at);
      expect(
        comparePlan(state, 1).find((r) => r.taskId === "lobby")?.result,
      ).toBe(expected);
    }
  });
});
