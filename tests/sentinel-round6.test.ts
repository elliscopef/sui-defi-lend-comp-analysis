import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let productionChild: ChildProcess | null = null;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
    server.on("error", reject);
  });
}

function killProductionChild(): void {
  const child = productionChild;
  productionChild = null;
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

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

import { GET as dashboardGet } from "../app/api/dashboard/route";
import { buildDashboardPayload, rescoreDecisionFromPayload } from "../lib/build-payload";
import { getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import { resetLastGoodMemory } from "../lib/last-good-store";
import * as lastGood from "../lib/last-good-store";
import { validateOrFail, merklCampaignsSchema } from "../lib/schema";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import type { DashboardPayload, PoolRow } from "../lib/types";
import { withRequiredCompetitorPools } from "./required-stubs";

const COIN_A = "0xaaa::usdc::USDC";
const COIN_B = "0xbbb::coin::COIN";
const POOL_A = "suilend-usdc-native";
const POOL_B = "suilend-usdc-bridged";

function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}
function protocol(tvl: number, borrowed: number) {
  return ok({ currentChainTvls: { Sui: tvl, "Sui-borrowed": borrowed } });
}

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
          totalSupplyAmount: "3650000000000000",
          borrowedAmount: "1000000000000000",
          token: { symbol: "USDC", decimals: 6 },
          oracle: { price: "1" },
          supplyIncentiveApyInfo: { vaultApr: "4", boostedApr: "2", apy: "6" },
        },
        {
          id: 11,
          totalSupplyAmount: "7300000000000000",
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
          supplyIncentiveApyInfo: { vaultApr: "3", boostedApr: "1", apy: "4" },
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

function withoutPoolB(bundle: FetchBundle): FetchBundle {
  const yields = bundle.yields.ok ? bundle.yields.data.data.filter((row) => row.pool !== POOL_B) : [];
  const pools = bundle.onchainPools.ok
    ? bundle.onchainPools.data.pools.filter((row) => row.coin_type !== COIN_B)
    : [];
  return {
    ...bundle,
    yields: ok({ data: yields }),
    onchainPools: ok({ pools, errors: [] }),
    coinPrices: ok({ [COIN_A]: 1, "0x2::sui::SUI": 1, "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC": 1, "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI": 1 }),
  };
}

function pool(payload: DashboardPayload, id: string): PoolRow | undefined {
  return payload.sections.pools.data?.find((row) => row.pool_id === id);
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

describe("B1 unavailable store serves fresh data", () => {
  it("a store failure with a warm cache still serves fresh Live pools and marks storage degraded", async () => {
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const first = (await getDashboard({})).payload;
    expect(pool(first, POOL_A)?.supplied_usd.provenance).toBe("live");

    vi.spyOn(lastGood, "loadSourceLastGood").mockRejectedValue(new Error("relation source_last_good does not exist"));
    vi.spyOn(lastGood, "saveSourceLastGood").mockRejectedValue(new Error("relation source_last_good does not exist"));
    vi.spyOn(lastGood, "persistSuccessfulSources").mockRejectedValue(new Error("relation source_last_good does not exist"));

    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const response = await dashboardGet(new Request("http://localhost/api/dashboard?refresh=1"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as DashboardPayload;
    expect(body.meta.last_good_store?.status).toBe("degraded");
    expect(pool(body, POOL_A)?.supplied_usd).toMatchObject({ value: 10, provenance: "live" });
    expect(body.sections.pools.data?.every((row) => row.provenance !== "stale" || row.protocol_id === "navi")).toBe(true);
  });

  it("a production start without DB returns 200 with fresh data and storage degraded", async () => {
    const started = Date.now();
    const port = await freePort();
    const child: ChildProcess = spawn("node", [".next/standalone/server.js"], {
      cwd: process.cwd(),
      detached: true,
      env: {
        ...process.env,
        NODE_ENV: "production",
        DATABASE_URL: "",
        CURSOR_APP_ID: "",
        VITEST: "",
        PORT: String(port),
        HOSTNAME: "127.0.0.1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    productionChild = child;
    let output = "";
    child.stdout?.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      output += String(chunk);
    });
    try {
      const deadline = Date.now() + 4_000;
      let ready = false;
      while (Date.now() < deadline) {
        try {
          const probe = await fetch(`http://127.0.0.1:${port}/api/version`);
          if (probe.ok || probe.status === 401) {
            ready = true;
            break;
          }
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
      if (!ready) throw new Error(`standalone server did not become ready: ${output.slice(-500)}`);
      console.log("standalone time-to-ready ms", Date.now() - started);
      const response = await fetch(`http://127.0.0.1:${port}/api/dashboard`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as DashboardPayload;
      expect(body.meta.last_good_store?.status).toBe("degraded");
      const livePool = (body.sections.pools.data ?? []).find((row) => row.supplied_usd.provenance === "live");
      expect(livePool).toBeTruthy();
    } finally {
      const child = productionChild;
      killProductionChild();
      const stopped = await new Promise<boolean>((resolve) => {
        if (!child || child.exitCode !== null || child.signalCode !== null) {
          resolve(true);
          return;
        }
        const timer = setTimeout(() => resolve(false), 2_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      expect(stopped).toBe(true);
    }
  });

  afterEach(() => {
    killProductionChild();
  });

  afterAll(() => {
    killProductionChild();
  });
});

describe("B2 absent pools drop after three healthy misses", () => {
  it("restores a missing pool as Stale for two runs, drops it on the third, and resets when it reappears", async () => {
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const first = (await getDashboard({})).payload;
    expect(pool(first, POOL_B)?.supplied_usd.provenance).toBe("live");

    for (const run of [1, 2]) {
      resetDashboardMemory();
      h.fetchAllSources.mockResolvedValueOnce(withoutPoolB(healthyBundle()));
      const payload = (await getDashboard({})).payload;
      const restored = pool(payload, POOL_B);
      expect(restored, `run ${run} should restore the missing pool`).toBeTruthy();
      expect(restored?.provenance).toBe("stale");
    }

    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(withoutPoolB(healthyBundle()));
    const dropped = (await getDashboard({})).payload;
    expect(pool(dropped, POOL_B)).toBeUndefined();
    expect(pool(dropped, POOL_A)?.supplied_usd.provenance).toBe("live");

    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    const reappeared = (await getDashboard({})).payload;
    expect(pool(reappeared, POOL_B)?.supplied_usd.provenance).toBe("live");

    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(withoutPoolB(healthyBundle()));
    const afterReset = (await getDashboard({})).payload;
    expect(pool(afterReset, POOL_B)?.provenance).toBe("stale");
  });
});

describe("round 6 source and decision fixes", () => {
  it("keeps a Merkl campaign whose timestamp is missing or a string", () => {
    expect(
      validateOrFail(
        merklCampaignsSchema,
        [{ campaignId: "missing-ts", amount: "1" }],
        "merkl",
      ).ok,
    ).toBe(true);
    expect(
      validateOrFail(
        merklCampaignsSchema,
        [{ campaignId: "string-ts", amount: "1", startTimestamp: "1700000000", endTimestamp: "1700003600" }],
        "merkl",
      ).ok,
    ).toBe(true);
    const bundle = healthyBundle();
    bundle.merklCampaigns = ok([
      { campaignId: "missing-ts", amount: "1" },
      { campaignId: "string-ts", amount: "1", startTimestamp: "1700000000", endTimestamp: "1700003600" },
    ] as never);
    const payload = buildDashboardPayload(bundle, "manual");
    expect(payload.sections.subsidies.data?.map((row) => row.status)).toEqual(["unknown", "unknown"]);
  });

  it("blanks only stale decision inputs when rescoring", () => {
    const payload = buildDashboardPayload(healthyBundle(), "manual");
    const liveStable = payload.decision_engine.pillars[0].sub_metrics.find((item) => item.id === "p1a")?.input_value;
    expect(liveStable?.value).not.toBeNull();
    if (payload.sections.macro.data) {
      payload.sections.macro.data = {
        ...payload.sections.macro.data,
        chain_tvl_30d_pct: {
          ...payload.sections.macro.data.chain_tvl_30d_pct,
          provenance: "stale",
        },
      };
    }
    const rescored = rescoreDecisionFromPayload(payload);
    const stable = rescored.decision_engine.pillars[0].sub_metrics.find((item) => item.id === "p1a")?.input_value;
    const chain = rescored.decision_engine.pillars[0].sub_metrics.find((item) => item.id === "p1c")?.input_value;
    expect(stable?.value).toBe(liveStable?.value);
    expect(stable?.provenance).not.toBe("stale");
    expect(chain?.provenance).toBe("stale");
    expect(rescored.decision_engine.confidence).toBe("degraded");
  });

  it("sets decision confidence to degraded when the refresh throws and last-good is served", async () => {
    h.fetchAllSources.mockResolvedValueOnce(healthyBundle());
    await getDashboard({});
    h.fetchAllSources.mockRejectedValueOnce(new Error("upstream exploded"));
    const fallback = (await getDashboard({ refresh: true })).payload;
    expect(fallback.meta.served_from_last_good).toBe(true);
    expect(fallback.decision_engine.confidence).toBe("degraded");
  });
});
