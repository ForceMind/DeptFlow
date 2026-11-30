"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { errorText, request } from "./api";
import {
  parseReportCsv,
  reportCsvBytes,
  REPORT_CSV_MAX_BYTES,
  type ReportCsvRow,
} from "./report-csv";

type ImportResult = {
  items: { id: string; version: number; email: string }[];
  replayed: boolean;
};
type Preview = { key: string; rows: ReportCsvRow[] };
type Batch = { requestId: string; result?: ImportResult };

export function ReportImport({
  workspaceUrl,
  week,
  onImported,
  disabled = false,
}: {
  workspaceUrl: string;
  week: string;
  onImported: () => void;
  disabled?: boolean;
}) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [confirmed, setConfirmed] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const batches = useRef(new Map<string, Batch>());
  const readGeneration = useRef(0);
  const operation = useRef<AbortController | null>(null);
  const blocked = disabled || busy || reading;
  const result = preview ? batches.current.get(preview.key)?.result : undefined;

  useEffect(() => {
    setText("");
    setFileName("");
    setPreview(undefined);
    setConfirmed(new Set());
    setError("");
    setNotice("");
    setBusy(false);
    setReading(false);
    return () => {
      readGeneration.current += 1;
      operation.current?.abort();
      operation.current = null;
    };
  }, [workspaceUrl, week]);

  function updateText(value: string) {
    setText(value);
    setFileName("");
    setPreview(undefined);
    setConfirmed(new Set());
    setError("");
    setNotice("");
  }

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || blocked) return;
    setError("");
    setNotice("");
    if (file.size > REPORT_CSV_MAX_BYTES) {
      setError("CSV 文件不能超过 550 KiB，当前输入已保留。");
      return;
    }
    const generation = ++readGeneration.current;
    setReading(true);
    try {
      const bytes = await file.arrayBuffer();
      if (generation !== readGeneration.current) return;
      const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      updateText(content);
      setFileName(file.name);
      setNotice("CSV 文件已读取，请预览并逐条核对后导入。");
    } catch {
      if (generation === readGeneration.current)
        setError("无法按 UTF-8 读取文件，请检查编码后重试。当前输入已保留。");
    } finally {
      if (generation === readGeneration.current) setReading(false);
    }
  }

  function makePreview() {
    if (blocked) return;
    setError("");
    setNotice("");
    try {
      const rows = parseReportCsv(text);
      const key = JSON.stringify({
        workspaceUrl,
        week,
        rows: rows.map(({ email, body }) => ({ email, body })),
      });
      setPreview({ key, rows });
      const completed = !!batches.current.get(key)?.result;
      setConfirmed(completed ? new Set(rows.map((row) => row.line)) : new Set());
      if (completed)
        setNotice("此批内容已导入，可在周报历史中核对，无需重复提交。");
    } catch (failure) {
      setPreview(undefined);
      setConfirmed(new Set());
      setError(errorText(failure));
    }
  }

  async function submit() {
    if (
      blocked || operation.current || !preview || result ||
      confirmed.size !== preview.rows.length
    ) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      let batch = batches.current.get(preview.key);
      if (!batch) {
        batch = { requestId: crypto.randomUUID() };
        batches.current.set(preview.key, batch);
      }
      const imported = await request<ImportResult>(
        `${workspaceUrl}/report-imports?week=${week}`,
        {
          method: "POST",
          body: JSON.stringify({
            requestId: batch.requestId,
            rows: preview.rows.map(({ email, body }) => ({ email, body })),
          }),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      batch.result = imported;
      setNotice(
        imported.replayed
          ? `已回读此前成功导入的 ${imported.items.length} 份周报，没有重复创建修订。`
          : `已导入 ${imported.items.length} 份周报，等待管理员审核。`,
      );
      onImported();
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(`${errorText(failure)} 输入和逐条确认已保留；同一批重试会复用请求标识。`);
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="live-panel live-section" aria-label="批量导入周报">
      <h2>批量导入周报</h2>
      <p className="live-muted">
        为当前空间导入 {week} 所在周的成员原文。CSV 表头须为 email,body，支持 UTF-8 BOM、双引号包围的换行与逗号，以及两个双引号表示一个双引号。
        每批 1–20 行，文件或输入最多 550 KiB，每份原文最多 6000 个字符；原文保留首尾空白与换行。
      </p>
      <p className="live-muted">
        请逐条核对成员邮箱和原文。邮箱重复、成员不属于当前空间、权限不足或已有待审核稿时，整批不写入。
      </p>
      {error && (
        <p className="live-error" role="alert">{error}</p>
      )}
      {notice && (
        <p className="live-notice" role="status">{notice}</p>
      )}
      <div className="live-form live-section">
        <label>
          <span>CSV 文件</span>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => void readFile(event)}
            disabled={blocked}
          />
        </label>
        {fileName && <p className="live-muted">已读取：{fileName}</p>}
        {reading && <p role="status">正在读取 CSV 文件…</p>}
        <label>
          <span>CSV 内容</span>
          <textarea
            value={text}
            onChange={(event) => {
              const value = event.target.value;
              if (reportCsvBytes(value) > REPORT_CSV_MAX_BYTES) {
                setError("CSV 内容不能超过 550 KiB（UTF-8），当前输入已保留。");
                return;
              }
              updateText(value);
            }}
            rows={7}
            disabled={blocked}
            placeholder={'email,body\nmember@example.com,"本周进展：…\n下周安排：…"'}
          />
        </label>
        <div className="live-actions">
          <button className="live-button" disabled={blocked || !text} onClick={makePreview}>
            预览导入
          </button>
        </div>
      </div>
      {preview && (
        <section aria-label="周报导入预览">
          <h3>逐条预览 · {preview.rows.length} 份周报</h3>
          <p className="live-muted">
            行号为 CSV 记录的起始行；含换行的原文会占用多行。邮箱按去除首尾空白和小写匹配成员。
          </p>
          <div className="live-table-wrap live-section">
            <table>
              <thead>
                <tr>
                  <th>行号</th>
                  <th>成员邮箱</th>
                  <th>周报原文</th>
                  <th>确认</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.line}>
                    <td>{row.line}</td>
                    <td>{row.email}</td>
                    <td style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                      {row.body}
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`确认第 ${row.line} 行：${row.email}`}
                        checked={confirmed.has(row.line)}
                        disabled={blocked || !!result}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setConfirmed((current) => {
                            const next = new Set(current);
                            if (checked) next.add(row.line);
                            else next.delete(row.line);
                            return next;
                          });
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="live-muted">已确认 {confirmed.size} / {preview.rows.length} 份，请全部确认后导入。</p>
          <button
            className="live-button live-primary"
            disabled={blocked || !!result || confirmed.size !== preview.rows.length}
            onClick={() => void submit()}
          >
            {busy ? "正在导入…" : result ? "本批已导入" : "确认导入周报"}
          </button>
          {result && (
            <section className="live-section" aria-label="周报导入结果">
              <h3>导入结果</h3>
              <ul>
                {result.items.map((item) => (
                  <li key={item.id}>{item.email} · 周报 v{item.version}</li>
                ))}
              </ul>
            </section>
          )}
        </section>
      )}
    </section>
  );
}
