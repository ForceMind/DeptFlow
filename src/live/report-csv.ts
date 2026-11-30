export const REPORT_CSV_MAX_BYTES = 550 * 1024;
export const REPORT_CSV_MAX_ROWS = 20;

export type ReportCsvRow = { line: number; email: string; body: string };
type CsvRecord = { line: number; fields: string[] };

export function reportCsvBytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function parseReportCsv(text: string): ReportCsvRow[] {
  if (reportCsvBytes(text) > REPORT_CSV_MAX_BYTES)
    throw new Error("CSV 内容不能超过 550 KiB（UTF-8）。");
  const input = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let state: "start" | "plain" | "quoted" | "closed" = "start";
  let line = 1;
  let recordLine = 1;
  let pending = false;

  function finishField() {
    fields.push(field);
    if (fields.length > 2)
      throw new Error(`第 ${recordLine} 行必须恰好有 email、body 两列。`);
    field = "";
    state = "start";
  }

  function finishRecord() {
    finishField();
    records.push({ line: recordLine, fields });
    if (records.length > REPORT_CSV_MAX_ROWS + 1)
      throw new Error("每批只能导入 1–20 行周报。");
    fields = [];
    pending = false;
  }

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (state === "quoted") {
      if (character === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else state = "closed";
      } else if (character === "\r" || character === "\n") {
        field += character;
        if (character === "\r" && input[index + 1] === "\n") {
          field += "\n";
          index += 1;
        }
        line += 1;
      } else field += character;
      continue;
    }
    if (character === ",") {
      finishField();
      pending = true;
    } else if (character === "\r" || character === "\n") {
      finishRecord();
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      line += 1;
      recordLine = line;
    } else if (character === '"') {
      if (state !== "start")
        throw new Error(`第 ${line} 行引号位置无效；含引号的字段须用双引号包围。`);
      state = "quoted";
      pending = true;
    } else {
      if (state === "closed")
        throw new Error(`第 ${line} 行双引号结束后只能跟逗号或换行。`);
      field += character;
      state = "plain";
      pending = true;
    }
  }
  if (state === "quoted")
    throw new Error(`第 ${recordLine} 行的双引号字段没有结束。`);
  if (pending) finishRecord();
  const header = records[0]?.fields;
  if (!header || header.length !== 2 || header[0] !== "email" || header[1] !== "body")
    throw new Error("CSV 表头必须严格为 email,body，不能添加空格或其他列。");
  if (records.length < 2) throw new Error("每批只能导入 1–20 行周报。");

  const emails = new Map<string, number>();
  return records.slice(1).map((record) => {
    if (record.fields.length !== 2)
      throw new Error(`第 ${record.line} 行必须恰好有 email、body 两列。`);
    const email = record.fields[0].trim().toLowerCase();
    const body = record.fields[1];
    if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email))
      throw new Error(`第 ${record.line} 行的成员邮箱格式无效。`);
    if (emails.has(email))
      throw new Error(`第 ${record.line} 行与第 ${emails.get(email)} 行的成员邮箱重复。`);
    emails.set(email, record.line);
    if (!body.trim())
      throw new Error(`第 ${record.line} 行的周报原文不能只含空白。`);
    if (body.length > 6000)
      throw new Error(`第 ${record.line} 行的周报原文不能超过 6000 个字符。`);
    return { line: record.line, email, body };
  });
}
