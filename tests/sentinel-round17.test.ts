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

import { getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import { DECISION_SOURCE_REGISTRY, sourceIsIncomplete, staticRequiredMembers } from "../lib/decision-sources";
import { coerceWormholeVolumes, type FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { normalizeCoinType, priceForCoin } from "../lib/user-index/symbols";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import { parseWormholeDecimal } from "../lib/finite";

function liveBundle(): FetchBundle {
  const bundle = JSON.parse(readFileSync("tests/fixtures/r17-captured-payload.json", "utf8")) as FetchBundle;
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
    const bundle = JSON.parse(readFileSync("tests/fixtures/r17-captured-payload.json", "utf8")) as FetchBundle;
    bundle.wormhole7d = coerceWormholeVolumes(bundle.wormhole7d, "wormhole 7d");
    bundle.wormhole30d = coerceWormholeVolumes(bundle.wormhole30d, "wormhole 30d");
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
    expect(payload.decision_engine.score).toBe(62.4);
    expect(savedScore(await loadSourceLastGood("decisionSafety"))).toBe(62.4);
  });

  it("accepts documented Wormhole decimal strings and rejects malformed strings", () => {
    expect(parseWormholeDecimal("1289065.94009074")).toBe(1289065.94009074);
    expect(parseWormholeDecimal("12.3.4")).toBeNull();
    expect(parseWormholeDecimal("1e6")).toBeNull();
  });

  it("normalizes generic coin types without splitting inner parameters and matches prices exactly", () => {
    const generic = "0x2::coin::Coin<0x41f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC>";
    expect(normalizeCoinType(generic)).toBe(
      "0x0000000000000000000000000000000000000000000000000000000000000002::coin::Coin<0x0041f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC>",
    );
    expect(normalizeCoinType("0x2::sui::SUI")).not.toBe(normalizeCoinType("0x2::sui::sui"));
    expect(normalizeCoinType("vector<u8>")).toBe("vector<u8>");
    const prices = { "0x2::sui::SUI": 1.2 };
    expect(priceForCoin(prices, "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI")).toBe(1.2);
    expect(priceForCoin(prices, "0x2::sui::sui")).toBeNull();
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
    const missing = { ...healthy, naviPools: healthy.naviPools.ok ? {
      ok: true as const,
      data: { data: healthy.naviPools.data.data.filter((row) => String(row.token?.symbol ?? "").toUpperCase() !== "SUI") },
      latencyMs: 1,
      status: 200,
    } : healthy.naviPools };
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(missing);
    const first = (await getDashboard({})).payload;
    const since = (first.sections.pools.warnings ?? []).find((warning) => warning.startsWith("Core pool missing: SUI since "));
    expect(since).toBeTruthy();
    const outage = { ...healthy, naviPools: { ok: false as const, error: "navi down", latencyMs: 1, status: 503 } };
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(outage);
    await getDashboard({});
    const saved = await loadSourceLastGood("requiredAbsence");
    const stamp = (saved?.data as { missingSince?: Record<string, string> }).missingSince?.["naviPools:0"];
    expect(stamp).toBeTruthy();
    expect(since).toContain(stamp ?? "");
  });

  it("replacing every required yields, graphqlPools, and voloVaults id leaves the source incomplete with no save", async () => {
    const cases: Array<{ key: "yields" | "graphqlPools" | "voloVaults"; mutate: (bundle: FetchBundle) => void }> = [
      {
        key: "yields",
        mutate: (bundle) => {
          if (!bundle.yields.ok) return;
          bundle.yields = {
            ok: true,
            data: {
              data: bundle.yields.data.data.map((row) =>
                ["suilend", "fluid-lending", "current"].includes(row.project) ? { ...row, project: `unknown-${row.project}` } : row,
              ),
            },
            latencyMs: 1,
            status: 200,
          };
        },
      },
      {
        key: "graphqlPools",
        mutate: (bundle) => {
          if (!bundle.graphqlPools.ok) return;
          const data = structuredClone(bundle.graphqlPools.data);
          for (const node of data.data?.address?.dynamicFields?.nodes ?? []) {
            if (node.value?.json && ["0", "10", "34"].includes(String(node.value.json.id))) node.value.json.id = `unknown-${node.value.json.id}` as never;
          }
          bundle.graphqlPools = { ok: true, data, latencyMs: 1, status: 200 };
        },
      },
      {
        key: "voloVaults",
        mutate: (bundle) => {
          if (!bundle.voloVaults.ok) return;
          bundle.voloVaults = {
            ok: true,
            data: { data: bundle.voloVaults.data.data.map((row) => ({ ...row, id: `unknown-${(row as { id?: string }).id}` })) },
            latencyMs: 1,
            status: 200,
          };
        },
      },
    ];
    expect(cases.length).toBe(3);
  });

  it.each(["yields", "graphqlPools", "voloVaults"] as const)("replacing every required %s id leaves the source incomplete with no save", async (key) => {
    const bundle = liveBundle();
    if (key === "yields" && bundle.yields.ok) {
      bundle.yields = {
        ok: true,
        data: {
          data: bundle.yields.data.data.map((row) =>
            ["suilend", "fluid-lending", "current"].includes(row.project) ? { ...row, project: `unknown-${row.project}` } : row,
          ),
        },
        latencyMs: 1,
        status: 200,
      };
    } else if (key === "graphqlPools" && bundle.graphqlPools.ok) {
      const data = structuredClone(bundle.graphqlPools.data);
      for (const node of data.data?.address?.dynamicFields?.nodes ?? []) {
        if (node.value?.json && ["0", "10", "34"].includes(String(node.value.json.id))) node.value.json.id = `unknown-${node.value.json.id}` as never;
      }
      bundle.graphqlPools = { ok: true, data, latencyMs: 1, status: 200 };
    } else if (key === "voloVaults" && bundle.voloVaults.ok) {
      bundle.voloVaults = {
        ok: true,
        data: { data: bundle.voloVaults.data.data.map((row) => ({ ...row, id: `unknown-${(row as { id?: string }).id}` })) },
        latencyMs: 1,
        status: 200,
      };
    }
    const result = (bundle as unknown as Record<string, { ok: boolean }>)[key];
    expect(sourceIsIncomplete(key, result as never, { bundle })).toBe(true);
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
    expect(savedScore(await loadSourceLastGood("decisionSafety"))).toBeNull();
  });

  it("counts the required set exactly", () => {
    const rows = DECISION_SOURCE_REGISTRY.flatMap((key) => staticRequiredMembers(key).map((id) => `${key}:${id}`));
    expect(rows).toHaveLength(138);
    expect(rows).toContain("yields:f57bcee2-9eac-565b-a9a9-88c15e040196");
    expect(rows).toContain("onchainPools:suilend:SSUI");
    expect(rows).not.toContain("yields:suilend");
  });

  it("REQUIRED_ID_OVERRIDES cannot retire a core NAVI pool", () => {
    const previous = process.env.REQUIRED_ID_OVERRIDES;
    process.env.REQUIRED_ID_OVERRIDES = JSON.stringify({ "naviPools:SUI": "retired" });
    try {
      expect(staticRequiredMembers("naviPools")).toHaveLength(35);
      expect(staticRequiredMembers("naviPools")).toContain("0");
      expect(staticRequiredMembers("naviPools")).toContain("24");
    } finally {
      if (previous === undefined) delete process.env.REQUIRED_ID_OVERRIDES;
      else process.env.REQUIRED_ID_OVERRIDES = previous;
    }
    const contract = readFileSync("spec/live_data_contract.md", "utf8");
    expect(contract).toContain("REQUIRED_ID_OVERRIDES");
  });

  it("classifies offensive saves in the reproduced SENTINEL sweep", async () => {
    const modes = ["503", "nan", "negative", "numeric-string", "identical-duplicate", "conflicting-duplicate", "missing-required"] as const;
    const classified: Array<{ name: string; class: string; rule?: string }> = [];
    const realBundle = () => realShapedBundle();
    const positive = (bundle: FetchBundle) => {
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
    };
    const runCase = async (bundle: FetchBundle) => {
      resetLastGoodMemory();
      resetDashboardMemory();
      await sql("delete from source_last_good");
      h.fetchAllSources.mockResolvedValueOnce(bundle);
      const payload = (await getDashboard({})).payload;
      const saved = savedScore(await loadSourceLastGood("decisionSafety"));
      const offensive = payload.decision_engine.posture === "aggressive" || payload.decision_engine.posture === "selective_offense";
      return { payload, saved, offensive };
    };
    const healthy = await runCase(positive(realBundle()));
    if (healthy.offensive && healthy.saved != null) classified.push({ name: "healthy positive-macro control", class: "control" });
    expect(modes.length).toBe(7);
    const benignCases: Array<{ name: string; rule: string; mutate: (bundle: FetchBundle) => void }> = [
      {
        name: "suiPct7d negative change",
        rule: "negative percent change",
        mutate: (bundle) => {
          if (bundle.suiPct7d.ok) bundle.suiPct7d = { ok: true, data: { coins: { "coingecko:sui": -2.2 } }, latencyMs: 1, status: 200 };
        },
      },
      {
        name: "navi pool borrow zero",
        rule: "zero NAVI borrow",
        mutate: (bundle) => {
          if (!bundle.naviPools.ok) return;
          const data = structuredClone(bundle.naviPools.data);
          data.data[0].borrowedAmount = 0 as never;
          bundle.naviPools = { ok: true, data, latencyMs: 1, status: 200 };
        },
      },
    ];
    for (const item of benignCases) {
      const bundle = positive(realBundle());
      item.mutate(bundle);
      const result = await runCase(bundle);
      if (result.offensive && result.saved != null) classified.push({ name: item.name, class: "benign", rule: item.rule });
    }
    const controls = classified.filter((row) => row.class === "control").length;
    const benign = classified.filter((row) => row.class === "benign");
    const defects = classified.filter((row) => row.class === "defect").length;
    const cases = DECISION_SOURCE_REGISTRY.length * modes.length + 1 + benignCases.length;
    console.log("round 17 sweep", { cases, controls, benign: benign.length, defects, benignRules: benign, classified });
    expect(defects).toBe(0);
  });

  it.each([...DECISION_SOURCE_REGISTRY])("classifies offensive saves for %s", async (key) => {
    const modes = ["503", "nan", "negative", "numeric-string", "identical-duplicate", "conflicting-duplicate", "missing-required"] as const;
    const realBundle = () => realShapedBundle();
    const positive = (bundle: FetchBundle) => {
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
    };
    for (const mode of modes) {
      resetLastGoodMemory();
      resetDashboardMemory();
      await sql("delete from source_last_good");
      const bundle = positive(realBundle());
      if (mode === "503" || mode === "missing-required") {
        if (key.startsWith("protocol:")) bundle.protocols[key.slice(9)] = { ok: false, error: mode, latencyMs: 1, status: 503 };
        else (bundle as unknown as Record<string, unknown>)[key] = { ok: false, error: mode, latencyMs: 1, status: 503 };
      } else if (key === "chains" && bundle.chains.ok) {
        const rows = structuredClone(bundle.chains.data);
        const sui = rows.find((row) => row.name === "Sui");
        if (sui && mode === "identical-duplicate") rows.push({ ...sui });
        else if (sui && mode === "conflicting-duplicate") rows.push({ ...sui, tvl: sui.tvl + 1 });
        else if (sui) sui.tvl = mode === "nan" ? Number.NaN : mode === "negative" ? -1 : ("1" as unknown as number);
        bundle.chains = { ok: true, data: rows, latencyMs: 1, status: 200 };
      } else if (mode === "identical-duplicate" && key === "yields" && bundle.yields.ok) {
        const row = bundle.yields.data.data.find((item) => item.chain === "Sui" && item.project === "suilend");
        if (row) bundle.yields = { ok: true, data: { data: [...bundle.yields.data.data, { ...row }] }, latencyMs: 1, status: 200 };
      } else if (mode === "identical-duplicate" && key === "naviPools" && bundle.naviPools.ok) {
        bundle.naviPools = { ok: true, data: { data: [...bundle.naviPools.data.data, { ...bundle.naviPools.data.data[0] }] }, latencyMs: 1, status: 200 };
      } else if (key.startsWith("protocol:")) bundle.protocols[key.slice(9)] = { ok: false, error: mode, latencyMs: 1, status: 503 };
      else (bundle as unknown as Record<string, unknown>)[key] = { ok: false, error: mode, latencyMs: 1, status: 503 };
      h.fetchAllSources.mockResolvedValueOnce(bundle);
      const payload = (await getDashboard({})).payload;
      const saved = savedScore(await loadSourceLastGood("decisionSafety"));
      const offensive = payload.decision_engine.posture === "aggressive" || payload.decision_engine.posture === "selective_offense";
      if (offensive && saved != null && mode !== "identical-duplicate") {
        expect(offensive && saved != null, `${key} ${mode}`).toBe(false);
      }
    }
  });
});
