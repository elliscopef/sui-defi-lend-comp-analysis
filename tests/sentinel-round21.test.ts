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

import { getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import { sourceIsIncomplete, staticRequiredMembers } from "../lib/decision-sources";
import { FIELD_SPECS, secondaryFieldsInvalid } from "../lib/field-specs";
import type { FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { assertNoReplayInProduction } from "../lib/replay-guard";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";

function realBundle(): FetchBundle {
  return JSON.parse(readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8")) as FetchBundle;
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

async function savedScore(): Promise<number | null> {
  return ((await loadSourceLastGood("decisionSafety"))?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null;
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
  await sql("delete from source_last_good");
  delete process.env.HTTP_REPLAY_DIR;
  delete process.env.REQUIRED_ID_OVERRIDES;
});

afterEach(() => {
  delete process.env.HTTP_REPLAY_DIR;
  delete process.env.REQUIRED_ID_OVERRIDES;
  vi.restoreAllMocks();
});

describe("SENTINEL round 21", () => {
  it("keeps a healthy 79.9 aggressive score on cache, cooldown, and concurrent reads", async () => {
    h.fetchAllSources.mockResolvedValue(positiveMacro(realBundle()));
    const fresh = (await getDashboard({ refresh: true })).payload;
    expect(fresh.overallStatus).toBe("ok");
    expect(fresh.decision_engine.score).toBe(79.9);
    expect(fresh.decision_engine.posture).toBe("aggressive");

    const cached = (await getDashboard({})).payload;
    expect(cached.decision_engine.score).toBe(79.9);
    expect(cached.decision_engine.posture).toBe("aggressive");

    const cooldown = await getDashboard({ refresh: true });
    expect(cooldown.cooldown).toBe(true);
    expect(cooldown.payload.decision_engine.score).toBe(79.9);
    expect(cooldown.payload.decision_engine.posture).toBe("aggressive");

    resetDashboardMemory();
    h.fetchAllSources.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(positiveMacro(realBundle())), 30)));
    const [first, second] = await Promise.all([getDashboard({ refresh: true }), getDashboard({ refresh: true })]);
    expect(first.payload.decision_engine.score).toBe(79.9);
    expect(first.payload.decision_engine.posture).toBe("aggressive");
    expect(second.payload.decision_engine.score).toBe(79.9);
    expect(second.payload.decision_engine.posture).toBe("aggressive");
  }, 30_000);

  it("still clamps a degraded override and an exception fallback to 54.9", async () => {
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    await getDashboard({});
    process.env.REQUIRED_ID_OVERRIDES = "{";
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    const degraded = (await getDashboard({})).payload;
    expect(degraded.decision_engine.score).toBe(54.9);
    expect(degraded.decision_engine.posture).toBe("balanced");

    delete process.env.REQUIRED_ID_OVERRIDES;
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    await getDashboard({});
    h.fetchAllSources.mockRejectedValueOnce(new Error("pull exploded"));
    const fallback = (await getDashboard({ refresh: true })).payload;
    expect(fallback.meta.served_from_last_good).toBe(true);
    expect(fallback.decision_engine.score).toBe(54.9);
    expect(fallback.decision_engine.posture).toBe("balanced");
  }, 30_000);

  it("refuses replay in production and does not save a replay baseline in development", async () => {
    const previousNode = process.env.NODE_ENV;
    const previousVitest = process.env.VITEST;
    process.env.HTTP_REPLAY_DIR = "tests/fixtures/http-2027-01-01";
    Object.defineProperty(process.env, "NODE_ENV", { value: "production", configurable: true, writable: true, enumerable: true });
    expect(() => assertNoReplayInProduction()).toThrow("Refusing to start: VITEST is set in production or on the deployed host");
    Object.defineProperty(process.env, "NODE_ENV", { value: previousNode, configurable: true, writable: true, enumerable: true });
    if (previousVitest === undefined) delete process.env.VITEST;
    else process.env.VITEST = previousVitest;

    const actual = await vi.importActual<typeof import("../lib/fetch-bundle")>("../lib/fetch-bundle");
    h.fetchAllSources.mockImplementation(() => actual.fetchAllSources());
    const payload = (await getDashboard({})).payload;
    expect(payload.meta.source_mode).toBe("replay");
    expect(payload.decision_engine.score).toBe(62.4);
    expect(await savedScore()).toBeNull();
    const banner = readFileSync("components/DashboardApp.tsx", "utf8");
    expect(banner).toContain("Replay data is not live");
    expect(readFileSync("instrumentation.ts", "utf8")).toContain("assertNoReplayInProduction");
    expect(process.env.HTTP_REPLAY_DIR).toBe("tests/fixtures/http-2027-01-01");
  }, 60_000);

  it("requires all 35 NAVI pool ids and treats removal of WBTC id 8 as incomplete", async () => {
    expect(staticRequiredMembers("naviPools")).toHaveLength(35);
    expect(staticRequiredMembers("naviPools")).toEqual(expect.arrayContaining(["8", "21", "32"]));
    const bundle = realBundle();
    expect(bundle.naviPools.ok).toBe(true);
    if (!bundle.naviPools.ok) throw new Error("navi");
    bundle.naviPools = {
      ok: true,
      data: { data: bundle.naviPools.data.data.filter((row) => String(row.id) !== "8") },
      latencyMs: 1,
      status: 200,
    };
    expect(sourceIsIncomplete("naviPools", bundle.naviPools, { bundle })).toBe(true);
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(bundle));
    const payload = (await getDashboard({})).payload;
    expect(payload.overallStatus).toBe("partial");
    expect(await savedScore()).toBeNull();
  }, 20_000);

  it("records 0 defect-class offensive saves across the field mutation harness", async () => {
    const mutations: unknown[] = [null, -1, "", "text", [], 1e308];
    let defectClass = 0;
    const defects: string[] = [];
    for (const spec of FIELD_SPECS) {
      for (const mutation of mutations) {
        if ((spec.field === "apy" || spec.field === "apyBase" || spec.field === "apyReward") && mutation === null) continue;
        resetLastGoodMemory();
        resetDashboardMemory();
        await sql("delete from source_last_good");
        const bundle = positiveMacro(realBundle());
        mutateField(bundle, spec.source, spec.field, mutation);
        h.fetchAllSources.mockResolvedValueOnce(bundle);
        const payload = (await getDashboard({})).payload;
        const saved = await savedScore();
        const offensive = payload.decision_engine.posture === "aggressive" || payload.decision_engine.posture === "selective_offense";
        if (offensive && saved != null) {
          defectClass += 1;
          defects.push(`${spec.source}.${spec.field}=${String(mutation)}`);
        }
      }
    }
    console.log("round 21 defect class", { defectClass, defects, specs: FIELD_SPECS.length });
    expect(defectClass).toBe(0);
    const negativeApr = realBundle();
    expect(negativeApr.merklOpportunities.ok).toBe(true);
    if (!negativeApr.merklOpportunities.ok) throw new Error("merkl");
    const rows = structuredClone(negativeApr.merklOpportunities.data);
    rows[0] = { ...rows[0], apr: -1 };
    expect(secondaryFieldsInvalid("merklOpportunities", rows)).toBe(true);
  }, 240_000);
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
  } else if (source === "merklOpportunities" || source === "merklCampaigns" || source === "historicalChainTvl" || source === "stablecoins") {
    const rows = data as unknown as Array<Record<string, unknown>>;
    rows[0] = { ...rows[0], [field]: value };
    (bundle as unknown as Record<string, unknown>)[source] = { ok: true, data: rows, latencyMs: 1, status: 200 };
    return;
  } else if (source === "naviPools") {
    data.data = (data.data as Array<Record<string, unknown>>).map((row, index) => (index === 0 ? { ...row, [field]: value } : row));
  } else if (source === "voloVaults") {
    data.data = (data.data as Array<Record<string, unknown>>).map((row, index) => (index === 0 ? { ...row, [field]: value } : row));
  } else {
    data[field] = value;
  }
  (bundle as unknown as Record<string, unknown>)[source] = { ok: true, data, latencyMs: 1, status: 200 };
}
