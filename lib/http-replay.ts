import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertNoReplayInProduction } from "./replay-guard";

interface RecordedCall {
  method: string;
  url: string;
  body: string | null;
  status: number;
  response: unknown;
}

let cached: RecordedCall[] | null = null;
let cachedMode: "live" | "replay" | null = null;

function records(): RecordedCall[] {
  const mode = process.env.HTTP_REPLAY_DIR?.trim() ? "replay" : "live";
  if (cached && cachedMode === mode) return cached;
  cached = null;
  cachedMode = mode;
  const dir = process.env.HTTP_REPLAY_DIR?.trim();
  if (!dir) return [];
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { records: RecordedCall[] };
  cached = manifest.records;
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
  const hit = records().find((row) => row.method === method && row.url === url && (row.body ?? null) === body);
  if (!hit) throw new Error(`No recorded HTTP response for ${method} ${url}`);
  const payload = typeof hit.response === "string" ? hit.response : JSON.stringify(hit.response);
  return new Response(payload, { status: hit.status, headers: { "content-type": "application/json" } });
}

export function fetchWithReplay(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (replayEnabled()) return replayFetch(input, init);
  return fetch(input, init);
}
