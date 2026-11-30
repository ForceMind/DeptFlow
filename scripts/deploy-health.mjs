import pg from "pg";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000 });
try {
  const response = await fetch("http://127.0.0.1:3000/", { signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error("http");
  await client.connect();
  await client.query("SELECT id FROM organizations LIMIT 1");
} catch { process.exitCode = 1; }
finally { await client.end(); }
