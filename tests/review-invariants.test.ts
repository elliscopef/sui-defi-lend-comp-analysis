import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  snapshot: null as unknown,
  fetchAllSources: vi.fn(),
}));

// The background on-chain scan is network-bound; tests drive the snapshot directly.
vi.mock("../lib/user-index/store", () => ({
  ensureUserIndexStarted: vi.fn(),
  getUserIndexSnapshot: () => h.snapshot,
}));

vi.mock("../lib/fetch-bundle", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/fetch-bundle")>()),
  fetchAllSources: h.fetchAllSources,
}));

import { GET as dashboardGet } from "../app/api/dashboard/route";
import {
  applyLastGood,
  applyUserIndex,
  buildDashboardPayload,
  computeNaviNativeDailyIncentive,
  markStale,
  refreshPoolDerivedMetrics,
} from "../lib/build-payload";
import {
  attachStoreHealth,
  getDashboard,
  resetDashboardMemory,
  usedStaleCoins,
} from "../lib/dashboard-store";
import { resetLocalDbForTests } from "../lib/db";
import { scoreP2a } from "../lib/decision-engine";
import { validateResult, type FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory, saveSourceLastGood } from "../lib/last-good-store";
import {
  bridgeAggregatorsSchema,
  coinPricesResponseSchema,
  dexsSchema,
  feesSchema,
  graphqlResponseSchema,
  revenueSchema,
  suiPctSchema,
  suiPriceSchema,
  validateOrFail,
  wormholeSchema,
} from "../lib/schema";
import {
  buildStrategyComparison,
  DEFAULT_STRATEGY_ASSUMPTIONS,
  sanitizeAssumptionNumber,
  shareChangePp,
} from "../lib/strategy";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import type { UserIndexSnapshot } from "../lib/user-index/types";
import type { DashboardPayload, PoolRow } from "../lib/types";
import { withRequiredCompetitorPools } from "./required-stubs";

const COIN_A = "0xaaa::usdc::USDC";
const COIN_B = "0xbbb::coin::COIN";
const POOL_A = "suilend-usdc-native";
const POOL_B = "suilend-usdc-bridged";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}
function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}
function protocol(tvl: number, borrowed: number) {
  return ok({ currentChainTvls: { Sui: tvl, "Sui-borrowed": borrowed } });
}
function revenue(rows: Record<string, number>) {
  return ok({ protocols: Object.entries(rows).map(([slug, total30d]) => ({ slug, total30d })) });
}

/** Healthy bundle with two Suilend pools that share the USDC symbol but are different pools and coins. */
function healthyBundle(): FetchBundle {
  return withRequiredCompetitorPools({
    startedAt: Date.now(),
    chains: ok([{ name: "Sui", tvl: 400_000_000 }]),
    historicalChainTvl: ok([
      { date: 1_700_000_000, tvl: 390_000_000 },
      { date: 1_700_600_000, tvl: 400_000_000 },
    ]),
    stablecoins: ok([{ date: 1_700_600_000, totalCirculatingUSD: { peggedUSD: 500_000_000 } }]),
    dexs: ok({ total24h: 1 }),
    suiPrice: ok({ coins: { "coingecko:sui": { price: 1, timestamp: 1 } } }),
    suiPct1d: ok({ coins: { "coingecko:sui": 1 } }),
    suiPct7d: ok({ coins: { "coingecko:sui": 1 } }),
    wormhole7d: ok({ txs: [] }),
    wormhole30d: ok({ txs: [] }),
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
    revenue: revenue({
      "navi-lending": 400_000,
      suilend: 300_000,
      "fluid-lending": 200_000,
      "current-lending": 100_000,
    }),
    yields: ok({
      data: [
        {
          pool: POOL_A,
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
        {
          pool: POOL_B,
          project: "suilend",
          symbol: "USDC",
          chain: "Sui",
          poolMeta: null,
          tvlUsd: 400,
          apyBase: 1,
          apyReward: 0,
          apy: 1,
          underlyingTokens: [COIN_B],
        },
        {
          pool: "fluid-usdc",
          project: "fluid-lending",
          symbol: "USDC",
          chain: "Sui",
          poolMeta: null,
          tvlUsd: 1_000_000,
          apyBase: 1,
          apyReward: 0,
          apy: 1,
          underlyingTokens: [COIN_A],
        },
        {
          pool: "current-usdc",
          project: "current",
          symbol: "USDC",
          chain: "Sui",
          poolMeta: "MainMarket",
          tvlUsd: 1_000_000,
          apyBase: 1,
          apyReward: 0,
          apy: 1,
          underlyingTokens: [COIN_A],
        },
      ],
    }),
    merklOpportunities: ok([]),
    merklCampaigns: ok([]),
    naviPools: ok({
      data: [
        {
          id: 10,
          totalSupplyAmount: "3650000000000000", // 3,650,000 tokens at 1e9 scaling
          borrowedAmount: "1000000000000000",
          token: { symbol: "USDC", decimals: 6 },
          oracle: { price: "1" },
          supplyIncentiveApyInfo: { vaultApr: "4", boostedApr: "2", apy: "6" },
        },
        {
          id: 11,
          totalSupplyAmount: "7300000000000000", // 7,300,000 tokens
          borrowedAmount: "1000000000000000",
          token: { symbol: "SUI", decimals: 9 },
          oracle: { price: "1" },
          supplyIncentiveApyInfo: { vaultApr: "3", boostedApr: "1", apy: "4" },
        },
        {
          id: 12,
          totalSupplyAmount: "1000000000000",
          borrowedAmount: "100000000000",
          token: { symbol: "USDSUI", decimals: 6 },
          oracle: { price: "1" },
          supplyIncentiveApyInfo: { vaultApr: "0", boostedApr: "0", apy: "0" },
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
        {
          protocol_id: "suilend",
          symbol: "wUSDC",
          coin_type: COIN_B,
          supplied_native: 500,
          borrowed_native: 100,
          available_native: 400,
          decimals: 6,
          method: "fixture B",
        },
        {
          protocol_id: "current",
          symbol: "USDC",
          coin_type: COIN_A,
          supplied_native: 8,
          borrowed_native: 2,
          available_native: 6,
          decimals: 6,
          method: "fixture current",
        },
        {
          protocol_id: "fluid",
          symbol: "USDC",
          coin_type: COIN_A,
          supplied_native: 8,
          borrowed_native: 2,
          available_native: 6,
          decimals: 6,
          method: "fixture fluid",
        },
      ],
      errors: [],
    }),
    coinPrices: ok({ [COIN_A]: 1, [COIN_B]: 1, "0x2::sui::SUI": 1, "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC": 1, "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI": 1 }),
    voloVaults: ok({ data: [{ totalStakedUsd: 3_700_000 }] }),
  });
}

function pool(payload: DashboardPayload, id: string): PoolRow {
  const row = payload.sections.pools.data?.find((p) => p.pool_id === id);
  if (!row) throw new Error(`pool ${id} missing`);
  return row;
}

function protocolRow(payload: DashboardPayload, id: string) {
  const row = payload.sections.protocols.data?.find((p) => p.id === id);
  if (!row) throw new Error(`protocol ${id} missing`);
  return row;
}

function readySnapshot(): UserIndexSnapshot {
  const fetchedAt = new Date().toISOString();
  const base = emptyUserIndexSnapshot();
  const agg = (id: "suilend" | "fluid" | "current", users: number) => ({
    ...base.protocols[id],
    unique_users: users,
    unique_suppliers: users,
    unique_borrowers: 1,
    coverage: "complete" as const,
    reason: null,
    method: "fixture scan",
    fetched_at: fetchedAt,
  });
  return {
    ...base,
    status: "ready",
    fetched_at: fetchedAt,
    scan_ms: 5,
    error: null,
    protocols: { suilend: agg("suilend", 120), fluid: agg("fluid", 40), current: agg("current", 30) },
    pools: {
      suilend: {
        USDC: {
          pool_key: "USDC",
          symbol: "USDC",
          suppliers: 77,
          borrowers: 12,
          supplier_coverage: "complete",
          borrower_coverage: "complete",
          supplier_reason: null,
          borrower_reason: null,
        },
      },
      fluid: {},
      current: {},
    },
  };
}

beforeEach(() => {
  h.snapshot = emptyUserIndexSnapshot();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("R1/R2 price persistence and per-coin stale marking", () => {
  beforeEach(async () => {
    resetLastGoodMemory();
    await resetLocalDbForTests();
    resetDashboardMemory();
    h.fetchAllSources.mockReset();
  });

  it("usedStaleCoins keeps only retained coins that price a displayed pool row", () => {
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    const rows = payload.sections.pools.data;
    expect(pool(payload, POOL_A).coin_type).toBe(COIN_A);
    expect(pool(payload, POOL_B).coin_type).toBe(COIN_B);
    expect(usedStaleCoins(rows, [COIN_B, "0xdead::old::OLD"])).toEqual([COIN_B]);
    expect(usedStaleCoins(rows, ["0xdead::old::OLD"])).toEqual([]);
    expect(usedStaleCoins(rows, [])).toEqual([]);
    expect(usedStaleCoins(null, [COIN_A])).toEqual([]);
  });

  it("end to end: fresh coin stays live and is saved, fallen-back coin is stale, then all stale", async () => {
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const first = (await getDashboard({})).payload;
    expect(pool(first, POOL_A).supplied_usd).toMatchObject({ value: 10, provenance: "live" });
    expect(pool(first, POOL_B).supplied_usd).toMatchObject({ value: 500, provenance: "live" });
    expect((await loadSourceLastGood("coinPrices"))?.data).toEqual({
      "0x0000000000000000000000000000000000000000000000000000000000000aaa::usdc::USDC": 1,
      "0x0000000000000000000000000000000000000000000000000000000000000bbb::coin::COIN": 1,
      "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI": 1,
      "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC": 1,
      "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI": 1,
    });

    // Refresh 2: the price API only returns coin A, at a new price.
    resetDashboardMemory();
    const partial = healthyBundle();
    partial.coinPrices = ok({ [COIN_A]: 1.1, "0x2::sui::SUI": 1, "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC": 1, "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI": 1 });
    h.fetchAllSources.mockResolvedValueOnce(partial);
    const second = (await getDashboard({})).payload;
    expect(pool(second, POOL_A).supplied_usd.provenance).toBe("live");
    expect(pool(second, POOL_A).supplied_usd.value).toBeCloseTo(11);
    expect(pool(second, POOL_B).supplied_usd).toMatchObject({ value: 500, provenance: "stale" });
    expect(second.sections.pools.data).toHaveLength(first.sections.pools.data?.length ?? -1);
    expect(second.meta.served_from_last_good).toBe(true);
    // Fresh coin A was saved even though the response was partial.
    resetLastGoodMemory();
    expect((await loadSourceLastGood("coinPrices"))?.data).toEqual({ "0x0000000000000000000000000000000000000000000000000000000000000aaa::usdc::USDC": 1.1, "0x0000000000000000000000000000000000000000000000000000000000000bbb::coin::COIN": 1, "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI": 1, "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC": 1, "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI": 1 });

    // Refresh 3: the price API fails outright. Both rows keep their last-good USD, marked stale.
    resetDashboardMemory();
    const down = healthyBundle();
    down.coinPrices = fail("prices 503");
    h.fetchAllSources.mockResolvedValueOnce(down);
    const third = (await getDashboard({})).payload;
    expect(pool(third, POOL_A).supplied_usd.provenance).toBe("stale");
    expect(pool(third, POOL_A).supplied_usd.value).toBeCloseTo(11);
    expect(pool(third, POOL_B).supplied_usd).toMatchObject({ value: 500, provenance: "stale" });
    expect(pool(third, "navi-10").supplied_usd.provenance).toBe("live");
    expect((await loadSourceLastGood("coinPrices"))?.data).toEqual({ "0x0000000000000000000000000000000000000000000000000000000000000aaa::usdc::USDC": 1.1, "0x0000000000000000000000000000000000000000000000000000000000000bbb::coin::COIN": 1, "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI": 1, "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC": 1, "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI": 1 });
  }, 20000);

  it("a retained price for a coin no pool uses does not mark the dashboard stale", async () => {
    await saveSourceLastGood(
      "coinPrices",
      { [COIN_A]: 1, [COIN_B]: 1, "0x2::sui::SUI": 1, "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC": 1, "0xdead::old::OLD": 9 },
      "2026-12-31T00:00:00.000Z",
    );
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const payload = (await getDashboard({})).payload;
    expect(pool(payload, POOL_A).supplied_usd.provenance).toBe("live");
    expect(pool(payload, POOL_B).supplied_usd.provenance).toBe("live");
    expect(payload.meta.sources.find((s) => s.key === "sui_reserves")?.status).toBe("live");
    expect(payload.sections.pools.status).toBe("ok");
    expect((payload.sections.pools.warnings ?? []).some((w) => w.includes("last-good prices"))).toBe(false);
    // The delisted coin is retained, and the fresh coins are still written.
    expect((await loadSourceLastGood("coinPrices"))?.data).toMatchObject({
      [COIN_A]: 1,
      [COIN_B]: 1,
      "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI": 1,
      "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC": 1,
      "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI": 1,
      "0xdead::old::OLD": 9,
    });
  });
});

describe("R3 pool USD fallback matches by pool_id only", () => {
  it("never hands a pool the balances of a different pool that shares its protocol and symbol", () => {
    const previous = buildDashboardPayload(healthyBundle(), "initial");
    const renamed = healthyBundle();
    renamed.coinPrices = fail("prices 503");
    if (!renamed.yields.ok) throw new Error("fixture");
    renamed.yields.data.data = [{ ...renamed.yields.data.data[0], pool: "suilend-usdc-renamed" }];
    const fresh = buildDashboardPayload(renamed, "manual");
    // Keep the pool count equal so the row-level merge (not the whole-section fallback) is exercised.
    previous.sections.pools.data = (previous.sections.pools.data ?? []).filter((p) => p.pool_id !== POOL_B);
    const merged = applyLastGood(fresh, previous);
    expect(pool(merged, "suilend-usdc-renamed").supplied_usd.value).toBeNull();
    expect(pool(merged, "suilend-usdc-renamed").supplied_usd.provenance).not.toBe("live");
  });
});

describe("R4 honest last-good store timestamp", () => {
  const savedAt = "2026-12-31T12:00:00.000Z";

  it("reports the save time when the store is live and durable", () => {
    vi.stubEnv("DATABASE_URL", "postgres://fixture");
    const payload = attachStoreHealth(buildDashboardPayload(healthyBundle(), "manual"), "live", savedAt);
    expect(payload.meta.last_good_store).toMatchObject({ durable: true, status: "live", saved_at_utc: savedAt });
    expect(payload.meta.sources.find((s) => s.key === "last_good_store")?.last_success_utc).toBe(savedAt);
  });

  it("reports no save time when the store is degraded", () => {
    vi.stubEnv("DATABASE_URL", "postgres://fixture");
    const payload = attachStoreHealth(buildDashboardPayload(healthyBundle(), "manual"), "degraded", savedAt);
    expect(payload.meta.last_good_store?.saved_at_utc).toBeNull();
    expect(payload.meta.last_good_store?.durable).toBe(false);
    expect(payload.meta.sources.find((s) => s.key === "last_good_store")?.last_success_utc).toBeNull();
    expect(payload.overallStatus).not.toBe("ok");
  });

  it("reports no save time when the store is live but not durable", () => {
    const memory = attachStoreHealth(buildDashboardPayload(healthyBundle(), "manual"), "live", savedAt);
    expect(memory.meta.last_good_store).toMatchObject({ durable: false, kind: "pglite-memory", saved_at_utc: null });
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VITEST", "false");
    const payload = attachStoreHealth(buildDashboardPayload(healthyBundle(), "manual"), "live", savedAt);
    expect(payload.meta.last_good_store).toMatchObject({ durable: false, kind: "unavailable", saved_at_utc: null });
    expect(payload.meta.sources.find((s) => s.key === "last_good_store")?.last_success_utc).toBeNull();
  });
});

describe("R5 user index does not overwrite outage staleness", () => {
  beforeEach(async () => {
    resetLastGoodMemory();
    await resetLocalDbForTests();
    resetDashboardMemory();
    h.fetchAllSources.mockReset();
    h.snapshot = readySnapshot();
  });

  it("is live with an On-chain badge when the users section and the scan are healthy", () => {
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    expect(payload.sections.users.status).toBe("ok");
    expect(protocolRow(payload, "suilend").users).toMatchObject({ value: 120, provenance: "live", badge: "On-chain" });
    expect(payload.sections.users.data?.fluid_users).toMatchObject({ value: 40, provenance: "live" });
    expect(pool(payload, POOL_A).users).toMatchObject({ value: 77, provenance: "live", badge: "On-chain" });
  });

  it("keeps stale provenance and badges when the users section is degraded", () => {
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    payload.sections.users.data = markStale(payload.sections.users.data);
    payload.sections.users.status = "degraded";
    const applied = applyUserIndex(payload);
    expect(protocolRow(applied, "suilend").users).toMatchObject({ value: 120, provenance: "stale", badge: "Stale" });
    expect(protocolRow(applied, "current").users.provenance).toBe("stale");
    expect(applied.sections.users.data?.fluid_users).toMatchObject({ value: 40, provenance: "stale" });
    expect(applied.sections.users.data?.current_users.provenance).toBe("stale");
    expect(applied.sections.users.data?.navi_active_users.provenance).toBe("stale");
    expect(pool(applied, POOL_A).users).toMatchObject({ value: 77, provenance: "stale", badge: "Stale" });
  });

  it("keeps stale provenance when the last scan errored and an older snapshot is retained", () => {
    h.snapshot = { ...readySnapshot(), error: "GraphQL 503 during rescan" };
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    expect(payload.sections.users.status).toBe("ok");
    expect(protocolRow(payload, "suilend").users).toMatchObject({ value: 120, provenance: "stale", badge: "Stale" });
    expect(payload.sections.users.data?.fluid_users.provenance).toBe("stale");
    expect(pool(payload, POOL_A).users.provenance).toBe("stale");
  });

  it("never upgrades an unavailable count to stale or live", () => {
    h.snapshot = emptyUserIndexSnapshot();
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    payload.sections.users.status = "degraded";
    const applied = applyUserIndex(payload);
    expect(protocolRow(applied, "suilend").users).toMatchObject({ value: null, provenance: "unavailable" });
    expect(applied.sections.users.data?.fluid_users).toMatchObject({ value: null, provenance: "unavailable" });
  });

  it("end to end: a user-source outage leaves index-derived counts stale in the served payload", async () => {
    const outage = healthyBundle();
    outage.graphqlUsers = fail("graphql 503");
    h.fetchAllSources.mockResolvedValueOnce(outage);
    const { payload } = await getDashboard({});
    expect(payload.sections.users.status).toBe("degraded");
    expect(protocolRow(payload, "suilend").users).toMatchObject({ value: 120, provenance: "stale", badge: "Stale" });
    expect(payload.sections.users.data?.fluid_users.provenance).toBe("stale");
    expect(pool(payload, POOL_A).users.provenance).toBe("stale");
  });
});

describe("zod validation of the remaining upstream sources", () => {
  const cases: Array<[string, Parameters<typeof validateOrFail>[0], unknown, unknown[]]> = [
    ["dexs", dexsSchema, { total24h: 1, total7d: null, change_7d: -2, chain: "Sui" }, [[], "x", null, { total24h: "1" }]],
    [
      "suiPrice",
      suiPriceSchema,
      { coins: { "coingecko:sui": { price: 0.56, timestamp: 1, symbol: "SUI" } } },
      [{}, { coins: [] }, { coins: { "coingecko:sui": { price: "0.56" } } }, { coins: { "coingecko:sui": null } }],
    ],
    ["suiPct", suiPctSchema, { coins: { "coingecko:sui": 3.8 } }, [{}, { coins: { "coingecko:sui": "3.8" } }, []]],
    [
      "wormhole",
      wormholeSchema,
      { txs: [{ chain: 1, volume: "10.5", destinations: [{ chain: 21, volume: 3 }] }] },
      [{ txs: {} }, { txs: [null] }, { txs: [{ destinations: "x" }] }, [], null],
    ],
    ["bridgeAggregators", bridgeAggregatorsSchema, { total7d: 1, total30d: 2 }, [[], { total7d: "1" }, 5]],
    [
      "fees",
      feesSchema,
      { protocols: [{ slug: "suilend", total30d: 10, total7d: null }] },
      [{ protocols: {} }, { protocols: [null] }, { protocols: [{ slug: "x", total30d: "10" }] }, []],
    ],
    ["revenue", revenueSchema, { protocols: [] }, [{ protocols: "none" }, "x"]],
    [
      "graphqlResponse",
      graphqlResponseSchema,
      { data: { address: { dynamicFields: { nodes: [{ value: { json: { id: 1 } } }] } }, naviStorage: null } },
      [{}, { data: null }, { data: [] }, { data: { address: { dynamicFields: { nodes: {} } } } }, { data: { address: { dynamicFields: { nodes: [null] } } } }],
    ],
    [
      "coinPrices",
      coinPricesResponseSchema,
      { coins: { "sui:0x2::sui::SUI": { price: 0.56, decimals: 9 } } },
      [[], { coins: [] }, { coins: { a: { price: "1" } } }],
    ],
  ];

  it.each(cases)("%s accepts the real shape and rejects malformed shapes", (label, schema, good, bad) => {
    expect(validateOrFail(schema, good, label)).toMatchObject({ ok: true });
    for (const value of bad) {
      const result = validateOrFail(schema, value, label);
      expect(result.ok, `${label} should reject ${JSON.stringify(value)}`).toBe(false);
      if (!result.ok) expect(result.error).toContain(`${label} malformed`);
    }
  });

  it("validateResult turns a malformed 200 response into a clean failure", () => {
    const result = validateResult(ok({ protocols: { suilend: 1 } } as never), revenueSchema, "revenue");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("revenue malformed");
      expect(result.status).toBe(200);
    }
    expect(validateResult(fail("HTTP 503"), revenueSchema, "revenue")).toMatchObject({ ok: false, error: "HTTP 503" });
  });

  it("validated failures leave the metrics Unavailable instead of throwing in build-payload", () => {
    const bundle = healthyBundle();
    bundle.dexs = validateResult(ok([] as never), dexsSchema, "dexs");
    bundle.suiPrice = validateResult(ok({ coins: [] } as never), suiPriceSchema, "sui price");
    bundle.wormhole7d = validateResult(ok({ txs: {} } as never), wormholeSchema, "wormhole 7d");
    bundle.fees = validateResult(ok({ protocols: {} } as never), feesSchema, "fees");
    bundle.revenue = validateResult(ok({ protocols: {} } as never), revenueSchema, "revenue");
    bundle.graphqlPools = validateResult(ok({ data: null } as never), graphqlResponseSchema, "graphql pools");
    const payload = buildDashboardPayload(bundle, "manual");
    const macro = payload.sections.macro.data;
    expect(macro?.dex_volume_24h_usd).toMatchObject({ value: null, provenance: "unavailable" });
    expect(macro?.sui_price_usd.value).toBeNull();
    expect(macro?.net_bridge_flow_7d_usd.value).toBeNull();
    expect(payload.sections.protocols.data).toHaveLength(4);
    expect(payload.sections.protocols.data?.every((p) => p.revenue_30d_usd.value === null)).toBe(true);
  });
});

describe("malformed Merkl timestamps never throw", () => {
  const nowSec = Math.floor(Date.now() / 1000);
  function campaign(overrides: Record<string, unknown>) {
    return {
      campaignId: "0xcampaign-good",
      opportunityId: "opp-1",
      type: "FLUID_SUI_LENDING",
      startTimestamp: nowSec - 86400,
      endTimestamp: nowSec + 10 * 86400 + 3600,
      amount: "1800000000000000",
      dailyRewards: 1000,
      params: { symbolUnderlyingToken: "USDC" },
      ...overrides,
    };
  }

  it.each([
    ["string", "not-a-timestamp"],
    ["NaN", Number.NaN],
    ["out of Date range", 1e20],
    ["null", null],
    ["negative", -5],
    ["zero", 0],
    ["missing", undefined],
  ])("end timestamp %s keeps the row, unavailable, and out of the active set", (_label, endTimestamp) => {
    const bundle = healthyBundle();
    bundle.merklCampaigns = ok([
      campaign({}),
      campaign({ campaignId: "0xcampaign-bad", endTimestamp, startTimestamp: "bad" }),
    ] as never);
    let payload: DashboardPayload | null = null;
    expect(() => {
      payload = buildDashboardPayload(bundle, "manual");
    }).not.toThrow();
    const campaigns = payload!.sections.subsidies.data ?? [];
    expect(campaigns).toHaveLength(2);
    const bad = campaigns.find((c) => c.campaign_id === "0xcampaign-bad");
    expect(bad).toMatchObject({ status: "unknown", end_utc: null, start_utc: null });
    expect(bad?.days_remaining).toMatchObject({ value: null, provenance: "unavailable" });
    expect(bad?.remaining_budget_sui.value).toBeNull();
    const good = campaigns.find((c) => c.campaign_id === "0xcampaign-good");
    expect(good?.status).toBe("active");
    expect(good?.days_remaining.value).toBe(10);
    // The malformed campaign is disclosed, and only the valid one reaches the cliff timeline and totals.
    expect(payload!.sections.subsidies.status).toBe("degraded");
    expect(payload!.war_room?.cliffs.map((c) => c.campaign_id)).toEqual(["0xcampaign-good"]);
    expect(protocolRow(payload!, "fluid").subsidy_usd_per_day.value).toBe(1000);
    expect(() => JSON.stringify(payload)).not.toThrow();
  });

  it("non-string Merkl ids, names and targets do not throw", () => {
    const bundle = healthyBundle();
    bundle.merklOpportunities = ok([{ id: "opp-1", name: 42, protocol: { id: 7 }, apr: "x" }] as never);
    bundle.merklCampaigns = ok([
      campaign({ campaignId: 99, type: 5, params: { symbolUnderlyingToken: { nested: true } }, amount: {} }),
    ] as never);
    const payload = buildDashboardPayload(bundle, "manual");
    const [row] = payload.sections.subsidies.data ?? [];
    expect(typeof row.campaign_id).toBe("string");
    expect(typeof row.name).toBe("string");
    expect(row.target_pool).toBe("—");
    expect(row.protocol_id).toBe("unknown");
    expect(row.total_budget_sui.value).toBeNull();
  });

  it("the dashboard route answers 200 for a bundle of malformed-but-200 upstream data", async () => {
    resetLastGoodMemory();
    await resetLocalDbForTests();
    resetDashboardMemory();
    h.fetchAllSources.mockReset();
    const bundle = healthyBundle();
    bundle.merklCampaigns = ok([campaign({ endTimestamp: 1e20, startTimestamp: Number.NaN })] as never);
    bundle.voloVaults = ok({ data: [] });
    bundle.revenue = validateResult(ok({ protocols: {} } as never), revenueSchema, "revenue");
    bundle.dexs = validateResult(ok("<html>" as never), dexsSchema, "dexs");
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const response = await dashboardGet(new Request("http://localhost/api/dashboard"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as DashboardPayload;
    expect(body.overallStatus).toBe("partial");
    expect(body.sections.subsidies.status).not.toBe("ok");
    expect(body.sections.protocols.data).toHaveLength(4);
  });
});

describe("math and invariant fixes", () => {
  it("computes revenue share on the 4-protocol denominator when every revenue is present", () => {
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    expect(protocolRow(payload, "navi").revenue_share_pct.value).toBeCloseTo(40);
    expect(protocolRow(payload, "suilend").revenue_share_pct.value).toBeCloseTo(30);
    expect(protocolRow(payload, "current").revenue_share_pct.value).toBeCloseTo(10);
  });

  it("does not renormalize revenue share when one protocol's revenue is missing", () => {
    const bundle = healthyBundle();
    bundle.revenue = revenue({ "navi-lending": 400_000, suilend: 300_000, "fluid-lending": 200_000 });
    const payload = buildDashboardPayload(bundle, "manual");
    for (const row of payload.sections.protocols.data ?? []) {
      expect(row.revenue_share_pct.value).toBeNull();
      expect(row.revenue_share_pct.provenance).toBe("unavailable");
    }
    // The revenues that did load are still shown; only the share is withheld.
    expect(protocolRow(payload, "navi").revenue_30d_usd.value).toBe(400_000);
    expect(protocolRow(payload, "current").revenue_30d_usd.value).toBeNull();
    expect(payload.sections.protocols.data).toHaveLength(4);
    expect(payload.sections.protocols.warnings?.some((w) => /revenue shares are unavailable/.test(w))).toBe(true);
    // TVL and borrow shares are unaffected by a revenue gap.
    expect(protocolRow(payload, "navi").tvl_share_pct.value).toBeCloseTo(25);
    expect(protocolRow(payload, "navi").borrow_share_pct.value).not.toBeNull();
  });

  it("keeps TVL, borrow and revenue shares all unavailable when a protocol is down", () => {
    const bundle = healthyBundle();
    bundle.protocols.suilend = fail("suilend 503");
    const payload = buildDashboardPayload(bundle, "manual");
    const navi = protocolRow(payload, "navi");
    expect(navi.tvl_share_pct.value).toBeNull();
    expect(navi.borrow_share_pct.value).toBeNull();
    // Revenue comes from a different source and is complete here, so its share is still valid.
    expect(navi.revenue_share_pct.value).toBeCloseTo(40);
  });

  function competitorRatio(payload: DashboardPayload) {
    const sub = payload.decision_engine.pillars
      .flatMap((p) => p.sub_metrics)
      .find((s) => s.input_value.method?.startsWith("Max competitor subsidy") || s.input_value.reason?.startsWith("No competitor has a finite positive"));
    if (!sub) throw new Error("competitor subsidy-to-revenue sub-metric missing");
    return sub;
  }

  it("competitor subsidy-to-revenue max stays unavailable instead of defaulting to 0", () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const bundle = healthyBundle();
    // A confirmed Fluid campaign, but Fluid revenue is missing: no competitor has a usable ratio.
    bundle.revenue = revenue({ "navi-lending": 400_000, suilend: 300_000, "current-lending": 100_000 });
    bundle.merklCampaigns = ok([
      {
        campaignId: "0xfluid",
        opportunityId: "none",
        type: "FLUID_SUI_LENDING",
        startTimestamp: nowSec - 86400,
        endTimestamp: nowSec + 20 * 86400,
        amount: "1000000000",
        dailyRewards: 5000,
        params: { symbolUnderlyingToken: "USDC" },
      },
    ] as never);
    const payload = buildDashboardPayload(bundle, "manual");
    expect(protocolRow(payload, "fluid").subsidy_usd_per_day.value).toBe(5000);
    expect(protocolRow(payload, "fluid").subsidy_to_revenue_ratio.value).toBeNull();
    const sub = competitorRatio(payload);
    expect(sub.input_value.value).toBeNull();
    expect(sub.input_value.provenance).toBe("unavailable");
    expect(sub.available).toBe(false);
    expect(sub.points).toBeNull();
  });

  it("competitor subsidy-to-revenue max is the real ratio when one exists", () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const bundle = healthyBundle();
    bundle.merklCampaigns = ok([
      {
        campaignId: "0xfluid",
        opportunityId: "none",
        type: "FLUID_SUI_LENDING",
        startTimestamp: nowSec - 86400,
        endTimestamp: nowSec + 20 * 86400,
        amount: "1000000000",
        dailyRewards: 20_000,
        params: { symbolUnderlyingToken: "USDC" },
      },
    ] as never);
    const payload = buildDashboardPayload(bundle, "manual");
    // 20,000 $/day ÷ (200,000 ÷ 30) = 3.0
    expect(competitorRatio(payload).input_value.value).toBeCloseTo(3);
  });

  it("scoreP2a scores 0 for a cliff more than 3 days in the past", () => {
    expect(scoreP2a(-3.01, false)).toEqual({ points: 0, available: true, max: 12 });
    expect(scoreP2a(-30, false)).toEqual({ points: 0, available: true, max: 12 });
    expect(scoreP2a(-400, true)).toEqual({ points: 0, available: true, max: 12 });
    // The grace window and the forward bands are unchanged.
    expect(scoreP2a(-3, false).points).toBe(12);
    expect(scoreP2a(-0.5, false).points).toBe(12);
    expect(scoreP2a(0, false).points).toBe(12);
    expect(scoreP2a(7, false).points).toBe(12);
    expect(scoreP2a(14, false).points).toBe(10);
    expect(scoreP2a(21, false).points).toBe(8);
    expect(scoreP2a(35, false).points).toBe(4);
    expect(scoreP2a(36, false).points).toBe(1);
    expect(scoreP2a(null, true).points).toBe(2);
    expect(scoreP2a(null, false).available).toBe(false);
  });

  it("Volo Vault TVL is unavailable, not a live $0, when vaults are empty or carry no totals", () => {
    for (const data of [[], [{ totalStakedUsd: null }, {}], [{ totalStakedUsd: Number.NaN }]]) {
      const bundle = healthyBundle();
      bundle.voloVaults = ok({ data });
      const vault = protocolRow(buildDashboardPayload(bundle, "manual"), "navi").sub_products?.find(
        (s) => s.id === "volo_vault",
      );
      expect(vault?.tvl_usd).toMatchObject({ value: null, provenance: "unavailable" });
      expect(vault?.source_crosscheck.native_tvl_usd.value).toBeNull();
    }
  });

  it("Volo Vault keeps a reported total, including a genuine 0", () => {
    const bundle = healthyBundle();
    bundle.voloVaults = ok({ data: [{ totalStakedUsd: 1_000 }, { totalStakedUsd: null }, { totalStakedUsd: 500 }] });
    const vault = (p: DashboardPayload) => protocolRow(p, "navi").sub_products?.find((s) => s.id === "volo_vault");
    expect(vault(buildDashboardPayload(bundle, "manual"))?.tvl_usd).toMatchObject({ value: 1_500, provenance: "live" });
    bundle.voloVaults = ok({ data: [{ totalStakedUsd: 0 }] });
    expect(vault(buildDashboardPayload(bundle, "manual"))?.tvl_usd).toMatchObject({ value: 0, provenance: "live" });
  });

  it("Volo and Curator never enter the lending-only head-to-head TVL", () => {
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    expect(protocolRow(payload, "navi").tvl_usd.value).toBe(50_000_000);
    const shares = (payload.sections.protocols.data ?? []).map((p) => p.tvl_share_pct.value ?? 0);
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(100);
  });

  it("preserves a numeric 0 vaultApr and leaves a missing one unavailable", () => {
    const bundle = healthyBundle();
    if (!bundle.naviPools.ok) throw new Error("fixture");
    bundle.naviPools.data.data = [
      {
        id: 20,
        totalSupplyAmount: "1000000000",
        borrowedAmount: "0",
        token: { symbol: "ZERO" },
        oracle: { price: "1" },
        supplyIncentiveApyInfo: { vaultApr: 0, boostedApr: 0, apy: 0 },
        borrowIncentiveApyInfo: { vaultApr: 0 },
      },
      {
        id: 21,
        totalSupplyAmount: "1000000000",
        borrowedAmount: "0",
        token: { symbol: "NONE" },
        oracle: { price: "1" },
        supplyIncentiveApyInfo: {},
      },
    ] as never;
    const payload = buildDashboardPayload(bundle, "manual");
    const zero = pool(payload, "navi-20");
    expect(zero.base_supply_apy_pct).toMatchObject({ value: 0, provenance: "live" });
    expect(zero.total_supply_apy_pct.value).toBe(0);
    expect(zero.incentive_supply_apy_pct.value).toBe(0);
    expect(zero.base_borrow_apy_pct).toMatchObject({ value: 0, provenance: "live" });
    const none = pool(payload, "navi-21");
    expect(none.base_supply_apy_pct.value).toBeNull();
    expect(none.total_supply_apy_pct.value).toBeNull();
    expect(none.incentive_supply_apy_pct.value).toBeNull();
    expect(none.base_borrow_apy_pct.value).toBeNull();
    // A borrow incentive that was never reported is unavailable, not a live 0.
    expect(none.incentive_borrow_apy_pct).toMatchObject({ value: null, provenance: "unavailable" });
  });

  it("pool liquidity stays gross supplied with borrowed and net shown separately", () => {
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    for (const row of payload.sections.pools.data ?? []) expect(row.liquidity_basis).toBe("gross_supplied");
    const b = pool(payload, POOL_B);
    expect([b.supplied_usd.value, b.borrows_usd.value, b.net_available_usd.value]).toEqual([500, 100, 400]);
    const navi = pool(payload, "navi-10");
    expect([navi.supplied_usd.value, navi.borrows_usd.value, navi.net_available_usd.value]).toEqual([
      3_650_000, 1_000_000, 2_650_000,
    ]);
  });
});

describe("strategy share-change math", () => {
  it("accounts for the market growing with NAVI", () => {
    // 25% share growing 20%: 0.25·1.2 ÷ (1 + 0.25·0.2) = 0.285714 → +3.5714 pp (naive math says +5 pp).
    expect(shareChangePp(25, 20)).toBeCloseTo(3.5714, 4);
    expect(shareChangePp(25, -20)).toBeCloseTo(-3.9474, 4);
    expect(shareChangePp(25, 0)).toBe(0);
    expect(shareChangePp(100, 50)).toBeCloseTo(0);
    expect(shareChangePp(0, 50)).toBe(0);
    expect(shareChangePp(40, -100)).toBeCloseTo(-40);
    expect(shareChangePp(40, -250)).toBeCloseTo(-40);
  });

  it("is unavailable when share or TVL change is unavailable", () => {
    expect(shareChangePp(null, 10)).toBeNull();
    expect(shareChangePp(25, null)).toBeNull();
    expect(shareChangePp(Number.NaN, 10)).toBeNull();
  });

  it("the new share never exceeds 100% however large the growth", () => {
    for (const growth of [10, 100, 1_000, 1_000_000]) {
      const delta = shareChangePp(60, growth);
      expect(delta).not.toBeNull();
      expect(60 + (delta as number)).toBeLessThanOrEqual(100);
    }
  });

  it("buildStrategyComparison uses the denominator-aware delta", () => {
    const live = {
      navi_tvl_usd: 100_000_000,
      navi_tvl_share_pct: 25,
      navi_incentive_apy_pct: 2,
      competitor_incentive_share_pct: null,
      nearest_cliff_days: null,
      navi_core_utilization_pct: null,
    };
    const assumptions = {
      ...DEFAULT_STRATEGY_ASSUMPTIONS,
      aggressive_target_incentive_apy_pct: 12,
      tvl_elasticity_pct_per_incentive_pp: 2,
    };
    const { aggressive, conservative } = buildStrategyComparison(live, assumptions);
    expect(aggressive.expected_tvl_change_pct).toBe(20);
    expect(aggressive.expected_tvl_usd).toBeCloseTo(120_000_000);
    expect(aggressive.expected_share_change_pp).toBeCloseTo(3.5714, 4);
    expect(aggressive.expected_share_change_pp).not.toBeCloseTo(5);
    // Conservative target 3% vs current 2% → +1 pp × 2 = +2% TVL.
    expect(conservative.expected_share_change_pp).toBeCloseTo(shareChangePp(25, 2) as number);
    const missing = buildStrategyComparison({ ...live, navi_tvl_share_pct: null }, assumptions);
    expect(missing.aggressive.expected_share_change_pp).toBeNull();
    expect(missing.aggressive.expected_tvl_usd).toBeCloseTo(120_000_000);
  });

  it("sanitizes strategy inputs to finite non-negative numbers", () => {
    expect(sanitizeAssumptionNumber("25000")).toBe(25000);
    expect(sanitizeAssumptionNumber("1.5")).toBe(1.5);
    expect(sanitizeAssumptionNumber("-10")).toBe(0);
    expect(sanitizeAssumptionNumber(-0.01)).toBe(0);
    expect(sanitizeAssumptionNumber("")).toBe(0);
    expect(sanitizeAssumptionNumber("abc")).toBe(0);
    expect(sanitizeAssumptionNumber(Number.NaN)).toBe(0);
    expect(sanitizeAssumptionNumber(Number.POSITIVE_INFINITY)).toBe(0);
    expect(sanitizeAssumptionNumber(undefined)).toBe(0);
  });
});

describe("NAVI native daily incentive spend", () => {
  it("sums supplied USD × incentive APY ÷ 100 ÷ 365 across NAVI pools only", () => {
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    const metric = payload.war_room?.navi_native_daily_incentive_usd;
    // 3,650,000 × 2% ÷ 365 = 200; 7,300,000 × 1% ÷ 365 = 200. Competitor pools are excluded.
    expect(metric?.value).toBeCloseTo(400);
    expect(metric).toMatchObject({ unit: "usd", provenance: "estimated", source: "derived" });
    expect(metric?.method).toContain("÷ 365");
  });

  it("skips pools missing either input and counts a confirmed 0% incentive as 0 spend", () => {
    const bundle = healthyBundle();
    if (!bundle.naviPools.ok) throw new Error("fixture");
    const [usdc, sui] = bundle.naviPools.data.data;
    bundle.naviPools.data.data = [
      usdc,
      { ...sui, supplyIncentiveApyInfo: { vaultApr: "3", apy: "3" } }, // incentive APY not reported
      { ...usdc, id: 12, token: { symbol: "ZERO" }, supplyIncentiveApyInfo: { vaultApr: "3", boostedApr: "0", apy: "3" } },
      { ...usdc, id: 13, token: { symbol: "NOPRICE" }, oracle: {} }, // supplied USD unavailable
    ];
    const payload = buildDashboardPayload(bundle, "manual");
    expect(pool(payload, "navi-11").incentive_supply_apy_pct.value).toBeNull();
    expect(pool(payload, "navi-13").supplied_usd.value).toBeNull();
    expect(payload.war_room?.navi_native_daily_incentive_usd?.value).toBeCloseTo(200);
  });

  it("is unavailable when no NAVI pool has both inputs", () => {
    const down = healthyBundle();
    down.naviPools = fail("navi pools 503");
    const payload = buildDashboardPayload(down, "manual");
    expect(payload.war_room?.navi_native_daily_incentive_usd).toMatchObject({ value: null, provenance: "unavailable" });

    expect(computeNaviNativeDailyIncentive(null, null)).toMatchObject({ value: null, provenance: "unavailable" });
    expect(computeNaviNativeDailyIncentive([], null).value).toBeNull();
    const competitorsOnly = (buildDashboardPayload(healthyBundle(), "manual").sections.pools.data ?? []).filter(
      (p) => p.protocol_id !== "navi",
    );
    expect(computeNaviNativeDailyIncentive(competitorsOnly, null).value).toBeNull();
  });

  it("is stale when any contributing NAVI pool is stale", () => {
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    const pools = payload.sections.pools.data ?? [];
    const mixed = pools.map((p) => (p.pool_id === "navi-11" ? markStale(p) : p));
    expect(computeNaviNativeDailyIncentive(mixed, null)).toMatchObject({ provenance: "stale" });
    expect(computeNaviNativeDailyIncentive(mixed, null).value).toBeCloseTo(400);
    // A stale competitor row does not affect the NAVI figure.
    const competitorStale = pools.map((p) => (p.protocol_id === "navi" ? p : markStale(p)));
    expect(computeNaviNativeDailyIncentive(competitorStale, null).provenance).toBe("estimated");
  });

  it("is recomputed as stale when NAVI pools are restored from last-good", async () => {
    resetLastGoodMemory();
    await resetLocalDbForTests();
    resetDashboardMemory();
    h.fetchAllSources.mockReset();
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const first = (await getDashboard({})).payload;
    expect(first.war_room?.navi_native_daily_incentive_usd).toMatchObject({ provenance: "estimated" });

    resetDashboardMemory();
    const outage = healthyBundle();
    outage.naviPools = fail("navi pools 503");
    h.fetchAllSources.mockResolvedValueOnce(outage);
    const second = (await getDashboard({})).payload;
    expect(pool(second, "navi-10").supplied_usd.provenance).toBe("stale");
    const metric = second.war_room?.navi_native_daily_incentive_usd;
    expect(metric?.provenance).toBe("stale");
    expect(metric?.value).toBeCloseTo(400);

    const cleared = refreshPoolDerivedMetrics({ ...second, sections: { ...second.sections, pools: { ...second.sections.pools, data: null } } });
    expect(cleared.war_room?.navi_native_daily_incentive_usd?.value).toBeNull();
  });
});
