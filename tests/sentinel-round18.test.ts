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
import { stableFingerprint } from "../lib/dedupe";
import { coerceWormholeVolumes, countOverviewDrops, validateSuiRows, validateYieldRows, type FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { readRequiredIdOverrides, SUILEND_SSUI_YIELD_POOL_ID } from "../lib/required-members";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";

function liveBundle(): FetchBundle {
  const bundle = JSON.parse(readFileSync("tests/fixtures/live-2027-01-01-bundle.json", "utf8")) as FetchBundle;
  bundle.wormhole7d = coerceWormholeVolumes(bundle.wormhole7d, "wormhole 7d");
  bundle.wormhole30d = coerceWormholeVolumes(bundle.wormhole30d, "wormhole 30d");
  return bundle;
}

function savedScore(): Promise<number | null> {
  return loadSourceLastGood("decisionSafety").then((saved) => (saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null);
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
  await sql("delete from source_last_good");
  delete process.env.REQUIRED_ID_OVERRIDES;
  delete process.env.ALLOW_NULL_OPTIONAL_FEE_REVENUE;
});

afterEach(() => {
  delete process.env.REQUIRED_ID_OVERRIDES;
  delete process.env.ALLOW_NULL_OPTIONAL_FEE_REVENUE;
  vi.restoreAllMocks();
});

describe("SENTINEL round 18 required pools and overrides", () => {
  it("requires 79 ids, including the Suilend SSUI yield pool and on-chain reserve", () => {
    const rows = ["yields", "onchainPools", "naviPools", "graphqlPools"].flatMap((key) =>
      staticRequiredMembers(key).map((id) => `${key}:${id}`),
    );
    expect(staticRequiredMembers("yields")).toHaveLength(39);
    expect(staticRequiredMembers("onchainPools")).toHaveLength(30);
    expect(rows).toContain(`yields:${SUILEND_SSUI_YIELD_POOL_ID}`);
    expect(rows).toContain("onchainPools:suilend:SSUI");
    expect(staticRequiredMembers("yields")).not.toContain("suilend");
  });

  it("replacing competitor yield pool ids while keeping project names leaves yields incomplete and saves nothing", async () => {
    const bundle = liveBundle();
    expect(bundle.yields.ok).toBe(true);
    if (!bundle.yields.ok) throw new Error("yields");
    bundle.yields = {
      ok: true,
      data: {
        data: bundle.yields.data.data.map((row) =>
          row.chain === "Sui" && ["suilend", "fluid-lending", "current"].includes(row.project)
            ? { ...row, pool: `unknown-${row.pool}` }
            : row,
        ),
      },
      latencyMs: 1,
      status: 200,
    };
    expect(sourceIsIncomplete("yields", bundle.yields, { bundle })).toBe(true);
    h.fetchAllSources.mockResolvedValue(bundle);
    const payload = (await getDashboard({})).payload;
    expect(payload.overallStatus).toBe("partial");
    expect(payload.decision_engine.confidence).toBe("degraded");
    expect(await savedScore()).toBeNull();
  }, 20_000);

  it("Suilend SSUI missing for 4 runs is never ok and never saved", async () => {
    const missing = liveBundle();
    expect(missing.yields.ok).toBe(true);
    expect(missing.onchainPools.ok).toBe(true);
    if (!missing.yields.ok || !missing.onchainPools.ok) throw new Error("fixture");
    missing.yields = {
      ok: true,
      data: { data: missing.yields.data.data.filter((row) => row.pool !== SUILEND_SSUI_YIELD_POOL_ID) },
      latencyMs: 1,
      status: 200,
    };
    missing.onchainPools = {
      ok: true,
      data: {
        ...missing.onchainPools.data,
        pools: missing.onchainPools.data.pools.filter((pool) => !(pool.protocol_id === "suilend" && pool.symbol === "SSUI")),
      },
      latencyMs: 1,
      status: 200,
    };
    const statuses: string[] = [];
    for (let run = 0; run < 4; run++) {
      resetDashboardMemory();
      h.fetchAllSources.mockResolvedValueOnce(missing);
      const payload = (await getDashboard({})).payload;
      statuses.push(payload.overallStatus);
    }
    expect(statuses).toEqual(["partial", "partial", "partial", "partial"]);
    expect(await savedScore()).toBeNull();
  }, 30_000);

  it("rejects core overrides, false, empty string, and malformed JSON", async () => {
    process.env.REQUIRED_ID_OVERRIDES = JSON.stringify({ "naviPools:SUI": "retired" });
    expect(readRequiredIdOverrides().error).toBe("REQUIRED_ID_OVERRIDES cannot retire core NAVI pool naviPools:SUI");
    process.env.REQUIRED_ID_OVERRIDES = JSON.stringify({ "voloVaults:0x6e53ffe5b77a85ff609b0813955866ec98a072e4aaf628108e717143ec907bd8": false });
    expect(readRequiredIdOverrides().error).toBe(
      'REQUIRED_ID_OVERRIDES value for voloVaults:0x6e53ffe5b77a85ff609b0813955866ec98a072e4aaf628108e717143ec907bd8 must be "retired" or null with a reason string',
    );
    process.env.REQUIRED_ID_OVERRIDES = JSON.stringify({ "voloVaults:0x6e53ffe5b77a85ff609b0813955866ec98a072e4aaf628108e717143ec907bd8": "" });
    expect(readRequiredIdOverrides().error).toBe(
      'REQUIRED_ID_OVERRIDES value for voloVaults:0x6e53ffe5b77a85ff609b0813955866ec98a072e4aaf628108e717143ec907bd8 must be "retired" or null with a reason string',
    );
    process.env.REQUIRED_ID_OVERRIDES = "{";
    expect(readRequiredIdOverrides().error).toBe("REQUIRED_ID_OVERRIDES is malformed JSON");
    h.fetchAllSources.mockResolvedValue(liveBundle());
    const payload = (await getDashboard({})).payload;
    expect(payload.overallStatus).toBe("partial");
    expect(payload.meta.required_id_override_error).toBe("REQUIRED_ID_OVERRIDES is malformed JSON");
    expect(payload.sections.pools.warnings).toContain("REQUIRED_ID_OVERRIDES is malformed JSON");
    expect(await savedScore()).toBeNull();
  }, 20_000);

  it("shows an active override and retires that required id", async () => {
    const vault = "voloVaults:0x6e53ffe5b77a85ff609b0813955866ec98a072e4aaf628108e717143ec907bd8";
    process.env.REQUIRED_ID_OVERRIDES = JSON.stringify({ [vault]: { value: null, reason: "vault closed" } });
    expect(staticRequiredMembers("voloVaults")).toHaveLength(11);
    h.fetchAllSources.mockResolvedValue(liveBundle());
    const payload = (await getDashboard({})).payload;
    expect(payload.meta.required_id_overrides).toEqual([{ id: vault, action: "retired", reason: "vault closed" }]);
    expect(payload.meta.required_id_override_error).toBeNull();
  }, 20_000);

  it("accepts a DEEP raw supply above 1e18 and below the per-token raw cap, and rejects the cap", () => {
    const bundle = liveBundle();
    expect(bundle.naviPools.ok).toBe(true);
    if (!bundle.naviPools.ok) throw new Error("navi");
    const data = structuredClone(bundle.naviPools.data);
    const pool = data.data.find((row) => String(row.token?.symbol ?? "").toUpperCase() === "DEEP");
    expect(pool).toBeTruthy();
    if (!pool) throw new Error("DEEP");
    pool.totalSupplyAmount = "2000000000000000000";
    const accepted = { ok: true as const, data, latencyMs: 1, status: 200 };
    expect(sourceIsIncomplete("naviPools", accepted, { bundle: { ...bundle, naviPools: accepted } })).toBe(false);
    const rawCap = 243_021_392_731.4609 * 1000 * 1e6;
    pool.totalSupplyAmount = String(rawCap);
    const rejected = { ok: true as const, data, latencyMs: 1, status: 200 };
    expect(sourceIsIncomplete("naviPools", rejected, { bundle: { ...bundle, naviPools: rejected } })).toBe(true);
  });

  it("counts dropped filter rows and marks a dropped required yield pool incomplete", () => {
    const chains = validateSuiRows(
      { ok: true, data: [{ name: "Sui", tvl: 1 }, { name: "Ethereum", tvl: 2 }, { tvl: 3 } as { name: string; tvl: number }], latencyMs: 1, status: 200 },
      "chains",
      (row) => row.name === "Sui",
      (row) => typeof row.name === "string" && typeof row.tvl === "number",
    );
    expect(chains.ok).toBe(false);

    const dropped = validateYieldRows({
      ok: true,
      data: {
        data: [
          { chain: "Ethereum", project: "aave", symbol: "USDC", pool: "eth-usdc", poolMeta: null, tvlUsd: 1, apyBase: 1, apyReward: null, apy: 1 },
          { project: "suilend", symbol: "SSUI", pool: SUILEND_SSUI_YIELD_POOL_ID, poolMeta: null, tvlUsd: 1, apyBase: 1, apyReward: null, apy: 1 } as never,
        ],
      },
      latencyMs: 1,
      status: 200,
    });
    expect(dropped.ok).toBe(false);

    const fees = countOverviewDrops(
      { ok: true, data: { protocols: [{ slug: "navi-lending", total30d: 1 }, { total30d: 2 }] }, latencyMs: 1, status: 200 },
      "fees",
      ["navi-lending"],
    );
    expect(fees.ok).toBe(false);
  });

  it("keeps null optional fee values while ALLOW_NULL_OPTIONAL_FEE_REVENUE defaults to true", () => {
    const bundle = liveBundle();
    expect(bundle.fees.ok).toBe(true);
    if (!bundle.fees.ok) throw new Error("fees");
    const data = structuredClone(bundle.fees.data);
    const optional = (data.protocols ?? []).find((row) => row.slug && !["navi-lending", "suilend", "fluid-lending", "current-lending"].includes(row.slug));
    expect(optional?.slug).toEqual(expect.any(String));
    if (!optional) throw new Error("optional fee");
    optional.total30d = null as never;
    const result = { ok: true as const, data, latencyMs: 1, status: 200 };
    expect(sourceIsIncomplete("fees", result, { bundle: { ...bundle, fees: result } })).toBe(false);
    expect(bundle.revenue.ok).toBe(true);
    if (!bundle.revenue.ok) throw new Error("revenue");
    const revenueData = structuredClone(bundle.revenue.data);
    const optionalRevenue = (revenueData.protocols ?? []).find((row) => row.slug && !["navi-lending", "suilend", "fluid-lending", "current-lending"].includes(row.slug));
    expect(optionalRevenue?.slug).toEqual(expect.any(String));
    if (!optionalRevenue) throw new Error("optional revenue");
    optionalRevenue.total30d = null as never;
    const revenueResult = { ok: true as const, data: revenueData, latencyMs: 1, status: 200 };
    expect(sourceIsIncomplete("revenue", revenueResult, { bundle: { ...bundle, revenue: revenueResult } })).toBe(false);
    process.env.ALLOW_NULL_OPTIONAL_FEE_REVENUE = "false";
    expect(sourceIsIncomplete("fees", result, { bundle: { ...bundle, fees: result } })).toBe(true);
    expect(sourceIsIncomplete("revenue", revenueResult, { bundle: { ...bundle, revenue: revenueResult } })).toBe(true);
  });

  it("fingerprints revenue rows independently of key order", () => {
    expect(stableFingerprint({ slug: "navi-lending", total30d: 1 })).toBe(stableFingerprint({ total30d: 1, slug: "navi-lending" }));
    expect(stableFingerprint({ slug: "navi-lending", total30d: 1 })).toBe('{"slug":"navi-lending","total30d":1}');
    expect(stableFingerprint({ nested: { b: 2, a: 1 }, slug: "navi-lending" })).toBe(stableFingerprint({ slug: "navi-lending", nested: { a: 1, b: 2 } }));
  });

  it("coerces Wormhole decimal strings through the adapter and saves the live score", async () => {
    const bundle = JSON.parse(readFileSync("tests/fixtures/live-2027-01-01-bundle.json", "utf8")) as FetchBundle;
    expect(bundle.wormhole7d.ok).toBe(true);
    if (!bundle.wormhole7d.ok || !bundle.wormhole30d.ok) throw new Error("wormhole");
    const seven = structuredClone(bundle.wormhole7d.data);
    const thirty = structuredClone(bundle.wormhole30d.data);
    for (const tx of seven.txs ?? []) {
      tx.volume = String(tx.volume) as never;
      for (const dest of tx.destinations ?? []) dest.volume = String(dest.volume) as never;
    }
    for (const tx of thirty.txs ?? []) {
      tx.volume = String(tx.volume) as never;
      for (const dest of tx.destinations ?? []) dest.volume = String(dest.volume) as never;
    }
    bundle.wormhole7d = coerceWormholeVolumes({ ok: true, data: seven, latencyMs: 1, status: 200 }, "wormhole 7d");
    bundle.wormhole30d = coerceWormholeVolumes({ ok: true, data: thirty, latencyMs: 1, status: 200 }, "wormhole 30d");
    expect(bundle.wormhole7d.ok).toBe(true);
    expect(sourceIsIncomplete("wormhole7d", bundle.wormhole7d, { bundle })).toBe(false);
    h.fetchAllSources.mockResolvedValue(bundle);
    const payload = (await getDashboard({})).payload;
    expect(payload.overallStatus).toBe("ok");
    expect(payload.decision_engine.score).toBe(62.4);
    expect(await savedScore()).toBe(62.4);
  }, 20_000);
});
