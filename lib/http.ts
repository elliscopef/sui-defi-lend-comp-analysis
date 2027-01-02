import { createHash } from "node:crypto";
import { fetchWithReplay, replayEnabled, replayParsed } from "./http-replay";

export function hashInputBytes(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export interface FetchOk<T> {
  ok: true;
  data: T;
  latencyMs: number;
  status: number;
  inputHash?: string;
  droppedCount?: number;
  droppedRequired?: string[];
  filteredCount?: number;
  malformedCount?: number;
}

export interface FetchFail {
  ok: false;
  error: string;
  latencyMs: number;
  status: number | null;
}

export type FetchResult<T> = FetchOk<T> | FetchFail;

const DEFAULT_HEADERS = {
  Accept: "application/json",
  "Accept-Encoding": "gzip",
  "User-Agent": "NAVI-Intel/1.0 (private executive dashboard)",
};

export async function fetchJson<T>(
  url: string,
  timeoutMs: number,
  init?: RequestInit,
): Promise<FetchResult<T>> {
  const started = Date.now();
  try {
    if (replayEnabled()) {
      const recorded = await replayParsed(url, init);
      const latencyMs = Date.now() - started;
      if (recorded.status < 200 || recorded.status >= 300) {
        return { ok: false, error: `HTTP ${recorded.status}`, latencyMs, status: recorded.status };
      }
      const data = recorded.data as T & { errors?: Array<{ message?: string }> };
      if (data && typeof data === "object" && Array.isArray(data.errors) && data.errors.length) {
        return {
          ok: false,
          error: data.errors.map((e) => e.message ?? "GraphQL error").join("; "),
          latencyMs,
          status: recorded.status,
        };
      }
      return { ok: true, data, latencyMs, status: recorded.status, inputHash: recorded.inputHash };
    }
    const res = await fetchWithReplay(url, {
      ...init,
      headers: { ...DEFAULT_HEADERS, ...(init?.headers ?? {}) },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return {
        ok: false,
        error: `HTTP ${res.status} ${res.statusText}`.trim(),
        latencyMs,
        status: res.status,
      };
    }
    const raw = await res.text();
    const data = JSON.parse(raw) as T & { errors?: Array<{ message?: string }> };
    if (data && typeof data === "object" && Array.isArray(data.errors) && data.errors.length) {
      return {
        ok: false,
        error: data.errors.map((e) => e.message ?? "GraphQL error").join("; "),
        latencyMs,
        status: res.status,
      };
    }
    return { ok: true, data, latencyMs, status: res.status, inputHash: hashInputBytes(raw) };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message, latencyMs, status: null };
  }
}

export async function postJson<T>(
  url: string,
  body: unknown,
  timeoutMs: number,
): Promise<FetchResult<T>> {
  return fetchJson<T>(url, timeoutMs, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
