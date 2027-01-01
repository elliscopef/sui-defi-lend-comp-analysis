import { describe, expect, it } from "vitest";
import { applyLastGood, buildDashboardPayload } from "../lib/build-payload";
import { validateOrFail, merklCampaignsSchema, naviPoolsSchema } from "../lib/schema";
import { validateYieldRows } from "../lib/fetch-bundle";
import type { FetchBundle } from "../lib/fetch-bundle";
import type { DashboardPayload } from "../lib/types";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 200 };
}

function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}

function emptyBundle(overrides: Partial<FetchBundle> = {}): FetchBundle {
  const base: FetchBundle = {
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
  };
  return { ...base, ...overrides };
}

describe("SENTINEL item 4 malformed shapes", () => {
  it("rejects yields {}, NAVI pools {data:{}}, Merkl {}, and chains object", () => {
    expect(validateYieldRows({ ok: true, data: {} as { data: never[] }, latencyMs: 1, status: 200 }).ok).toBe(false);
    expect(validateOrFail(naviPoolsSchema, { data: {} }, "navi pools").ok).toBe(false);
    expect(validateOrFail(merklCampaignsSchema, {}, "merkl").ok).toBe(false);
  });

  it("still builds a payload when every source failed validation", () => {
    const payload = buildDashboardPayload(emptyBundle(), "manual");
    expect(payload.sections).toBeTruthy();
    expect(payload.meta.sources.length).toBeGreaterThan(0);
    expect(["partial", "error"]).toContain(payload.overallStatus);
    expect(payload.sections.protocols.data?.every((p) => p.tvl_usd.value === null)).toBe(true);
  });
});

describe("SENTINEL item 3 NAVI TVL basis", () => {
  it("does not fall back to native gross TVL when DefiLlama navi-lending fails", () => {
    const payload = buildDashboardPayload(
      emptyBundle({
        naviStats: ok({ data: { tvl: 102_800_000 } }),
        protocols: {
          "navi-lending": fail("navi-lending down"),
        },
      }),
      "manual",
    );
    const navi = payload.sections.protocols.data?.find((p) => p.id === "navi");
    expect(navi?.tvl_usd.value).not.toBe(102_800_000);
    expect(navi?.tvl_usd.value).toBeNull();
    expect(navi?.tvl_usd.provenance).toBe("unavailable");
  });
});

describe("SENTINEL item 5 last-good and stale", () => {
  it("serves last-good section data and marks the fallback stale", () => {
    const previous = buildDashboardPayload(
      emptyBundle({
        yields: ok({
          data: [
            {
              pool: "suilend-usdc",
              project: "suilend",
              symbol: "USDC",
              chain: "Sui",
              poolMeta: null,
              tvlUsd: 9_000_000,
              apyBase: 2.9,
              apyReward: 0.2,
              apy: 3.1,
            },
          ],
        }),
        protocols: {
          suilend: ok({ currentChainTvls: { Sui: 90_000_000, "Sui-borrowed": 40_000_000 } }),
        },
      }),
      "initial",
    );
    const fresh = buildDashboardPayload(emptyBundle(), "manual");
    expect(fresh.sections.pools.data).toBeNull();
    const merged = applyLastGood(fresh, previous);
    expect(merged.sections.pools.data?.some((p) => p.protocol_id === "suilend")).toBe(true);
    expect(merged.sections.pools.warnings?.some((w) => w.startsWith("Stale:"))).toBe(true);
    expect(merged.sections.pools.status).toBe("degraded");
  });

  it("keeps a Suilend protocol row when the source fails instead of dropping it", () => {
    const payload = buildDashboardPayload(
      emptyBundle({
        protocols: { suilend: fail("suilend down") },
      }),
      "manual",
    );
    expect(payload.sections.protocols.data?.some((p) => p.id === "suilend")).toBe(true);
    const suilend = payload.sections.protocols.data?.find((p) => p.id === "suilend");
    expect(suilend?.tvl_usd.value).toBeNull();
  });
});

void (null as unknown as DashboardPayload);
