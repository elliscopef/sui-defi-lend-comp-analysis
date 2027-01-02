import { realShapedBundle } from "./fixture-cache";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  snapshot: null as unknown,
  fetchAllSources: vi.fn(),
}));

vi.mock("../lib/user-index/store", () => ({
  ensureUserIndexStarted: vi.fn(),
  getUserIndexSnapshot: () => h.snapshot,
}));

vi.mock("../lib/fetch-bundle", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/fetch-bundle")>()),
  fetchAllSources: h.fetchAllSources,
}));

import { GET as versionGet } from "../app/api/version/route";
import { GET as progressGet } from "../app/api/dashboard/progress/route";
import { getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import { sourceIsIncomplete } from "../lib/decision-sources";
import { FIELD_SPECS } from "../lib/field-specs";
import type { FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory, saveSourceLastGood } from "../lib/last-good-store";
import { assertNoReplayInProduction } from "../lib/replay-guard";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";

function realBundle(): FetchBundle {
  return realShapedBundle();
}

function positiveMacro(bundle: FetchBundle): FetchBundle {
  if (bundle.stablecoins.ok) {
    const rows = bundle.stablecoins.data;
    const latestDate = Number(rows.at(-1)?.date);
    const target = latestDate - 30 * 86400;
    let best = rows[0];
    let bestDiff = Infinity;
    for (const row of rows) {
      const diff = Math.abs(Number(row.date) - target);
      if (diff < bestDiff) {
        best = row;
        bestDiff = diff;
      }
    }
    const base = best.totalCirculatingUSD?.peggedUSD ?? 1;
    rows[rows.length - 1] = { ...rows[rows.length - 1], totalCirculatingUSD: { peggedUSD: base * 1.12 } };
  }
  bundle.wormhole7d = { ok: true, data: { txs: [{ chain: 1, volume: 1, destinations: [{ chain: 21, volume: 40_000_000 }] }] }, latencyMs: 1, status: 200 };
  bundle.wormhole30d = { ok: true, data: { txs: [{ chain: 1, volume: 1, destinations: [{ chain: 21, volume: 80_000_000 }] }] }, latencyMs: 1, status: 200 };
  return bundle;
}

async function snapshotStore(): Promise<string> {
  const rows = await sql<{ source_key: string; payload: unknown; fetched_at: string }>(
    "select source_key, payload, fetched_at from source_last_good order by source_key",
  );
  return JSON.stringify(rows);
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
  await sql("delete from source_last_good");
  delete process.env.HTTP_REPLAY_DIR;
});

afterEach(() => {
  delete process.env.HTTP_REPLAY_DIR;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("SENTINEL round 22", () => {
  it("leaves every persistent row and the saved G1 guardrail unchanged after a positive replay", async () => {
    await saveSourceLastGood(
      "decisionSafety",
      { healthyScore: 62.4, healthyPosture: "balanced", guardrails: [{ id: "G1", reason: "held", capped_to: "balanced" }] },
      "2027-01-01T00:00:00.000Z",
    );
    await saveSourceLastGood("coinPrices", { "0x2::sui::SUI": 1 }, "2027-01-01T00:00:00.000Z");
    const before = await snapshotStore();
    process.env.HTTP_REPLAY_DIR = "tests/fixtures/http-2027-01-01";
    const actual = await vi.importActual<typeof import("../lib/fetch-bundle")>("../lib/fetch-bundle");
    h.fetchAllSources.mockImplementation(() => actual.fetchAllSources());
    const payload = (await getDashboard({})).payload;
    expect(payload.meta.source_mode).toBe("replay");
    expect(await snapshotStore()).toBe(before);
    delete process.env.HTTP_REPLAY_DIR;
    resetLastGoodMemory();
    const saved = (await loadSourceLastGood("decisionSafety"))?.data as { guardrails?: Array<{ id: string }>; healthyScore?: number };
    expect(saved.healthyScore).toBe(62.4);
    expect(saved.guardrails).toEqual([{ id: "G1", reason: "held", capped_to: "balanced" }]);
  });

  it("refuses VITEST, NODE_ENV=test, and VERCEL outside production mode", () => {
    const previous = {
      node: process.env.NODE_ENV,
      vitest: process.env.VITEST,
      vercel: process.env.VERCEL,
    };
    try {
      Object.defineProperty(process.env, "NODE_ENV", { value: "production", configurable: true, writable: true, enumerable: true });
      process.env.VITEST = "true";
      expect(() => assertNoReplayInProduction()).toThrow("Refusing to start: VITEST is set in production or on the deployed host");
      process.env.VITEST = "";
      Object.defineProperty(process.env, "NODE_ENV", { value: "test", configurable: true, writable: true, enumerable: true });
      process.env.VERCEL = "1";
      expect(() => assertNoReplayInProduction()).toThrow("Refusing to start: NODE_ENV=test is set in production or on the deployed host");
      Object.defineProperty(process.env, "NODE_ENV", { value: "development", configurable: true, writable: true, enumerable: true });
      process.env.HTTP_REPLAY_DIR = "tests/fixtures/http-2027-01-01";
      expect(() => assertNoReplayInProduction()).toThrow("Refusing to start: HTTP_REPLAY_DIR is set in production or on the deployed host");
      delete process.env.VERCEL;
      process.env.VERCEL_ENV = "preview";
      expect(() => assertNoReplayInProduction()).toThrow("Refusing to start: HTTP_REPLAY_DIR is set in production or on the deployed host");
      delete process.env.VERCEL_ENV;
    } finally {
      Object.defineProperty(process.env, "NODE_ENV", { value: previous.node, configurable: true, writable: true, enumerable: true });
      process.env.VITEST = previous.vitest;
      if (previous.vercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = previous.vercel;
      delete process.env.HTTP_REPLAY_DIR;
    }
  });

  it("puts source_mode on the version and progress APIs", async () => {
    const version = await versionGet(new Request("http://local/api/version"));
    const progress = await progressGet(new Request("http://local/api/dashboard/progress"));
    expect(version.status).toBe(200);
    expect(progress.status).toBe(200);
    expect((await version.json() as { source_mode: string }).source_mode).toBe("live");
    expect((await progress.json() as { source_mode: string }).source_mode).toBe("live");
    process.env.HTTP_REPLAY_DIR = "tests/fixtures/http-2027-01-01";
    expect((await (await versionGet(new Request("http://local/api/version"))).json() as { source_mode: string }).source_mode).toBe("replay");
    expect((await (await progressGet(new Request("http://local/api/dashboard/progress"))).json() as { source_mode: string }).source_mode).toBe("replay");
  });

  it("shows Replay in the header and hides the aggressive strategy scenario when degraded", () => {
    const ui = readFileSync("components/DashboardApp.tsx", "utf8");
    expect(ui).toContain('payload?.meta.source_mode === "replay" ? "Replay"');
    expect(ui).toContain("payload.overallStatus !== \"ok\" || payload.decision_engine.confidence === \"degraded\" || payload.meta.served_from_last_good");
  });

  it("records 0 defect-class offensive saves for the remaining field and duplicate cases", async () => {
    let defectClass = 0;
    const defects: string[] = [];
    const record = async (name: string, bundle: FetchBundle) => {
      resetLastGoodMemory();
      resetDashboardMemory();
      await sql("delete from source_last_good");
      h.fetchAllSources.mockResolvedValueOnce(bundle);
      const payload = (await getDashboard({})).payload;
      const saved = ((await loadSourceLastGood("decisionSafety"))?.data as { healthyScore?: number } | undefined)?.healthyScore ?? null;
      const offensive = payload.decision_engine.posture === "aggressive" || payload.decision_engine.posture === "selective_offense";
      if (offensive && saved != null) {
        defectClass += 1;
        defects.push(name);
      }
    };
    expect(FIELD_SPECS.length).toBeGreaterThan(0);
    for (const key of ["wormhole7d", "wormhole30d", "merklCampaigns", "merklOpportunities", "stablecoins", "historicalChainTvl", "voloVaults"] as const) {
      const bundle = positiveMacro(realBundle());
      const result = bundle[key];
      if (!result.ok) throw new Error(key);
      const data = structuredClone(result.data) as { txs?: unknown[]; data?: unknown[] } | unknown[];
      if (Array.isArray(data) && data[0] && typeof data[0] === "object") {
        const copy = { ...(data[0] as Record<string, unknown>), date: 1, apr: 99, tvl: 1, dailyRewards: 1 };
        (bundle as unknown as Record<string, unknown>)[key] = { ok: true, data: [...data, copy], latencyMs: 1, status: 200 };
      } else if (!Array.isArray(data) && Array.isArray(data.txs) && data.txs[0]) {
        const copy = { ...(data.txs[0] as Record<string, unknown>), volume: 2 };
        (bundle as unknown as Record<string, unknown>)[key] = { ok: true, data: { ...data, txs: [...data.txs, copy] }, latencyMs: 1, status: 200 };
      } else if (!Array.isArray(data) && Array.isArray(data.data) && data.data[0]) {
        const copy = { ...(data.data[0] as Record<string, unknown>), totalStakedUsd: 1 };
        (bundle as unknown as Record<string, unknown>)[key] = { ok: true, data: { data: [...data.data, copy] }, latencyMs: 1, status: 200 };
      }
      expect(sourceIsIncomplete(key, (bundle as unknown as Record<string, { ok: boolean }>)[key] as never, { bundle })).toBe(true);
      await record(`${key} conflicting duplicate`, bundle);
    }
    console.log("round 22 defect class", { defectClass, defects });
    expect(defectClass).toBe(0);
  });

  it.each(FIELD_SPECS.map((spec) => spec))("records 0 defect-class offensive saves for $source.$field", async (spec) => {
    const mutations: unknown[] = [null, -1, "", "text", [], 1e308];
    for (const mutation of mutations) {
      if ((spec.field === "apy" || spec.field === "apyBase" || spec.field === "apyReward") && mutation === null) continue;
      resetLastGoodMemory();
      resetDashboardMemory();
      await sql("delete from source_last_good");
      const bundle = positiveMacro(realBundle());
      mutateField(bundle, spec.source, spec.field, mutation);
      h.fetchAllSources.mockResolvedValueOnce(bundle);
      const payload = (await getDashboard({})).payload;
      const saved = ((await loadSourceLastGood("decisionSafety"))?.data as { healthyScore?: number } | undefined)?.healthyScore ?? null;
      const offensive = payload.decision_engine.posture === "aggressive" || payload.decision_engine.posture === "selective_offense";
      expect(offensive && saved != null, `${spec.source}.${spec.field}=${String(mutation)}`).toBe(false);
    }
  });
});

function mutateField(bundle: FetchBundle, source: string, field: string, value: unknown): void {
  const result = (bundle as unknown as Record<string, { ok: boolean; data: unknown }>)[source];
  if (!result?.ok) throw new Error(source);
  const data = structuredClone(result.data) as Record<string, unknown>;
  if (source === "naviStats") {
    const inner = (data.data ?? {}) as Record<string, unknown>;
    inner[field] = value;
    data.data = inner;
  } else if (source === "yields") {
    data.data = (data.data as Array<Record<string, unknown>>).map((row) => (row.chain === "Sui" && row.project === "suilend" ? { ...row, [field]: value } : row));
  } else if (source === "onchainPools") {
    data.pools = (data.pools as Array<Record<string, unknown>>).map((row, index) => (index === 0 ? { ...row, [field]: value } : row));
  } else if (source === "naviPools") {
    data.data = (data.data as Array<Record<string, unknown>>).map((row, index) => (index === 0 ? { ...row, [field]: value } : row));
  } else if (source === "merklOpportunities" || source === "merklCampaigns" || source === "historicalChainTvl" || source === "stablecoins") {
    const rows = data as unknown as Array<Record<string, unknown>>;
    rows[0] = { ...rows[0], [field]: value };
    (bundle as unknown as Record<string, unknown>)[source] = { ok: true, data: rows, latencyMs: 1, status: 200 };
    return;
  } else if (source === "voloVaults") {
    data.data = (data.data as Array<Record<string, unknown>>).map((row, index) => (index === 0 ? { ...row, [field]: value } : row));
  } else {
    data[field] = value;
  }
  (bundle as unknown as Record<string, unknown>)[source] = { ok: true, data, latencyMs: 1, status: 200 };
}
