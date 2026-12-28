import { emptyUserIndexSnapshot, runUserIndexScan } from "./scan";
import type { UserIndexSnapshot } from "./types";

const SCAN_INTERVAL_MS = 3 * 60 * 60 * 1000;

let snapshot: UserIndexSnapshot = emptyUserIndexSnapshot();
let inflight: Promise<UserIndexSnapshot> | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let started = false;

export function getUserIndexSnapshot(): UserIndexSnapshot {
  return snapshot;
}

export function isUserIndexFresh(maxAgeMs = SCAN_INTERVAL_MS): boolean {
  if (!snapshot.fetched_at || snapshot.status !== "ready") return false;
  return Date.now() - Date.parse(snapshot.fetched_at) < maxAgeMs;
}

async function runAndStore(): Promise<UserIndexSnapshot> {
  snapshot = {
    ...snapshot,
    status: snapshot.fetched_at ? snapshot.status : "scanning",
    started_at: snapshot.started_at ?? new Date().toISOString(),
  };
  try {
    const next = await runUserIndexScan();
    if (next.status === "ready" || !snapshot.fetched_at) {
      snapshot = next;
    } else {
      snapshot = {
        ...snapshot,
        status: "ready",
        error: next.error,
      };
    }
    return snapshot;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!snapshot.fetched_at) {
      snapshot = {
        ...emptyUserIndexSnapshot(message),
        status: "error",
        error: message,
      };
    } else {
      snapshot = { ...snapshot, error: message };
    }
    return snapshot;
  }
}

export function ensureUserIndexStarted(): void {
  if (started) return;
  started = true;
  inflight = runAndStore().finally(() => {
    inflight = null;
  });
  timer = setInterval(() => {
    if (inflight) return;
    inflight = runAndStore().finally(() => {
      inflight = null;
    });
  }, SCAN_INTERVAL_MS);
  if (typeof timer === "object" && "unref" in timer) {
    timer.unref();
  }
}

export function userIndexScanInFlight(): boolean {
  return inflight !== null;
}
