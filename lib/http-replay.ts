import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { assertNoReplayInProduction } from "./replay-guard";

interface RecordedCall {
  method: string;
  url: string;
  body: string | null;
  status: number;
  response: unknown;
}

let cached: Map<string, RecordedCall> | null = null;
let cachedDir: string | null = null;
const responseText = new WeakMap<RecordedCall, string>();
const parsedResponses = new WeakMap<RecordedCall, unknown>();

function recordKey(method: string, url: string, body: string | null): string {
  return `${method}\n${url}\n${body ?? ""}`;
}

function records(): Map<string, RecordedCall> {
  const dir = process.env.HTTP_REPLAY_DIR?.trim() ?? "";
  if (cached && cachedDir === dir) return cached;
  cached = null;
  cachedDir = dir;
  const index = new Map<string, RecordedCall>();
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

function recordedHit(input: RequestInfo | URL, init?: RequestInit): RecordedCall {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method ?? "GET").toUpperCase();
  const body = typeof init?.body === "string" ? init.body : null;
  const hit = records().get(recordKey(method, url, body));
  if (!hit) throw new Error(`No recorded HTTP response for ${method} ${url}`);
  return hit;
}

function recordedText(hit: RecordedCall): string {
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
  return payload;
}

let parseWorker: Worker | null = null;
let parseSeq = 0;
const parsePending = new Map<number, { resolve: (data: unknown) => void; reject: (error: Error) => void }>();

function parseInWorker(path: string): Promise<unknown> {
  if (!parseWorker) {
    parseWorker = new Worker(new URL("./replay-parse-worker.mjs", import.meta.url));
    parseWorker.on("message", (message: { id: number; data?: unknown; error?: string }) => {
      const pending = parsePending.get(message.id);
      if (!pending) return;
      parsePending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error));
      else pending.resolve(message.data);
    });
    parseWorker.on("error", (error) => {
      for (const pending of parsePending.values()) pending.reject(error);
      parsePending.clear();
      parseWorker = null;
    });
    parseWorker.on("exit", (code) => {
      if (parsePending.size === 0) return;
      for (const pending of parsePending.values()) pending.reject(new Error(`Replay parse worker exited with code ${code}`));
      parsePending.clear();
      parseWorker = null;
    });
  }
  const id = ++parseSeq;
  return new Promise((resolve, reject) => {
    parsePending.set(id, { resolve, reject });
    parseWorker?.postMessage({ id, path });
  });
}

export async function replayParsed(input: RequestInfo | URL, init?: RequestInit): Promise<{ status: number; data: unknown }> {
  const hit = recordedHit(input, init);
  let data = parsedResponses.get(hit);
  if (data === undefined) {
    const dir = process.env.HTTP_REPLAY_DIR?.trim();
    const splitPath = typeof hit.response === "string" && dir ? join(dir, "split", hit.response) : null;
    if (splitPath && existsSync(splitPath) && statSync(splitPath).size > 1_000_000) {
      data = await parseInWorker(splitPath);
    } else {
      data = JSON.parse(recordedText(hit)) as unknown;
    }
    parsedResponses.set(hit, data);
  }
  return { status: hit.status, data };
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
  return new Response(payload, { status: hit.status, headers: { "content-type": "application/json" } });
}

export function fetchWithReplay(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (replayEnabled()) return replayFetch(input, init);
  return fetch(input, init);
}
