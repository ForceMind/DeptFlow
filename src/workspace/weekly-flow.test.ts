import { describe, it, expect } from "vitest";
import {
  createPlanning,
  publishPlan,
  referenceTask,
  submitDelivery,
  reviewDelivery,
  comparePlan,
} from "../planning/model";
import { createReports, generateReport } from "../reports/model";
import { deliveriesThisWeek } from "./week";

describe("跨页面的周计划与交付事实", () => {
  it("仅验收后的同一凭据计入驾驶舱、周计划及部门汇总", () => {
    const published = publishPlan(referenceTask(createPlanning(), "lobby"));
    const submitted = submitDelivery(
      published,
      "lobby",
      "评审签认记录 W48-02",
      "大厅入口原型通过评审",
    );
    expect(deliveriesThisWeek(submitted.deliveries)).toHaveLength(1);
    const verified = reviewDelivery(
      submitted,
      submitted.submissions.at(-1)!.id,
      true,
    );
    const accepted = deliveriesThisWeek(verified.deliveries);
    expect(accepted).toHaveLength(2);
    expect(
      comparePlan(verified, 1).find((row) => row.taskId === "lobby")?.evidence,
    ).toBe("评审签认记录 W48-02");
    expect(
      generateReport(createReports(), "department", accepted).reports.department
        .content,
    ).toContain("评审签认记录 W48-02");
    expect(
      published.snapshots[0].items.find((row) => row.taskId === "lobby")
        ?.status,
    ).toBe("进行中");
  });

  it("按上海时区半开区间过滤本周验收", () => {
    const sample = createPlanning().deliveries[0];
    const times = [
      "2026-11-22T15:59:59Z",
      "2026-11-22T16:00:00Z",
      "2026-11-29T15:59:59Z",
      "2026-11-29T16:00:00Z",
    ];
    expect(
      deliveriesThisWeek(
        times.map((acceptedAt) => ({ ...sample, acceptedAt })),
      ).map((d) => d.acceptedAt),
    ).toEqual(times.slice(1, 3));
  });
});
