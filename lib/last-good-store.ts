import { sql } from "./db";
import type { FetchResult } from "./http";
import { currentSourceMode, onSourceModeChange, syncSourceMode, type SourceMode } from "./source-mode";

export interface LastGoodRecord {
  data: unknown;
  fetchedAt: string;
  sourceMode: SourceMode;
  serialized?: string;
}

const memory = new Map<string, LastGoodRecord>();

onSourceModeChange(() => {
  for (const [key, record] of memory) {
    if (record.sourceMode === "replay") memory.delete(key);
  }
});

export function resetLastGoodMemory(): void {
  memory.clear();
}

export async function saveSourceLastGood(key: string, data: unknown, fetchedAt: string): Promise<void> {
  const mode = syncSourceMode();
  const previous = memory.get(key);
  if (mode === "replay") {
    memory.set(key, { data, fetchedAt, sourceMode: mode });
    return;
  }
  const serialized = JSON.stringify(data);
  memory.set(key, { data, fetchedAt, sourceMode: mode, serialized });
  if (previous && previous.sourceMode === mode && previous.serialized === serialized) return;
  await sql(
    `insert into source_last_good (source_key, payload, fetched_at, updated_at)
     values ($1, $2::jsonb, $3::timestamptz, now())
     on conflict (source_key) do update
       set payload = excluded.payload,
           fetched_at = excluded.fetched_at,
           updated_at = now()`,
    [key, serialized, fetchedAt],
  );
}

export async function loadSourceLastGood(key: string): Promise<LastGoodRecord | null> {
  const mode = syncSourceMode();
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
  return record;
}

export async function persistSuccessfulSources(
  entries: Array<[string, FetchResult<unknown>]>,
  fetchedAt: string,
): Promise<void> {
  const mode = syncSourceMode();
  const keys: string[] = [];
  const payloads: string[] = [];
  for (const [key, result] of entries) {
    if (!result.ok) continue;
    if (key === "coinPrices") {
      const prices = result.data as Record<string, number> | null;
      if (!prices || typeof prices !== "object" || Object.keys(prices).length === 0) continue;
    }
    const previous = memory.get(key);
    if (mode === "replay") {
      memory.set(key, { data: result.data, fetchedAt, sourceMode: mode });
      continue;
    }
    const serialized = JSON.stringify(result.data);
    memory.set(key, { data: result.data, fetchedAt, sourceMode: mode, serialized });
    if (previous && previous.sourceMode === mode && previous.serialized === serialized) continue;
    keys.push(key);
    payloads.push(serialized);
  }
  if (mode === "replay" || keys.length === 0) return;
  const params: unknown[] = [];
  const values = keys.map((key, index) => {
    params.push(key, payloads[index], fetchedAt);
    const base = index * 3;
    return `($${base + 1}, $${base + 2}::jsonb, $${base + 3}::timestamptz, now())`;
  });
  await sql(
    `insert into source_last_good (source_key, payload, fetched_at, updated_at)
     values ${values.join(",")}
     on conflict (source_key) do update
       set payload = excluded.payload,
           fetched_at = excluded.fetched_at,
           updated_at = now()`,
    params,
  );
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
