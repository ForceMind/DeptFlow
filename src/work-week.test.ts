import { describe, expect, it } from "vitest";
import { addDays, mondayOf, todayInShanghai } from "./work-week";

describe("上海业务周", () => {
  it("在 UTC 周日 16:00 切换到上海周一", () => {
    expect(mondayOf(todayInShanghai(new Date("2026-11-29T15:59:59Z")))).toBe(
      "2026-11-23",
    );
    expect(mondayOf(todayInShanghai(new Date("2026-11-29T16:00:00Z")))).toBe(
      "2026-11-30",
    );
  });

  it("按日历日期处理跨年周，不受主机时区影响", () => {
    const week = mondayOf("2027-01-01");
    expect(week).toBe("2026-12-28");
    expect(addDays(week, 6)).toBe("2027-01-03");
  });
});
