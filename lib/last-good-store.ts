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
  sourceMode: SourceMode;
}

const memory = new Map<string, LastGoodRecord>();
const committedFingerprints = new Map<string, string>();
let refreshBuffer: Map<string, PendingWrite> | null = null;
let failNextCommit = false;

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

export function failNextLastGoodCommitForTests(): void {
  if (process.env.VITEST !== "true") throw new Error("commit failure injection is test-only");
  failNextCommit = true;
}

export function beginRefreshWrites(): void {
  refreshBuffer = new Map();
}

export function abortRefreshWrites(): void {
  refreshBuffer = null;
}

async function commitRows(rows: Array<[string, PendingWrite]>): Promise<void> {
  if (failNextCommit) {
    failNextCommit = false;
    throw new Error("injected last-good commit failure");
  }
  if (rows.length === 0) return;
  await withSqlTransaction(async () => {
    for (const [key, row] of rows) {
      await sql(
        `insert into source_last_good (source_key, payload, fetched_at, updated_at)
         values ($1, $2::jsonb, $3::timestamptz, now())
         on conflict (source_key) do update
           set payload = excluded.payload,
               fetched_at = excluded.fetched_at,
               updated_at = now()`,
        [key, row.serialized, row.fetchedAt],
      );
    }
  });
}

function rememberCommitted(key: string, row: PendingWrite): void {
  memory.set(key, { data: row.data, fetchedAt: row.fetchedAt, sourceMode: row.sourceMode });
  committedFingerprints.set(key, row.serialized);
}

export async function commitRefreshWrites(): Promise<void> {
  const buffer = refreshBuffer;
  refreshBuffer = null;
  if (!buffer || buffer.size === 0) return;
  const rows = [...buffer.entries()].filter(([key, row]) => {
    const previous = memory.get(key);
    if (previous && previous.sourceMode === row.sourceMode && previous.data === row.data) return false;
    return committedFingerprints.get(key) !== row.serialized;
  });
  await commitRows(rows);
  for (const [key, row] of buffer.entries()) rememberCommitted(key, row);
}

export async function saveSourceLastGood(key: string, data: unknown, fetchedAt: string): Promise<void> {
  const mode = syncSourceMode();
  const serialized = JSON.stringify(data);
  if (mode === "replay") {
    memory.set(key, { data, fetchedAt, sourceMode: mode });
    return;
  }
  const pending: PendingWrite = { data, fetchedAt, serialized, sourceMode: mode };
  if (refreshBuffer) {
    refreshBuffer.set(key, pending);
    return;
  }
  const previous = memory.get(key);
  if (
    (previous && previous.sourceMode === mode && previous.data === data) ||
    committedFingerprints.get(key) === serialized
  ) {
    memory.set(key, { data, fetchedAt, sourceMode: mode });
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
  const rows = await sql<{ payload: unknown; fetched_at: string | Date }>(
    "select payload, fetched_at from source_last_good where source_key = $1",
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
  committedFingerprints.set(key, JSON.stringify(row.payload));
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
