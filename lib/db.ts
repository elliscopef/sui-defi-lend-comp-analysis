import { Worker } from "node:worker_threads";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
const cache = globalThis as unknown as { dbPool?: pg.Pool; dbWorker?: Worker; dbClosing?: boolean; dbSeq?: number; dbPending?: Map<number, { resolve: (rows: unknown[]) => void; reject: (error: Error) => void }> };

let txQuery: ((text: string, params: unknown[]) => Promise<unknown[]>) | null = null;

export function sqlTransactionOpen(): boolean {
  return txQuery !== null;
}

export async function beginTestTransaction(): Promise<void> {
  if (process.env.VITEST !== "true") throw new Error("test transaction is test-only");
  if (txQuery) throw new Error("test transaction already open");
  if ((process.env.DATABASE_URL?.trim() ?? "") !== "") {
    cache.dbPool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
    const client = await cache.dbPool.connect();
    await client.query("begin");
    txQuery = async (text, params) => (await client.query(text, params)).rows;
    cache.dbPool = cache.dbPool;
    (cache as { dbTxClient?: pg.PoolClient }).dbTxClient = client;
    return;
  }
  await localQuery("begin", [], "exec");
  txQuery = (text, params) => localQuery(text, params);
}

export async function rollbackTestTransaction(): Promise<void> {
  if (!txQuery) return;
  const client = (cache as { dbTxClient?: pg.PoolClient }).dbTxClient;
  if (client) {
    await client.query("rollback");
    client.release();
    (cache as { dbTxClient?: pg.PoolClient }).dbTxClient = undefined;
  } else {
    await localQuery("rollback", [], "exec");
  }
  txQuery = null;
}

export async function sql<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  if (txQuery) return (await txQuery(text, params)) as T[];
  if (databaseUrl !== "") {
    try {
      cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 });
      return (await cache.dbPool.query(text, params)).rows as T[];
    } catch (error) {
      markPostgresUnreachable();
      throw error;
    }
  }
  const building =
    process.env.npm_lifecycle_event === "build" || process.env.NEXT_PHASE === "phase-production-build";
  if (published && !building) {
    throw new Error("DATABASE_URL is not set: declare the database in cursor-app.json and publish again");
  }
  return localQuery<T>(text, params);
}

function ensureLocalWorker(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL is not set: production last-good storage requires the app Postgres database");
  }
  if (cache.dbWorker) return;
  const worker = new Worker(new URL("./pglite-worker.mjs", import.meta.url), {
    workerData: { dataDir: process.env.VITEST === "true" ? null : ".pglite" },
  });
  cache.dbWorker = worker;
  cache.dbPending = new Map();
  cache.dbSeq = 0;
  worker.on("message", (message: { id: number; rows?: unknown[]; error?: string }) => {
    const pending = cache.dbPending?.get(message.id);
    if (!pending) return;
    cache.dbPending?.delete(message.id);
    if (message.error) pending.reject(new Error(message.error));
    else pending.resolve(message.rows ?? []);
  });
  const failPending = (error: Error) => {
    for (const pending of cache.dbPending?.values() ?? []) pending.reject(error);
    cache.dbPending?.clear();
    cache.dbWorker = undefined;
  };
  worker.on("error", (error) => failPending(error instanceof Error ? error : new Error(String(error))));
  worker.on("exit", (code) => {
    if (cache.dbClosing) return;
    if (cache.dbWorker === worker) failPending(new Error(`PGlite worker exited with code ${code}`));
  });
}

function localQuery<T>(text: string, params: unknown[] = [], kind: "query" | "exec" = "query"): Promise<T[]> {
  if (process.env.NODE_ENV === "production") {
    return Promise.reject(new Error("DATABASE_URL is not set: production last-good storage requires the app Postgres database"));
  }
  ensureLocalWorker();
  const id = (cache.dbSeq ?? 0) + 1;
  cache.dbSeq = id;
  return new Promise((resolve, reject) => {
    cache.dbPending?.set(id, { resolve: (rows) => resolve(rows as T[]), reject });
    cache.dbWorker?.postMessage({ id, kind, text, params });
  });
}

export function localBatch(steps: Array<{ kind: "query" | "exec"; text: string; params?: unknown[] }>): Promise<unknown[][]> {
  if (process.env.NODE_ENV === "production") {
    return Promise.reject(new Error("DATABASE_URL is not set: production last-good storage requires the app Postgres database"));
  }
  if ((process.env.DATABASE_URL?.trim() ?? "") !== "") {
    return Promise.reject(new Error("local batch requires the embedded database"));
  }
  ensureLocalWorker();
  const id = (cache.dbSeq ?? 0) + 1;
  cache.dbSeq = id;
  return new Promise((resolve, reject) => {
    cache.dbPending?.set(id, { resolve: (rows) => resolve(rows as unknown[][]), reject });
    cache.dbWorker?.postMessage({ id, kind: "batch", steps });
  });
}

let postgresUnreachable = false;

export function markPostgresUnreachable(): void {
  postgresUnreachable = true;
}

export function storeDurability(): {
  durable: boolean;
  kind: "postgres" | "pglite-file" | "pglite-memory" | "unavailable";
} {
  if ((process.env.DATABASE_URL?.trim() ?? "") !== "") {
    return postgresUnreachable ? { durable: false, kind: "unavailable" } : { durable: true, kind: "postgres" };
  }
  if (process.env.VITEST === "true") return { durable: false, kind: "pglite-memory" };
  if (process.env.NODE_ENV === "production") return { durable: false, kind: "unavailable" };
  return { durable: true, kind: "pglite-file" };
}

let savepointSeq = 0;

export async function withSqlTransaction<T>(fn: () => Promise<T>): Promise<T> {
  if (txQuery) {
    const name = `sp_${++savepointSeq}`;
    await txQuery(`savepoint ${name}`, []);
    try {
      const result = await fn();
      await txQuery(`release savepoint ${name}`, []);
      return result;
    } catch (error) {
      await txQuery(`rollback to savepoint ${name}`, []);
      throw error;
    }
  }
  if (databaseUrl !== "") {
    cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 });
    const client = await cache.dbPool.connect();
    try {
      await client.query("begin");
      txQuery = async (text, params) => (await client.query(text, params)).rows;
      const result = await fn();
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      txQuery = null;
      client.release();
    }
  }
  await localQuery("begin", [], "exec");
  txQuery = (text, params) => localQuery(text, params);
  try {
    const result = await fn();
    await localQuery("commit", [], "exec");
    return result;
  } catch (error) {
    await localQuery("rollback", [], "exec").catch(() => undefined);
    throw error;
  } finally {
    txQuery = null;
  }
}

export async function closeLocalDbForTests(): Promise<void> {
  const worker = cache.dbWorker;
  cache.dbClosing = true;
  cache.dbWorker = undefined;
  cache.dbPending = undefined;
  if (worker) await worker.terminate();
  cache.dbClosing = false;
}

export async function sqlExecForTests(text: string): Promise<void> {
  if (process.env.VITEST !== "true") throw new Error("sql exec is test-only");
  await localQuery(text, [], "exec");
}

export async function resetLocalDbForTests(): Promise<void> {
  if ((process.env.DATABASE_URL?.trim() ?? "") !== "") {
    await sql("delete from source_last_good");
    await sql("delete from source_freshness");
    return;
  }
  txQuery = null;
  await localQuery("truncate table source_last_good", [], "exec");
  await localQuery("truncate table source_freshness", [], "exec");
}
