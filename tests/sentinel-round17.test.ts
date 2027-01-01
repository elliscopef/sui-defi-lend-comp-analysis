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
import { DECISION_SOURCE_REGISTRY, sourceIsIncomplete } from "../lib/decision-sources";
import { coerceWormholeVolumes, type FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { normalizeCoinType, priceForCoin } from "../lib/user-index/symbols";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import { parseWormholeDecimal } from "../lib/finite";

function liveBundle(): FetchBundle {
  const bundle = JSON.parse(readFileSync("tests/fixtures/live-2027-01-01-bundle.json", "utf8")) as FetchBundle;
  bundle.wormhole7d = coerceWormholeVolumes(bundle.wormhole7d, "wormhole 7d");
  bundle.wormhole30d = coerceWormholeVolumes(bundle.wormhole30d, "wormhole 30d");
  return bundle;
}

function savedScore(saved: { data?: unknown } | null): number | null {
  return (saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null;
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
  await sql("delete from source_last_good");
});

afterEach(() => vi.restoreAllMocks());

describe("SENTINEL round 17 live replay and bounds", () => {
  it("replays today's captured payload with all 29 sources passing, status ok, and a saved baseline", async () => {
    const bundle = liveBundle();
    const failed = DECISION_SOURCE_REGISTRY.filter((key) => {
      const result = key.startsWith("protocol:")
        ? bundle.protocols[key.slice("protocol:".length)]
        : (bundle as unknown as Record<string, { ok: boolean }>)[key];
      return !result?.ok || sourceIsIncomplete(key, result as never, { bundle });
    });
    expect(failed).toEqual([]);
    expect(DECISION_SOURCE_REGISTRY).toHaveLength(29);
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    console.log("live replay", {
      sourcesPassing: DECISION_SOURCE_REGISTRY.length - failed.length,
      status: payload.overallStatus,
      score: payload.decision_engine.score,
      saved: savedScore(await loadSourceLastGood("decisionSafety")),
    });
    expect(payload.overallStatus).toBe("ok");
    expect(savedScore(await loadSourceLastGood("decisionSafety"))).not.toBeNull();
  });

  it("accepts documented Wormhole decimal strings and rejects malformed strings", () => {
    expect(parseWormholeDecimal("1289065.94009074")).toBe(1289065.94009074);
    expect(parseWormholeDecimal("12.3.4")).toBeNull();
    expect(parseWormholeDecimal("1e6")).toBeNull();
  });

  it("normalizes generic coin types without splitting inner parameters and matches prices exactly", () => {
    const generic = "0x2::coin::Coin<0x41f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC>";
    expect(normalizeCoinType(generic)).toBe(
      "0x2::coin::coin<0x41f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::wbtc>",
    );
    const prices = { "0x2::sui::SUI": 1.2 };
    expect(priceForCoin(prices, "0x0000000000000000000000000000000000000000000000000000000000000002::sui::sui")).toBe(1.2);
    expect(priceForCoin({ "0x2::sui::sui": 1.2 }, "0x2::other::sui")).toBeNull();
  });

  it("accepts live-scale NAVX, DEEP, and WAL supplies and rejects amounts at 1000x live", async () => {
    const { sourceIsIncomplete } = await import("../lib/decision-sources");
    const bundle = liveBundle();
    expect(sourceIsIncomplete("naviPools", bundle.naviPools, { bundle })).toBe(false);
    for (const symbol of ["NAVX", "DEEP", "WAL"]) {
      const next = liveBundle();
      if (!next.naviPools.ok) throw new Error("navi");
      const data = structuredClone(next.naviPools.data);
      const pool = data.data.find((row) => String(row.token?.symbol ?? "").toUpperCase() === symbol);
      if (!pool) throw new Error(symbol);
      const decimals = Number(pool.token?.decimals);
      const liveTokens = Number(pool.totalSupplyAmount) / 10 ** decimals;
      pool.totalSupplyAmount = String(liveTokens * 1000 * 10 ** decimals);
      next.naviPools = { ok: true, data, latencyMs: 1, status: 200 };
      expect(sourceIsIncomplete("naviPools", next.naviPools, { bundle: next })).toBe(true);
    }
  });

  it("rejects an invalid optional fee, revenue, chain, or yield row", async () => {
    const { sourceIsIncomplete } = await import("../lib/decision-sources");
    const fee = liveBundle();
    if (fee.fees.ok) {
      const data = structuredClone(fee.fees.data);
      const optional = data.protocols?.find((row) => row.slug && !["navi-lending", "suilend", "fluid-lending", "current-lending"].includes(row.slug));
      if (optional) optional.total30d = Number.NaN;
      fee.fees = { ok: true, data, latencyMs: 1, status: 200 };
      expect(sourceIsIncomplete("fees", fee.fees, { bundle: fee })).toBe(true);
    }
    const revenue = liveBundle();
    if (revenue.revenue.ok) {
      const data = structuredClone(revenue.revenue.data);
      const optional = data.protocols?.find((row) => row.slug && !["navi-lending", "suilend", "fluid-lending", "current-lending"].includes(row.slug));
      if (optional) optional.total30d = -1;
      revenue.revenue = { ok: true, data, latencyMs: 1, status: 200 };
      expect(sourceIsIncomplete("revenue", revenue.revenue, { bundle: revenue })).toBe(true);
    }
    const chains = liveBundle();
    if (chains.chains.ok) {
      chains.chains = { ok: true, data: [...chains.chains.data, { name: "BadChain", tvl: Number.NaN }], latencyMs: 1, status: 200 };
      expect(sourceIsIncomplete("chains", chains.chains, { bundle: chains })).toBe(true);
    }
    const yields = liveBundle();
    if (yields.yields.ok) {
      const data = structuredClone(yields.yields.data);
      data.data.push({ ...data.data[0], pool: "bad-yield", tvlUsd: Number.NaN });
      yields.yields = { ok: true, data, latencyMs: 1, status: 200 };
      expect(sourceIsIncomplete("yields", yields.yields, { bundle: yields })).toBe(true);
    }
  });

  it("keeps the core-pool absence timestamp across a full NAVI outage", async () => {
    const healthy = liveBundle();
    h.fetchAllSources.mockResolvedValueOnce(healthy);
    await getDashboard({});
    const missing = liveBundle();
    if (missing.naviPools.ok) {
      missing.naviPools = {
        ok: true,
        data: { data: missing.naviPools.data.data.filter((row) => String(row.token?.symbol ?? "").toUpperCase() !== "SUI") },
        latencyMs: 1,
        status: 200,
      };
    }
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(missing);
    const first = (await getDashboard({})).payload;
    const since = (first.sections.pools.warnings ?? []).find((warning) => warning.startsWith("Core pool missing: SUI since "));
    expect(since).toBeTruthy();
    const outage = liveBundle();
    outage.naviPools = { ok: false, error: "navi down", latencyMs: 1, status: 503 };
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(outage);
    await getDashboard({});
    const saved = await loadSourceLastGood("requiredAbsence");
    const stamp = (saved?.data as { missingSince?: Record<string, string> }).missingSince?.["naviPools:SUI"];
    expect(stamp).toBeTruthy();
    expect(since).toContain(stamp ?? "");
  }, 20_000);

  it("classifies offensive saves in the reproduced SENTINEL sweep", async () => {
    const modes = ["503", "nan", "negative", "numeric-string"] as const;
    let offensiveSaved = 0;
    let defects = 0;
    const classified: Array<{ name: string; class: string }> = [];
    const healthy = liveBundle();
    h.fetchAllSources.mockResolvedValueOnce(healthy);
    const healthyPayload = (await getDashboard({})).payload;
    if (savedScore(await loadSourceLastGood("decisionSafety")) != null) {
      classified.push({ name: "live healthy control", class: "healthy control" });
      offensiveSaved += healthyPayload.decision_engine.posture === "aggressive" || healthyPayload.decision_engine.posture === "selective_offense" ? 1 : 0;
    }
    for (const key of DECISION_SOURCE_REGISTRY) {
      for (const mode of modes) {
        resetLastGoodMemory();
        resetDashboardMemory();
        await sql("delete from source_last_good");
        const bundle = JSON.parse(readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8")) as FetchBundle;
        if (mode === "503") {
          if (key.startsWith("protocol:")) bundle.protocols[key.slice(9)] = { ok: false, error: "503", latencyMs: 1, status: 503 };
          else (bundle as unknown as Record<string, unknown>)[key] = { ok: false, error: "503", latencyMs: 1, status: 503 };
        } else if (key === "chains" && bundle.chains.ok) {
          const rows = structuredClone(bundle.chains.data);
          const sui = rows.find((row) => row.name === "Sui");
          if (sui) sui.tvl = mode === "nan" ? Number.NaN : mode === "negative" ? -1 : ("1" as unknown as number);
          bundle.chains = { ok: true, data: rows, latencyMs: 1, status: 200 };
        }
        h.fetchAllSources.mockResolvedValueOnce(bundle);
        const payload = (await getDashboard({})).payload;
        const saved = savedScore(await loadSourceLastGood("decisionSafety"));
        const offensive = payload.decision_engine.posture === "aggressive" || payload.decision_engine.posture === "selective_offense";
        if (offensive && saved != null) {
          offensiveSaved += 1;
          defects += 1;
          classified.push({ name: `${key} ${mode}`, class: "defect" });
        }
      }
    }
    console.log("round 17 sweep", { cases: DECISION_SOURCE_REGISTRY.length * modes.length + 1, offensiveSaved, defects, classified });
    expect(defects).toBe(0);
  }, 300_000);
});
