import { describe, expect, it } from "vitest";
import {
  parseReportCsv,
  reportCsvBytes,
  REPORT_CSV_MAX_BYTES,
} from "./report-csv";

describe("周报导入 CSV", () => {
  it("接受 BOM、带引号的逗号与双引号，并原样保留正文空白及 CRLF", () => {
    expect(parseReportCsv('\uFEFFemail,body\r\n USER@example.com ," 进展,已完成\r\n证据：""记录 A"" \t"\r\nnext@example.com,下一份\r\n')).toEqual([
      { line: 2, email: "user@example.com", body: ' 进展,已完成\r\n证据："记录 A" \t' },
      { line: 4, email: "next@example.com", body: "下一份" },
    ]);
  });

  it("接受 LF 和 CR 记录分隔，末尾无需换行", () => {
    expect(parseReportCsv("email,body\ra@example.com,原文\rb@example.com,另文")).toHaveLength(2);
    expect(parseReportCsv('email,body\na@example.com,"原文\n续行"')[0].body).toBe("原文\n续行");
  });

  it.each(["Email,body", "email, body", "body,email", "email,body,extra", "", "\nemail,body"])(
    "拒绝非严格表头 %j", (header) => {
      expect(() => parseReportCsv(`${header}\na@example.com,原文`)).toThrow();
    },
  );

  it.each([
    'email,body\na@example.com,"未结束',
    'email,body\na@example.com,正文"引号',
    'email,body\na@example.com,"正文"尾缀',
    "email,body\na@example.com",
    "email,body\na@example.com,正文,多余",
    "email,body\na@example.com,正文\n\n",
  ])("拒绝无法确定原文边界的 CSV %j", (text) => {
    expect(() => parseReportCsv(text)).toThrow();
  });

  it("按规范化邮箱拒绝同批重复，错误指出原记录起始行", () => {
    expect(() => parseReportCsv('email,body\nUser@example.com,"第一份\n续行"\n user@EXAMPLE.com ,第二份'))
      .toThrow("第 4 行与第 2 行的成员邮箱重复");
  });

  it("拒绝无效邮箱、纯空白及超过 6000 字符的原文", () => {
    expect(() => parseReportCsv("email,body\n不是邮箱,原文")).toThrow("邮箱格式无效");
    expect(() => parseReportCsv('email,body\na@example.com," \r\n\t "')).toThrow("不能只含空白");
    expect(() => parseReportCsv(`email,body\na@example.com,${"字".repeat(6001)}`)).toThrow("6000");
    expect(parseReportCsv(`email,body\na@example.com,${"字".repeat(6000)}`)[0].body).toHaveLength(6000);
  });

  it("限定 1–20 条数据记录，不将引号内换行计作额外记录", () => {
    expect(() => parseReportCsv("email,body\n")).toThrow("1–20");
    const rows = Array.from({ length: 20 }, (_, index) => `u${index}@example.com,"原文\n续行"`).join("\n");
    expect(parseReportCsv(`email,body\n${rows}\n`)).toHaveLength(20);
    expect(() => parseReportCsv(`email,body\n${rows}\nextra@example.com,超额`)).toThrow("1–20");
  });

  it("按 UTF-8 字节数限制体积，超过 550 KiB 时在解析前拒绝", () => {
    expect(reportCsvBytes("字")).toBe(3);
    expect(() => parseReportCsv("a".repeat(REPORT_CSV_MAX_BYTES + 1))).toThrow("550 KiB");
    expect(() => parseReportCsv("字".repeat(Math.floor(REPORT_CSV_MAX_BYTES / 3) + 1))).toThrow("550 KiB");
  });
});
