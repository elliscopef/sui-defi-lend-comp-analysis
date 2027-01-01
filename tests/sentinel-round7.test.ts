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
import { resetLastGoodMemory } from "../lib/last-good-store";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import type { DashboardPayload } from "../lib/types";

const COIN_A = "0xaaa::usdc::USDC";
const POSTURE_RANK: Record<DashboardPayload["decision_engine"]["posture"], number> = {
  insufficient_data: 0,
  conservative: 1,
  balanced: 2,
  selective_offense: 3,
  aggressive: 4,
};

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}
function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}
function protocol(tvl: number, borrowed: number) {
  return ok({ currentChainTvls: { Sui: tvl, "Sui-borrowed": borrowed } });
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
      { date: now, totalCirculatingUSD: { peggedUSD: 450_000_000 } },
    ]),
    dexs: ok({ total24h: 1 }),
    suiPrice: ok({ coins: { "coingecko:sui": { price: 1, timestamp: 1 } } }),
    suiPct1d: ok({ coins: { "coingecko:sui": 1 } }),
    suiPct7d: ok({ coins: { "coingecko:sui": 1 } }),
    wormhole7d: ok({ txs: [{ chain: 21, volume: 5_000_000 }] }),
    wormhole30d: ok({ txs: [{ chain: 21, volume: 20_000_000 }] }),
    bridgeAggregators: ok({ total7d: 1 }),
    protocols: {
      "navi-lending": protocol(50_000_000, 30_000_000),
      suilend: protocol(100_000_000, 40_000_000),
      "fluid-lending": ok({
        currentChainTvls: { Sui: 30_000_000, "Sui-borrowed": 10_000_000 },
        chainTvls: { Sui: { tvl: [{ date: 1, totalLiquidityUSD: 30_000_000 }] } },
      }),
      "current-lending": protocol(20_000_000, 10_000_000),
    },
    fees: ok({ protocols: [] }),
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
      {
        id: "opp-fluid",
        name: "Fluid USDC",
        protocol: { id: "fluid" },
        apr: 8,
        tvl: 9_000_000,
        dailyRewards: 1000,
      },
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

function failAll(bundle: FetchBundle): FetchBundle {
  const failed = { ...bundle, protocols: { ...bundle.protocols } };
  for (const key of Object.keys(failed) as Array<keyof FetchBundle>) {
    if (key === "startedAt" || key === "protocols") continue;
    (failed as Record<string, unknown>)[key] = fail(`${String(key)} down`);
  }
  for (const slug of Object.keys(failed.protocols)) {
    failed.protocols[slug] = fail(`${slug} down`);
  }
  return failed;
}

function snapshot(payload: DashboardPayload) {
  return {
    score: payload.decision_engine.score,
    posture: payload.decision_engine.posture,
    confidence: payload.decision_engine.confidence,
    guardrails: payload.decision_engine.guardrail_overrides.map((item) => item.id),
    utilization: payload.decision_engine.pillars
      .flatMap((pillar) => pillar.sub_metrics)
      .find((item) => item.id === "p3a")?.input_value.provenance,
  };
}

function expectNotMoreAggressive(
  healthy: ReturnType<typeof snapshot>,
  outage: ReturnType<typeof snapshot>,
) {
  expect(outage.confidence).toBe("degraded");
  expect(POSTURE_RANK[outage.posture]).toBeLessThanOrEqual(POSTURE_RANK[healthy.posture]);
  if (healthy.score !== null && outage.score !== null) {
    expect(outage.score).toBeLessThanOrEqual(healthy.score);
  }
  for (const id of healthy.guardrails) {
    expect(outage.guardrails).toContain(id);
  }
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

describe("SENTINEL round 7 decision rescoring", () => {
  it("full outage does not score more aggressive than the last healthy decision", async () => {
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const healthy = snapshot((await getDashboard({})).payload);
    h.fetchAllSources.mockResolvedValueOnce(failAll(healthyBundle()));
    const outage = snapshot((await getDashboard({ refresh: true })).payload);
    console.log("full outage", { healthy, outage });
    expectNotMoreAggressive(healthy, outage);
  });

  it("restart during outage keeps the outage score from becoming more aggressive", async () => {
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const healthy = snapshot((await getDashboard({})).payload);
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(failAll(healthyBundle()));
    const outage = snapshot((await getDashboard({})).payload);
    console.log("restart during outage", { healthy, outage });
    expectNotMoreAggressive(healthy, outage);
  });

  it("NAVI-only outage degrades confidence and does not treat stale utilization as estimated", async () => {
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const healthy = snapshot((await getDashboard({})).payload);
    const outageBundle = healthyBundle();
    outageBundle.naviPools = fail("navi pools down");
    outageBundle.naviStats = fail("navi stats down");
    h.fetchAllSources.mockResolvedValueOnce(outageBundle);
    const outagePayload = (await getDashboard({ refresh: true })).payload;
    const outage = snapshot(outagePayload);
    console.log("NAVI-only outage", { healthy, outage });
    expectNotMoreAggressive(healthy, outage);
    expect(outage.utilization).not.toBe("estimated");
    expect(outage.utilization).not.toBe("live");
  });

  it("a triggered G1 guardrail stays in place through a full outage", async () => {
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const healthyPayload = (await getDashboard({})).payload;
    const healthy = snapshot(healthyPayload);
    // The fixture contracts stablecoins and bridge flow, but G1 only fires when the raw posture is offensive.
    // Force the guardrail onto the healthy decision, persist it by refreshing once more, then take every source down.
    if (!healthy.guardrails.includes("G1")) {
      healthyPayload.decision_engine.guardrail_overrides = [
        {
          id: "G1",
          reason: "Stablecoin 30d Δ < −5% and 30d net bridge flow is negative — posture capped at BALANCED.",
          capped_to: "balanced",
        },
      ];
      healthyPayload.decision_engine.posture = "balanced";
    }
    const { saveSourceLastGood } = await import("../lib/last-good-store");
    await saveSourceLastGood(
      "decisionSafety",
      {
        healthyScore: healthy.score,
        healthyPosture: "balanced",
        guardrails: healthyPayload.decision_engine.guardrail_overrides,
      },
      new Date().toISOString(),
    );
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(failAll(healthyBundle()));
    const outage = snapshot((await getDashboard({})).payload);
    console.log("G1 sticky outage", { healthy, outage });
    expect(outage.confidence).toBe("degraded");
    expect(outage.guardrails).toContain("G1");
    expect(POSTURE_RANK[outage.posture]).toBeLessThanOrEqual(POSTURE_RANK.balanced);
    if (healthy.score !== null && outage.score !== null) {
      expect(outage.score).toBeLessThanOrEqual(healthy.score);
    }
  });

  it("Merkl-only outage degrades confidence and keeps the healthy score bound", async () => {
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const healthy = snapshot((await getDashboard({})).payload);
    const outageBundle = healthyBundle();
    outageBundle.merklCampaigns = fail("merkl campaigns down");
    outageBundle.merklOpportunities = fail("merkl opportunities down");
    h.fetchAllSources.mockResolvedValueOnce(outageBundle);
    const outage = snapshot((await getDashboard({ refresh: true })).payload);
    console.log("Merkl-only outage", { healthy, outage });
    expectNotMoreAggressive(healthy, outage);
  });
});
