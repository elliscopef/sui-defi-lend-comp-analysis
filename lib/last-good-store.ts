import { sql } from "./db";
import type { FetchResult } from "./http";

export interface LastGoodRecord {
  data: unknown;
  fetchedAt: string;
}

const memory = new Map<string, LastGoodRecord>();

export function resetLastGoodMemory(): void {
  memory.clear();
}

function replayWritesDisabled(): boolean {
  return Boolean(process.env.HTTP_REPLAY_DIR?.trim());
}

export async function saveSourceLastGood(key: string, data: unknown, fetchedAt: string): Promise<void> {
  if (replayWritesDisabled()) return;
  memory.set(key, { data, fetchedAt });
  await sql(
    `insert into source_last_good (source_key, payload, fetched_at, updated_at)
     values ($1, $2::jsonb, $3::timestamptz, now())
     on conflict (source_key) do update
       set payload = excluded.payload,
           fetched_at = excluded.fetched_at,
           updated_at = now()`,
    [key, JSON.stringify(data), fetchedAt],
  );
}

export async function loadSourceLastGood(key: string): Promise<LastGoodRecord | null> {
  const cached = memory.get(key);
  if (cached) return cached;
  const rows = await sql<{ payload: unknown; fetched_at: string | Date }>(
    "select payload, fetched_at from source_last_good where source_key = $1",
    [key],
  );
  const row = rows[0];
  if (!row) return null;
  const record = {
    data: row.payload,
    fetchedAt: typeof row.fetched_at === "string" ? row.fetched_at : row.fetched_at.toISOString(),
  };
  memory.set(key, record);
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
