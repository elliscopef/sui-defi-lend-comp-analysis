import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assertNoReplayInProduction } from "./replay-guard";

interface RecordedCall {
  method: string;
  url: string;
  body: string | null;
  status: number;
  response: unknown;
}

let cached: Map<string, RecordedCall> | null = null;
let cachedMode: "live" | "replay" | null = null;
const responseText = new WeakMap<RecordedCall, string>();

function recordKey(method: string, url: string, body: string | null): string {
  return `${method}\n${url}\n${body ?? ""}`;
}

function records(): Map<string, RecordedCall> {
  const mode = process.env.HTTP_REPLAY_DIR?.trim() ? "replay" : "live";
  if (cached && cachedMode === mode) return cached;
  cached = null;
  cachedMode = mode;
  const index = new Map<string, RecordedCall>();
  const dir = process.env.HTTP_REPLAY_DIR?.trim();
  if (!dir) {
    cached = index;
    return cached;
  }
  const splitIndex = join(dir, "split", "index.json");
  if (existsSync(splitIndex)) {
    const split = JSON.parse(readFileSync(splitIndex, "utf8")) as {
      records: Array<{ method: string; url: string; body: string | null; status: number; file: string }>;
    };
    for (const row of split.records) {
      const key = recordKey(row.method, row.url, row.body ?? null);
      if (index.has(key)) continue;
      index.set(key, {
        method: row.method,
        url: row.url,
        body: row.body,
        status: row.status,
        response: row.file,
      });
    }
    cached = index;
    return cached;
  }
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { records: RecordedCall[] };
  for (const row of manifest.records) {
    const key = recordKey(row.method, row.url, row.body ?? null);
    if (!index.has(key)) index.set(key, row);
  }
  cached = index;
  return cached;
}

export function replayEnabled(): boolean {
  assertNoReplayInProduction();
  return Boolean(process.env.HTTP_REPLAY_DIR?.trim());
}

export async function replayFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method ?? "GET").toUpperCase();
  const body = typeof init?.body === "string" ? init.body : null;
  const hit = records().get(recordKey(method, url, body));
  if (!hit) throw new Error(`No recorded HTTP response for ${method} ${url}`);
  let payload = responseText.get(hit);
  if (payload === undefined) {
    const dir = process.env.HTTP_REPLAY_DIR?.trim();
    if (typeof hit.response === "string" && dir && existsSync(join(dir, "split", hit.response))) {
      payload = readFileSync(join(dir, "split", hit.response), "utf8");
    } else {
      payload = typeof hit.response === "string" ? hit.response : JSON.stringify(hit.response);
    }
    responseText.set(hit, payload);
  }
  if (payload.length > 200_000) await new Promise((resolve) => setImmediate(resolve));
  return new Response(payload, { status: hit.status, headers: { "content-type": "application/json" } });
}

export function fetchWithReplay(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (replayEnabled()) return replayFetch(input, init);
  return fetch(input, init);
}
