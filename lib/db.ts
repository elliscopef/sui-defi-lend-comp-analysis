import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
const cache = globalThis as unknown as { dbPool?: pg.Pool; dbLocal?: Promise<PGlite> };

let txQuery: ((text: string, params: unknown[]) => Promise<unknown[]>) | null = null;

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
  cache.dbLocal ??= startLocal().catch((error: unknown) => {
    cache.dbLocal = undefined;
    throw error;
  });
  return (await (await cache.dbLocal).query<T>(text, params)).rows;
}

async function startLocal(): Promise<PGlite> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL is not set: production last-good storage requires the app Postgres database");
  }
  const db = new PGlite(process.env.VITEST === "true" ? undefined : ".pglite");
  try {
    await db.exec("create table if not exists schema_migrations (name text primary key)");
    const done = new Set(
      (await db.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name),
    );
    const files = (await readdir("migrations").catch(() => [])).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files.filter((f) => !done.has(f))) {
      const migration = await readFile(`migrations/${file}`, "utf8");
      await db.transaction(async (tx) => {
        await tx.exec(migration);
        await tx.query("insert into schema_migrations (name) values ($1)", [file]);
      });
    }
    return db;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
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

export async function withSqlTransaction<T>(fn: () => Promise<T>): Promise<T> {
  if (txQuery) return fn();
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
  cache.dbLocal ??= startLocal().catch((error: unknown) => {
    cache.dbLocal = undefined;
    throw error;
  });
  const db = await cache.dbLocal;
  await db.exec("begin");
  txQuery = async (text, params) => (await db.query(text, params)).rows;
  try {
    const result = await fn();
    await db.exec("commit");
    return result;
  } catch (error) {
    await db.exec("rollback").catch(() => undefined);
    throw error;
  } finally {
    txQuery = null;
  }
}

let testTxOpen = false;

export async function resetLocalDbForTests(): Promise<void> {
  if ((process.env.DATABASE_URL?.trim() ?? "") !== "") {
    await sql("delete from source_last_good");
    return;
  }
  cache.dbLocal ??= startLocal().catch((error: unknown) => {
    cache.dbLocal = undefined;
    throw error;
  });
  const db = await cache.dbLocal;
  if (testTxOpen) await db.exec("rollback");
  await db.exec("begin");
  testTxOpen = true;
  txQuery = async (text, params) => (await db.query(text, params)).rows;
}
