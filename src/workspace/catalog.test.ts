import { describe, it, expect } from "vitest";
import { href, readRoute, healthOf } from "./catalog";

describe("工作台上下文", () => {
  it("按成员与项目定位，异常片段仍可打开工作台", () => {
    expect(readRoute(href("reports", "江澈"))).toEqual({
      page: "reports",
      focus: "江澈",
    });
    expect(readRoute("#project/center")).toEqual({
      page: "project",
      focus: "center",
    });
    expect(readRoute("#tasks/%xx")).toEqual({ page: "tasks", focus: "" });
    expect(readRoute("#unknown").page).toBe("dashboard");
  });
  it("关闭问题后进入复核，项目阶段另行维护", () => {
    expect(healthOf("center", false)).toBe("已阻塞");
    expect(healthOf("center", true)).toBe("需复核");
  });
});
