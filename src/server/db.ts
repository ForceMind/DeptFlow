import { Pool, type PoolClient } from "pg";

const processState = globalThis as typeof globalThis & { deptflowPool?: Pool };

export function pool(): Pool {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  if (!processState.deptflowPool) {
    processState.deptflowPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 10,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 12000,
    });
    processState.deptflowPool.on("error", () =>
      console.error("PostgreSQL idle connection lost"),
    );
  }
  return processState.deptflowPool;
}

export async function transaction<T>(
  fn: (db: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool().connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
