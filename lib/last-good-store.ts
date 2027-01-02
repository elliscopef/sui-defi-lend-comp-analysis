import { sql, withSqlTransaction } from "./db";
import type { FetchResult } from "./http";
import { currentSourceMode, onSourceModeChange, syncSourceMode, type SourceMode } from "./source-mode";

export interface LastGoodRecord {
  data: unknown;
  fetchedAt: string;
  sourceMode: SourceMode;
}

interface PendingWrite {
  data: unknown;
  fetchedAt: string;
  serialized: string;
  fingerprint: string;
  sourceMode: SourceMode;
}

const VOLATILE_KEYS = new Set([
  "as_of_utc",
  "fetchedAt",
  "fetched_at",
  "valuationTimestampUtc",
  "last_success_utc",
  "updated_at",
]);

function stripVolatile(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (VOLATILE_KEYS.has(key)) continue;
    out[key] = stripVolatile(child);
  }
  return out;
}

export function contentFingerprint(data: unknown): string {
  return JSON.stringify(stripVolatile(data));
}

const memory = new Map<string, LastGoodRecord>();
const committedFingerprints = new Map<string, string>();
let refreshBuffer: Map<string, PendingWrite> | null = null;
let failNextCommit = false;
let failCommitMode: "before" | "mid" | "commit" | null = null;

onSourceModeChange(() => {
  for (const [key, record] of memory) {
    if (record.sourceMode === "replay") memory.delete(key);
  }
});

export function resetLastGoodMemory(): void {
  memory.clear();
  committedFingerprints.clear();
  refreshBuffer = null;
}

export function failNextLastGoodCommitForTests(mode: "before" | "mid" | "commit" = "before"): void {
  if (process.env.VITEST !== "true") throw new Error("commit failure injection is test-only");
  failNextCommit = true;
  failCommitMode = mode;
}

export function beginRefreshWrites(): void {
  refreshBuffer = new Map();
}

export function abortRefreshWrites(): void {
  refreshBuffer = null;
}

async function commitRows(rows: Array<[string, PendingWrite]>): Promise<void> {
  const mode = failNextCommit ? failCommitMode : null;
  if (failNextCommit) {
    failNextCommit = false;
    failCommitMode = null;
  }
  if (mode === "before") throw new Error("injected last-good commit failure");
  if (rows.length === 0) return;
  await withSqlTransaction(async () => {
    const params: unknown[] = [];
    const values = rows.map(([key, row], index) => {
      params.push(key, row.serialized, row.fetchedAt, row.fingerprint);
      const base = index * 4;
      return `($${base + 1}, $${base + 2}::jsonb, $${base + 3}::timestamptz, now(), $${base + 4})`;
    });
    if (mode === "mid") {
      const [key, row] = rows[0];
      await sql(
        `insert into source_last_good (source_key, payload, fetched_at, updated_at, content_fingerprint)
         values ($1, $2::jsonb, $3::timestamptz, now(), $4)
         on conflict (source_key) do update
           set payload = excluded.payload,
               fetched_at = excluded.fetched_at,
               content_fingerprint = excluded.content_fingerprint,
               updated_at = now()`,
        [key, row.serialized, row.fetchedAt, row.fingerprint],
      );
      throw new Error("injected last-good commit failure");
    }
    await sql(
      `insert into source_last_good (source_key, payload, fetched_at, updated_at, content_fingerprint)
       values ${values.join(",")}
       on conflict (source_key) do update
         set payload = excluded.payload,
             fetched_at = excluded.fetched_at,
             content_fingerprint = excluded.content_fingerprint,
             updated_at = now()`,
      params,
    );
    if (mode === "commit") throw new Error("injected last-good commit failure");
  });
}

function rememberCommitted(key: string, row: PendingWrite): void {
  memory.set(key, { data: row.data, fetchedAt: row.fetchedAt, sourceMode: row.sourceMode });
  committedFingerprints.set(key, row.fingerprint);
}

async function commitFreshness(rows: Array<[string, PendingWrite]>): Promise<void> {
  if (rows.length === 0) return;
  await withSqlTransaction(async () => {
    for (const [key, row] of rows) {
      await sql(
        `update source_last_good
            set fetched_at = $2::timestamptz,
                content_fingerprint = $3,
                updated_at = now()
          where source_key = $1`,
        [key, row.fetchedAt, row.fingerprint],
      );
    }
  });
}

export async function commitRefreshWrites(): Promise<void> {
  const buffer = refreshBuffer;
  refreshBuffer = null;
  if (!buffer || buffer.size === 0) return;
  const changed = [...buffer.entries()].filter(([key, row]) => committedFingerprints.get(key) !== row.fingerprint);
  const unchanged = [...buffer.entries()].filter(([key, row]) => committedFingerprints.get(key) === row.fingerprint);
  await commitRows(changed);
  await commitFreshness(unchanged);
  for (const [key, row] of buffer.entries()) rememberCommitted(key, row);
}

export async function saveSourceLastGood(key: string, data: unknown, fetchedAt: string): Promise<void> {
  const mode = syncSourceMode();
  if (mode === "replay") {
    memory.set(key, { data, fetchedAt, sourceMode: mode });
    return;
  }
  const serialized = JSON.stringify(data);
  const snapshot = JSON.parse(serialized) as unknown;
  const fingerprint = contentFingerprint(snapshot);
  const pending: PendingWrite = { data: snapshot, fetchedAt, serialized, fingerprint, sourceMode: mode };
  if (refreshBuffer) {
    refreshBuffer.set(key, pending);
    return;
  }
  if (committedFingerprints.get(key) === fingerprint) {
    await commitFreshness([[key, pending]]);
    rememberCommitted(key, pending);
    return;
  }
  await commitRows([[key, pending]]);
  rememberCommitted(key, pending);
}

export function committedFingerprint(key: string): string | null {
  return committedFingerprints.get(key) ?? null;
}

export async function loadSourceLastGood(key: string): Promise<LastGoodRecord | null> {
  const mode = syncSourceMode();
  const pending = refreshBuffer?.get(key);
  if (pending && pending.sourceMode === mode) {
    return { data: pending.data, fetchedAt: pending.fetchedAt, sourceMode: pending.sourceMode };
  }
  const cached = memory.get(key);
  if (cached) {
    if (mode === "live" && cached.sourceMode === "replay") return null;
    if (cached.sourceMode !== mode) return null;
    return cached;
  }
  if (mode === "replay") return null;
  const rows = await sql<{ payload: unknown; fetched_at: string | Date; content_fingerprint: string | null }>(
    "select payload, fetched_at, content_fingerprint from source_last_good where source_key = $1",
    [key],
  );
  const row = rows[0];
  if (!row) return null;
  const record: LastGoodRecord = {
    data: row.payload,
    fetchedAt: typeof row.fetched_at === "string" ? row.fetched_at : row.fetched_at.toISOString(),
    sourceMode: "live",
  };
  memory.set(key, record);
  committedFingerprints.set(key, row.content_fingerprint ?? contentFingerprint(row.payload));
  return record;
}

export async function persistSuccessfulSources(
  entries: Array<[string, FetchResult<unknown>]>,
  fetchedAt: string,
): Promise<void> {
  for (const [key, result] of entries) {
    if (!result.ok) continue;
    if (key === "coinPrices") {
      const prices = result.data as Record<string, number> | null;
      if (!prices || typeof prices !== "object" || Object.keys(prices).length === 0) continue;
    }
    await saveSourceLastGood(key, result.data, fetchedAt);
  }
}

export async function restoreFailedSources<T extends Record<string, unknown>>(
  bundle: T,
  keys: string[],
): Promise<{ bundle: T; staleKeys: string[] }> {
  const next = { ...bundle };
  const staleKeys: string[] = [];
  for (const key of keys) {
    const current = next[key] as FetchResult<unknown> | undefined;
    if (!current || current.ok) continue;
    const saved = await loadSourceLastGood(key);
    if (!saved) continue;
    if (currentSourceMode() === "live" && saved.sourceMode === "replay") continue;
    (next as Record<string, unknown>)[key] = {
      ok: true,
      data: saved.data,
      latencyMs: current.latencyMs,
      status: current.status,
    };
    staleKeys.push(key);
  }
  return { bundle: next, staleKeys };
}
