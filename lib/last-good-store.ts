import { createHash } from "node:crypto";
import { localBatch, sql, withSqlTransaction } from "./db";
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
  snapshotted: boolean;
}

function snapshotPending(row: PendingWrite): unknown {
  if (!row.snapshotted) {
    row.data = JSON.parse(row.serialized) as unknown;
    row.snapshotted = true;
  }
  return row.data;
}

const VOLATILE_KEYS = new Set([
  "as_of_utc",
  "fetchedAt",
  "fetched_at",
  "valuationTimestampUtc",
  "last_success_utc",
  "updated_at",
]);

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function contentFingerprint(data: unknown): string {
  return hashText(JSON.stringify(data, (key, value) => (VOLATILE_KEYS.has(key) ? undefined : value)));
}

function fingerprintSerialized(serialized: string, snapshot: unknown): string {
  for (const key of VOLATILE_KEYS) {
    if (serialized.includes(`"${key}"`)) return contentFingerprint(snapshot);
  }
  return hashText(serialized);
}

const memory = new Map<string, LastGoodRecord>();
const committedFingerprints = new Map<string, string>();
const absentKeys = new Set<string>();
let preloaded = false;
let refreshBuffer: Map<string, PendingWrite> | null = null;
let failNextCommit = false;
let failCommitMode: "before" | "mid" | "commit" | "freshness" | null = null;

onSourceModeChange(() => {
  for (const [key, record] of memory) {
    if (record.sourceMode === "replay") memory.delete(key);
  }
});

export function resetLastGoodMemory(): void {
  memory.clear();
  committedFingerprints.clear();
  absentKeys.clear();
  preloaded = false;
  refreshBuffer = null;
}

export function failNextLastGoodCommitForTests(mode: "before" | "mid" | "commit" | "freshness" = "before"): void {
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

function rememberCommitted(key: string, row: PendingWrite): void {
  memory.set(key, { data: snapshotPending(row), fetchedAt: row.fetchedAt, sourceMode: row.sourceMode });
  committedFingerprints.set(key, row.fingerprint);
  absentKeys.delete(key);
}

type LastGoodRow = {
  source_key?: string;
  payload: unknown;
  content_fetched_at: string | Date;
  content_fingerprint: string | null;
  fresh_fetched_at: string | Date | null;
  fresh_fingerprint: string | null;
};

function rememberLoaded(key: string, row: LastGoodRow): LastGoodRecord {
  const data = typeof row.payload === "string" ? (JSON.parse(row.payload) as unknown) : row.payload;
  const fingerprint = row.content_fingerprint ?? contentFingerprint(data);
  const freshMatches = row.fresh_fingerprint != null && row.fresh_fingerprint === fingerprint && row.fresh_fetched_at != null;
  const fetched = freshMatches ? row.fresh_fetched_at : row.content_fetched_at;
  const record: LastGoodRecord = {
    data,
    fetchedAt: typeof fetched === "string" ? fetched : fetched!.toISOString(),
    sourceMode: "live",
  };
  memory.set(key, record);
  committedFingerprints.set(key, fingerprint);
  absentKeys.delete(key);
  return record;
}

export async function preloadLastGood(): Promise<void> {
  if (syncSourceMode() === "replay" || preloaded) return;
  let rows: Array<LastGoodRow & { source_key: string }>;
  try {
    rows = await sql<LastGoodRow & { source_key: string }>(
    `select p.source_key,
            p.payload,
            p.fetched_at as content_fetched_at,
            p.content_fingerprint,
            f.fetched_at as fresh_fetched_at,
            f.content_fingerprint as fresh_fingerprint
       from source_last_good p
       left join source_freshness f on f.source_key = p.source_key`,
    );
  } catch {
    return;
  }
  for (const row of rows) rememberLoaded(row.source_key, row);
  preloaded = true;
}

function freshnessStatement(rows: Array<[string, PendingWrite]>): { kind: "query"; text: string; params: unknown[] } {
  const params: unknown[] = [];
  const values = rows.map(([key, row], index) => {
    params.push(key, row.fetchedAt, row.fingerprint);
    const base = index * 3;
    return `($${base + 1}, $${base + 2}::timestamptz, $${base + 3})`;
  });
  return {
    kind: "query",
    text: `insert into source_freshness (source_key, fetched_at, content_fingerprint)
     values ${values.join(",")}
     on conflict (source_key) do update
       set fetched_at = excluded.fetched_at,
           content_fingerprint = excluded.content_fingerprint`,
    params,
  };
}

function changedStatement(rows: Array<[string, PendingWrite]>): { kind: "query"; text: string; params: unknown[] } {
  const params: unknown[] = [];
  const values = rows.map(([key, row], index) => {
    params.push(key, row.serialized, row.fetchedAt, row.fingerprint);
    const base = index * 4;
    return `($${base + 1}, $${base + 2}, $${base + 3}::timestamptz, now(), $${base + 4})`;
  });
  return {
    kind: "query",
    text: `insert into source_last_good (source_key, payload, fetched_at, updated_at, content_fingerprint)
     values ${values.join(",")}
     on conflict (source_key) do update
       set payload = excluded.payload,
           fetched_at = excluded.fetched_at,
           content_fingerprint = excluded.content_fingerprint,
           updated_at = now()`,
    params,
  };
}

async function writeFreshness(rows: Array<[string, PendingWrite]>): Promise<void> {
  if (rows.length === 0) return;
  const statement = freshnessStatement(rows);
  await sql(statement.text, statement.params);
}

async function writeChangedRows(rows: Array<[string, PendingWrite]>): Promise<void> {
  if (rows.length === 0) return;
  const statement = changedStatement(rows);
  await sql(statement.text, statement.params);
}

export async function commitRefreshWrites(): Promise<void> {
  const buffer = refreshBuffer;
  refreshBuffer = null;
  if (!buffer || buffer.size === 0) return;
  const mode = failNextCommit ? failCommitMode : null;
  if (failNextCommit) {
    failNextCommit = false;
    failCommitMode = null;
  }
  if (mode === "before") throw new Error("injected last-good commit failure");
  const changed = [...buffer.entries()].filter(([key, row]) => committedFingerprints.get(key) !== row.fingerprint);
  const unchanged = [...buffer.entries()].filter(([key, row]) => committedFingerprints.get(key) === row.fingerprint);
  const embedded = (process.env.DATABASE_URL?.trim() ?? "") === "";
  if (!mode && embedded) {
    const steps: Array<{ kind: "query" | "exec"; text: string; params?: unknown[] }> = [{ kind: "exec", text: "begin" }];
    if (changed.length > 0) steps.push(changedStatement(changed));
    const freshRows = [...changed, ...unchanged];
    if (freshRows.length > 0) steps.push(freshnessStatement(freshRows));
    steps.push({ kind: "exec", text: "commit" });
    const writing = localBatch(steps);
    for (const row of buffer.values()) snapshotPending(row);
    await writing;
  } else {
    await withSqlTransaction(async () => {
      if (mode === "mid" && changed.length > 0) {
        await writeChangedRows(changed.slice(0, 1));
        throw new Error("injected last-good commit failure");
      }
      await writeChangedRows(changed);
      if (mode === "freshness") throw new Error("injected freshness write failure");
      await writeFreshness([...changed, ...unchanged]);
      if (mode === "commit") throw new Error("injected last-good commit failure");
    });
  }
  for (const [key, row] of buffer.entries()) rememberCommitted(key, row);
}

export async function saveSourceLastGood(key: string, data: unknown, fetchedAt: string): Promise<void> {
  const mode = syncSourceMode();
  if (mode === "replay") {
    memory.set(key, { data, fetchedAt, sourceMode: mode });
    return;
  }
  const serialized = JSON.stringify(data);
  const fingerprint = fingerprintSerialized(serialized, data);
  const pending: PendingWrite = { data, fetchedAt, serialized, fingerprint, sourceMode: mode, snapshotted: false };
  if (refreshBuffer) {
    refreshBuffer.set(key, pending);
    return;
  }
  snapshotPending(pending);
  if (committedFingerprints.get(key) === fingerprint) {
    await withSqlTransaction(async () => {
      await writeFreshness([[key, pending]]);
    });
    rememberCommitted(key, pending);
    return;
  }
  await withSqlTransaction(async () => {
    await writeChangedRows([[key, pending]]);
    await writeFreshness([[key, pending]]);
  });
  rememberCommitted(key, pending);
}

export function committedFingerprint(key: string): string | null {
  return committedFingerprints.get(key) ?? null;
}

export async function loadSourceLastGood(key: string): Promise<LastGoodRecord | null> {
  const mode = syncSourceMode();
  const pending = refreshBuffer?.get(key);
  if (pending && pending.sourceMode === mode) {
    return { data: snapshotPending(pending), fetchedAt: pending.fetchedAt, sourceMode: pending.sourceMode };
  }
  const cached = memory.get(key);
  if (cached) {
    if (mode === "live" && cached.sourceMode === "replay") return null;
    if (cached.sourceMode !== mode) return null;
    return cached;
  }
  if (mode === "replay") return null;
  if (preloaded || absentKeys.has(key)) return null;
  const rows = await sql<LastGoodRow>(
    `select p.payload,
            p.fetched_at as content_fetched_at,
            p.content_fingerprint,
            f.fetched_at as fresh_fetched_at,
            f.content_fingerprint as fresh_fingerprint
       from source_last_good p
       left join source_freshness f on f.source_key = p.source_key
      where p.source_key = $1`,
    [key],
  );
  const row = rows[0];
  if (!row) {
    absentKeys.add(key);
    return null;
  }
  return rememberLoaded(key, row);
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
