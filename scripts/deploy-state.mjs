import { randomBytes } from "node:crypto";
import { chmod, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export const parseState = (text) => Object.fromEntries(text.trim().split("\n").filter(Boolean).map((line) => {
  const at = line.indexOf("=");
  if (at < 1) throw new Error("部署配置格式无效。");
  return [line.slice(0, at), line.slice(at + 1)];
}));

// The host holds deploy.lock throughout every read/change. Same-directory
// rename prevents interruption from truncating the saved credentials or port.
export async function saveState(file, values) {
  const temporary = `${file}.${randomBytes(12).toString("hex")}.tmp`;
  const serialized = Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join("");
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(serialized);
      await handle.sync();
    } finally { await handle.close(); }
    await rename(temporary, file);
    await chmod(file, 0o600);
    const directory = await open(dirname(file), "r");
    try { await directory.sync(); } finally { await directory.close(); }
    if (await readFile(file, "utf8") !== serialized) throw new Error("部署配置回读不一致；已停止。");
  } finally { await unlink(temporary).catch((error) => { if (error.code !== "ENOENT") throw error; }); }
}

export const validPort = (port) => /^\d+$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535;
