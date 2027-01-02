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
import { resetLocalDbForTests } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory, saveSourceLastGood } from "../lib/last-good-store";
import * as lastGood from "../lib/last-good-store";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import type { DashboardPayload } from "../lib/types";

const COIN_A = "0xaaa::usdc::USDC";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}
function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}

function protocol(tvl: number, borrowed: number) {
  const now = Math.floor(Date.now() / 1000);
  return ok({
    currentChainTvls: { Sui: tvl, "Sui-borrowed": borrowed },
    chainTvls: {
      Sui: {
        tvl: [
          { date: now - 8 * 86400, totalLiquidityUSD: tvl * 0.98 },
          { date: now, totalLiquidityUSD: tvl },
        ],
      },
      "Sui-borrowed": {
        tvl: [
          { date: now - 8 * 86400, totalLiquidityUSD: borrowed * 0.97 },
          { date: now, totalLiquidityUSD: borrowed },
        ],
      },
    },
  });
}

function healthyBundle(): FetchBundle {
  const now = Math.floor(Date.now() / 1000);
  return {
    startedAt: Date.now(),
    chains: ok([{ name: "Sui", tvl: 400_000_000 }]),
    historicalChainTvl: ok([
      { date: now - 30 * 86400, tvl: 390_000_000 },
      { date: now, tvl: 400_000_000 },
    ]),
    stablecoins: ok([
      { date: now - 30 * 86400, totalCirculatingUSD: { peggedUSD: 500_000_000 } },
      { date: now, totalCirculatingUSD: { peggedUSD: 520_000_000 } },
    ]),
    dexs: ok({ total24h: 1 }),
    suiPrice: ok({ coins: { "coingecko:sui": { price: 1, timestamp: 1 } } }),
    suiPct1d: ok({ coins: { "coingecko:sui": 1 } }),
    suiPct7d: ok({ coins: { "coingecko:sui": 1 } }),
    wormhole7d: ok({ txs: [{ destinations: [{ chain: 21, volume: 8_000_000 }] }] }),
    wormhole30d: ok({ txs: [{ destinations: [{ chain: 21, volume: 20_000_000 }] }] }),
    bridgeAggregators: ok({ total7d: 1 }),
    protocols: {
      "navi-lending": protocol(50_000_000, 30_000_000),
      suilend: protocol(100_000_000, 40_000_000),
      "fluid-lending": protocol(30_000_000, 10_000_000),
      "current-lending": protocol(20_000_000, 10_000_000),
    },
    fees: ok({
      protocols: [
        { slug: "navi-lending", total30d: 500_000 },
        { slug: "suilend", total30d: 400_000 },
        { slug: "fluid-lending", total30d: 250_000 },
        { slug: "current-lending", total30d: 120_000 },
      ],
    }),
    revenue: ok({
      protocols: [
        { slug: "navi-lending", total30d: 400_000 },
        { slug: "suilend", total30d: 300_000 },
        { slug: "fluid-lending", total30d: 200_000 },
        { slug: "current-lending", total30d: 100_000 },
      ],
    }),
    yields: ok({
      data: [
        {
          pool: "suilend-usdc-native",
          project: "suilend",
          symbol: "USDC",
          chain: "Sui",
          poolMeta: null,
          tvlUsd: 9_000_000,
          apyBase: 2.9,
          apyReward: 0.2,
          apy: 3.1,
          underlyingTokens: [COIN_A],
        },
      ],
    }),
    merklOpportunities: ok([
      { id: "opp-fluid", name: "Fluid USDC", protocol: { id: "fluid" }, apr: 8, tvl: 9_000_000, dailyRewards: 1000 },
    ]),
    merklCampaigns: ok([
      {
        campaignId: "0xcampaign-good",
        opportunityId: "opp-fluid",
        type: "FLUID_SUI_LENDING",
        startTimestamp: now - 86400,
        endTimestamp: now + 10 * 86400,
        amount: "1800000000000000",
        dailyRewards: 1000,
        params: { symbolUnderlyingToken: "USDC" },
      },
    ]),
    naviPools: ok({
      data: [
        {
          id: 10,
          totalSupplyAmount: "3650000000000000",
          borrowedAmount: "1000000000000000",
          token: { symbol: "USDC" },
          oracle: { price: "1" },
          supplyIncentiveApyInfo: { vaultApr: "4", boostedApr: "2", apy: "6" },
        },
      ],
    }),
    naviStats: ok({ data: { tvl: 52_000_000, userAmount: 10 } }),
    graphqlUsers: ok({ data: {} }),
    graphqlPools: ok({ data: { address: { dynamicFields: { nodes: [] } } } }),
    onchainPools: ok({
      pools: [
        {
          protocol_id: "suilend",
          symbol: "USDC",
          coin_type: COIN_A,
          supplied_native: 10,
          borrowed_native: 4,
          available_native: 6,
          decimals: 6,
          method: "fixture A",
        },
      ],
      errors: [],
    }),
    coinPrices: ok({ [COIN_A]: 1 }),
    voloVaults: ok({ data: [{ totalStakedUsd: 3_700_000 }] }),
  };
}

function decisionSnap(payload: DashboardPayload) {
  return {
    score: payload.decision_engine.score,
    posture: payload.decision_engine.posture,
    confidence: payload.decision_engine.confidence,
    overall: payload.overallStatus,
    guardrails: payload.decision_engine.guardrail_overrides.map((item) => item.id),
  };
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SENTINEL round 8 macro and baseline", () => {
  it("cold start with malformed macro stays non-offensive and is not saved as the healthy baseline", async () => {
    const bundle = healthyBundle();
    bundle.stablecoins = ok([{ date: 1 }] as never);
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    const snap = decisionSnap(payload);
    console.log("malformed macro cold start", snap);
    expect(["balanced", "conservative", "insufficient_data"]).toContain(snap.posture);
    expect(snap.posture).not.toBe("aggressive");
    expect(snap.posture).not.toBe("selective_offense");
    expect(payload.overallStatus).not.toBe("ok");
    const saved = await loadSourceLastGood("decisionSafety");
    expect((saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null).toBeNull();
  });

  it("cold start with stablecoins 503 caps posture and marks the dashboard partial", async () => {
    const bundle = healthyBundle();
    bundle.stablecoins = fail("stablecoins 503");
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    const snap = decisionSnap(payload);
    console.log("stablecoins 503 cold start", snap);
    expect(["balanced", "conservative", "insufficient_data"]).toContain(snap.posture);
    expect(snap.confidence).toBe("degraded");
    expect(payload.overallStatus).toBe("partial");
  });

  it("a revenue-only outage does not overwrite the saved healthy score", async () => {
    const healthyBundleReal = JSON.parse(readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8")) as FetchBundle;
    h.fetchAllSources.mockResolvedValueOnce(healthyBundleReal);
    const healthy = (await getDashboard({})).payload;
    const savedHealthy = await loadSourceLastGood("decisionSafety");
    const baselineScore = (savedHealthy?.data as { healthyScore: number | null } | undefined)?.healthyScore ?? null;
    expect(baselineScore).toBe(healthy.decision_engine.score);

    const outage = JSON.parse(readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8")) as FetchBundle;
    outage.revenue = fail("revenue 503");
    h.fetchAllSources.mockResolvedValueOnce(outage);
    const payload = (await getDashboard({ refresh: true })).payload;
    const after = await loadSourceLastGood("decisionSafety");
    console.log("revenue-only outage", decisionSnap(payload), after?.data);
    expect(payload.decision_engine.confidence).toBe("degraded");
    expect(payload.sections.protocols.data?.some((row) => row.revenue_30d_usd.provenance === "stale")).toBe(true);
    expect((after?.data as { healthyScore: number | null }).healthyScore).toBe(baselineScore);
  });

  it("live macro clears a saved G1 even when another input is stale", async () => {
    await saveSourceLastGood(
      "decisionSafety",
      {
        healthyScore: 40,
        healthyPosture: "balanced",
        guardrails: [{ id: "G1", reason: "held", capped_to: "balanced" }],
      },
      new Date().toISOString(),
    );
    const bundle = healthyBundle();
    bundle.revenue = fail("revenue 503");
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    await getDashboard({});
    await saveSourceLastGood(
      "decisionSafety",
      {
        healthyScore: 40,
        healthyPosture: "balanced",
        guardrails: [{ id: "G1", reason: "held", capped_to: "balanced" }],
      },
      new Date().toISOString(),
    );
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    await getDashboard({});
    const saved = await loadSourceLastGood("decisionSafety");
    const guardrails = (saved?.data as { guardrails: Array<{ id: string }> }).guardrails;
    expect(guardrails.some((item) => item.id === "G1")).toBe(false);
  });

  it("a decision-memory store error marks storage degraded", async () => {
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    await getDashboard({});
    const originalSave = lastGood.saveSourceLastGood;
    vi.spyOn(lastGood, "saveSourceLastGood").mockImplementation(async (key, data, fetchedAt) => {
      if (key === "decisionSafety") throw new Error("decision memory write failed");
      return originalSave(key, data, fetchedAt);
    });
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const payload = (await getDashboard({ refresh: true })).payload;
    expect(payload.meta.last_good_store?.status).toBe("degraded");
  });
});
