import { describe, expect, it } from "vitest";
import { applyLastGood, applyUserIndex, buildDashboardPayload } from "../lib/build-payload";
import { shareOf, sumKnown } from "../lib/display-sums";
import { validateOrFail, llamaOverviewSchema, merklCampaignsSchema, suiPriceSchema } from "../lib/schema";
import { getBuildInfo } from "../lib/version";
import { storeDurability } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import type { DashboardPayload, PoolRow } from "../lib/types";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}
function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}

function emptyBundle(overrides: Partial<FetchBundle> = {}): FetchBundle {
  return {
    startedAt: Date.now(),
    chains: fail("chains down"),
    historicalChainTvl: fail("hist down"),
    stablecoins: fail("stables down"),
    dexs: fail("dexs down"),
    suiPrice: fail("price down"),
    suiPct1d: fail("pct down"),
    suiPct7d: fail("pct down"),
    wormhole7d: fail("wormhole down"),
    wormhole30d: fail("wormhole down"),
    bridgeAggregators: fail("agg down"),
    protocols: {},
    fees: fail("fees down"),
    revenue: fail("revenue down"),
    yields: fail("yields down"),
    merklOpportunities: fail("opps down"),
    merklCampaigns: fail("camps down"),
    naviPools: fail("navi pools down"),
    naviStats: fail("navi stats down"),
    graphqlUsers: fail("gql users down"),
    graphqlPools: fail("gql pools down"),
    onchainPools: fail("onchain down"),
    coinPrices: fail("prices down"),
    voloVaults: fail("volo down"),
    ...overrides,
  };
}

describe("review correctness fixes", () => {
  it("does not coerce missing subsidy or pool inputs to zero", () => {
    expect(sumKnown([10, null, 3])).toBeNull();
    expect(sumKnown([10, 0, 3])).toBe(13);
    expect(sumKnown([])).toBe(0);
    expect(shareOf(0, 0)).toBeNull();
    expect(shareOf(5, 20)).toBe(25);
  });

  it("does not renormalize revenue shares when one protocol revenue is missing", () => {
    const payload = buildDashboardPayload(
      emptyBundle({
        fees: ok({
          protocols: [
            { slug: "navi-lending", total30d: 100 },
            { slug: "suilend", total30d: 50 },
            { slug: "fluid-lending", total30d: 10 },
          ],
        }),
        revenue: ok({
          protocols: [
            { slug: "navi-lending", total30d: 80 },
            { slug: "suilend", total30d: 40 },
            { slug: "fluid-lending", total30d: 8 },
          ],
        }),
        protocols: {
          "navi-lending": ok({ currentChainTvls: { Sui: 50, "Sui-borrowed": 20 } }),
          suilend: ok({ currentChainTvls: { Sui: 40, "Sui-borrowed": 10 } }),
          "fluid-lending": ok({ currentChainTvls: { Sui: 30, "Sui-borrowed": 10 } }),
          "current-lending": ok({ currentChainTvls: { Sui: 20, "Sui-borrowed": 10 } }),
        },
      }),
      "manual",
    );
    expect(payload.sections.protocols.data?.every((row) => row.revenue_share_pct.value === null)).toBe(true);
  });

  it("restores duplicate-symbol pool USD by pool_id rather than the first symbol match", () => {
    const previous = buildDashboardPayload(
      emptyBundle({
        yields: ok({
          data: [
            {
              pool: "suilend-usdc-main",
              project: "suilend",
              symbol: "USDC",
              chain: "Sui",
              poolMeta: null,
              tvlUsd: 24_000_000,
              apyBase: 2,
              apyReward: 0.1,
              apy: 2.1,
            },
            {
              pool: "suilend-usdc-small",
              project: "suilend",
              symbol: "USDC",
              chain: "Sui",
              poolMeta: null,
              tvlUsd: 31_209,
              apyBase: 2,
              apyReward: 0.1,
              apy: 2.1,
            },
          ],
        }),
        onchainPools: ok({
          pools: [
            {
              protocol_id: "suilend",
              symbol: "USDC",
              coin_type: "0xusdc",
              supplied_native: 100,
              borrowed_native: 40,
              available_native: 60,
              decimals: 6,
              method: "fixture",
            },
          ],
          errors: [],
        }),
        coinPrices: ok({ "0xusdc": 1 }),
      }),
      "initial",
    );
    const previousRows = previous.sections.pools.data ?? [];
    previousRows[0].supplied_usd = { ...previousRows[0].supplied_usd, value: 24_000_000 };
    previousRows[1].supplied_usd = { ...previousRows[1].supplied_usd, value: 31_209 };

    const fresh = buildDashboardPayload(
      emptyBundle({
        yields: ok({
          data: [
            {
              pool: "suilend-usdc-main",
              project: "suilend",
              symbol: "USDC",
              chain: "Sui",
              poolMeta: null,
              tvlUsd: 24_000_000,
              apyBase: 2,
              apyReward: 0.1,
              apy: 2.1,
            },
            {
              pool: "suilend-usdc-small",
              project: "suilend",
              symbol: "USDC",
              chain: "Sui",
              poolMeta: null,
              tvlUsd: 31_209,
              apyBase: 2,
              apyReward: 0.1,
              apy: 2.1,
            },
          ],
        }),
      }),
      "manual",
    );
    const merged = applyLastGood(fresh, { ...previous, sections: { ...previous.sections, pools: { ...previous.sections.pools, data: previousRows } } });
    const restored = merged.sections.pools.data ?? [];
    expect(restored.find((row) => row.pool_id === "suilend-usdc-main")?.supplied_usd.value).toBe(24_000_000);
    expect(restored.find((row) => row.pool_id === "suilend-usdc-small")?.supplied_usd.value).toBe(31_209);
  });

  it("rejects malformed overview, price, and Merkl campaign bodies", () => {
    expect(validateOrFail(llamaOverviewSchema, [], "fees").ok).toBe(false);
    expect(validateOrFail(suiPriceSchema, { coins: { "coingecko:sui": { price: "1" } } }, "price").ok).toBe(false);
    expect(validateOrFail(merklCampaignsSchema, [{ campaignId: "x", amount: "1" }], "merkl").ok).toBe(true);
    expect(validateOrFail(merklCampaignsSchema, [{ campaignId: 1 }], "merkl").ok).toBe(false);
    expect(() =>
      buildDashboardPayload(
        emptyBundle({
          merklCampaigns: ok([{ campaignId: "x" }] as never),
          merklOpportunities: ok([]),
        }),
        "manual",
      ),
    ).not.toThrow();
  });

  it("keeps indexed competitor users stale after a stale user-section warning", () => {
    const payload = buildDashboardPayload(emptyBundle(), "manual");
    payload.sections.users.warnings = ["Stale: user sources failed"];
    payload.sections.users.status = "degraded";
    if (payload.sections.users.data) {
      payload.sections.users.data.fluid_users = {
        ...payload.sections.users.data.fluid_users,
        value: 76,
        provenance: "stale",
      };
    }
    const next = applyUserIndex(payload);
    expect(next.sections.users.data?.fluid_users.provenance).not.toBe("live");
  });

  it("does not use a runtime git fallback for the build marker", () => {
    const info = getBuildInfo();
    expect(info.commit === "unknown" || /^[0-9a-f]{7,40}$/i.test(info.commit)).toBe(true);
  });

  it("reports Vitest last-good storage as not durable", () => {
    expect(storeDurability().durable).toBe(false);
  });
});

void (null as unknown as DashboardPayload);
void (null as unknown as PoolRow);
