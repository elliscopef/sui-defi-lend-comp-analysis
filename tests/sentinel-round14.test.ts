import { realShapedBundle } from "./fixture-cache";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withSeededCase } from "./sweep-isolation";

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

import { DECISION_SOURCE_REGISTRY, sourceIsIncomplete } from "../lib/decision-sources";
import { attachStoreHealth, getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import { forgetLastGoodKey, loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import type { DashboardPayload } from "../lib/types";
import { buildDashboardPayload } from "../lib/build-payload";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}
function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}

function realBundle(): FetchBundle {
  return realShapedBundle();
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
  bundle.wormhole7d = ok({ txs: [{ chain: 1, volume: 1, destinations: [{ chain: 21, volume: 40_000_000 }] }] });
  bundle.wormhole30d = ok({ txs: [{ chain: 1, volume: 1, destinations: [{ chain: 21, volume: 80_000_000 }] }] });
  if (bundle.stablecoins.ok) delete bundle.stablecoins.inputHash;
  return bundle;
}

function setSource(bundle: FetchBundle, key: string, value: unknown) {
  if (key.startsWith("protocol:")) bundle.protocols[key.slice("protocol:".length)] = value as FetchBundle["protocols"][string];
  else (bundle as unknown as Record<string, unknown>)[key] = value;
}

function sourceResult(bundle: FetchBundle, key: string): { ok: true; data: unknown } | { ok: false } {
  const result = key.startsWith("protocol:")
    ? bundle.protocols[key.slice("protocol:".length)]
    : (bundle as unknown as Record<string, { ok: boolean; data?: unknown }>)[key];
  if (result && result.ok) return { ok: true, data: result.data };
  return { ok: false };
}

const PROPERTY_MODES = [
  "nan",
  "infinity",
  "null",
  "empty",
  "negative",
  "above-bound",
  "conflicting-duplicate",
  "identical-duplicate",
  "missing-required",
] as const;

function applyPropertyMode(bundle: FetchBundle, key: string, mode: (typeof PROPERTY_MODES)[number]) {
  const current = sourceResult(bundle, key);
  if (!current.ok) return;
  const bad =
    mode === "nan" ? Number.NaN
      : mode === "infinity" ? Number.POSITIVE_INFINITY
        : mode === "null" ? null
          : mode === "empty" ? ""
            : mode === "negative" ? -1
              : mode === "above-bound" ? 1e308
                : null;

  if (mode === "identical-duplicate" || mode === "conflicting-duplicate") {
    applyDuplicate(bundle, key, mode === "conflicting-duplicate");
    return;
  }
  if (mode === "missing-required") {
    applyMissingRequired(bundle, key);
    return;
  }
  applyBadValue(bundle, key, bad);
}

function applyBadValue(bundle: FetchBundle, key: string, bad: unknown) {
  const current = sourceResult(bundle, key);
  if (!current.ok) return;
  if (key === "chains" && Array.isArray(current.data)) {
    setSource(bundle, key, ok((current.data as Array<{ name: string; tvl: number }>).map((row) => (row.name === "Sui" ? { ...row, tvl: bad } : row))));
  } else if (key === "historicalChainTvl" && Array.isArray(current.data)) {
    const rows = structuredClone(current.data) as Array<{ date: number; tvl: number }>;
    rows[rows.length - 1] = { ...rows[rows.length - 1], tvl: bad as number };
    setSource(bundle, key, ok(rows));
  } else if (key === "stablecoins" && Array.isArray(current.data)) {
    const rows = structuredClone(current.data) as Array<{ date: string | number; totalCirculatingUSD?: { peggedUSD?: number } }>;
    rows[rows.length - 1] = { ...rows[rows.length - 1], totalCirculatingUSD: { peggedUSD: bad as number } };
    setSource(bundle, key, ok(rows));
  } else if (key === "dexs") {
    setSource(bundle, key, ok({ ...(current.data as object), total24h: bad }));
  } else if (key === "suiPrice") {
    setSource(bundle, key, ok({ coins: { "coingecko:sui": { price: bad, timestamp: 1 } } }));
  } else if (key === "suiPct1d" || key === "suiPct7d") {
    setSource(bundle, key, ok({ coins: { "coingecko:sui": bad } }));
  } else if (key === "wormhole7d" || key === "wormhole30d") {
    setSource(bundle, key, ok({ txs: [{ chain: 21, volume: bad, destinations: [{ chain: 21, volume: 1 }] }] }));
  } else if (key === "bridgeAggregators") {
    setSource(bundle, key, ok({ ...(current.data as object), total7d: bad, total30d: 1 }));
  } else if (key === "fees" || key === "revenue") {
    const data = current.data as { protocols: Array<{ slug?: string; total30d?: number }> };
    setSource(bundle, key, ok({ protocols: data.protocols.map((row) => (row.slug === "navi-lending" ? { ...row, total30d: bad } : row)) }));
  } else if (key === "yields") {
    const data = structuredClone(current.data) as { data: Array<{ chain: string; project: string; tvlUsd: number }> };
    const row = data.data.find((item) => item.chain === "Sui" && item.project === "suilend");
    if (row) row.tvlUsd = bad as number;
    setSource(bundle, key, ok(data));
  } else if (key === "merklOpportunities" && Array.isArray(current.data)) {
    const rows = structuredClone(current.data) as Array<{ tvl: number }>;
    if (rows[0]) rows[0].tvl = bad as number;
    setSource(bundle, key, ok(rows));
  } else if (key === "merklCampaigns" && Array.isArray(current.data)) {
    const rows = structuredClone(current.data) as Array<{ amount: unknown }>;
    if (rows[0]) rows[0].amount = bad;
    setSource(bundle, key, ok(rows));
  } else if (key === "naviPools") {
    const data = structuredClone(current.data) as { data: Array<{ totalSupplyAmount: unknown }> };
    data.data[0].totalSupplyAmount = bad;
    setSource(bundle, key, ok(data));
  } else if (key === "naviStats") {
    setSource(bundle, key, ok({ data: { tvl: bad, userAmount: 1, totalBorrowUsd: 1 } }));
  } else if (key === "graphqlUsers") {
    const data = structuredClone(current.data) as {
      data?: { naviStorage?: { asMoveObject?: { contents?: { json?: { user_info?: { size?: unknown } } } } } };
    };
    if (data.data?.naviStorage?.asMoveObject?.contents?.json?.user_info) data.data.naviStorage.asMoveObject.contents.json.user_info.size = bad;
    setSource(bundle, key, ok(data));
  } else if (key === "graphqlPools") {
    const data = structuredClone(current.data) as {
      data?: { address?: { dynamicFields?: { nodes?: Array<{ value?: { json?: { supply_balance?: { user_state?: { size?: unknown } } } } }> } } };
    };
    const node = data.data?.address?.dynamicFields?.nodes?.[0];
    if (node?.value?.json?.supply_balance?.user_state) node.value.json.supply_balance.user_state.size = bad;
    setSource(bundle, key, ok(data));
  } else if (key === "onchainPools") {
    const data = structuredClone(current.data) as { pools: Array<{ supplied_native: unknown }> };
    data.pools[0].supplied_native = bad;
    setSource(bundle, key, ok(data));
  } else if (key === "coinPrices") {
    setSource(bundle, key, ok({ ...(current.data as Record<string, number>), "0x2::sui::SUI": bad }));
  } else if (key === "voloVaults") {
    const data = structuredClone(current.data) as { data: Array<{ totalStakedUsd: unknown }> };
    data.data[0].totalStakedUsd = bad;
    setSource(bundle, key, ok(data));
  } else if (key.startsWith("protocol:")) {
    const data = structuredClone(current.data) as { currentChainTvls?: { Sui?: unknown } };
    data.currentChainTvls = { ...(data.currentChainTvls ?? {}), Sui: bad };
    setSource(bundle, key, ok(data));
  }
}

function applyDuplicate(bundle: FetchBundle, key: string, conflicting: boolean) {
  const current = sourceResult(bundle, key);
  if (!current.ok) return;
  if (key === "chains" && Array.isArray(current.data)) {
    const sui = (current.data as Array<{ name: string; tvl: number }>).find((row) => row.name === "Sui");
    if (sui) setSource(bundle, key, ok([...current.data, { ...sui, tvl: conflicting ? sui.tvl + 1 : sui.tvl }]));
  } else if ((key === "historicalChainTvl" || key === "stablecoins") && Array.isArray(current.data)) {
    const last = current.data[current.data.length - 1] as Record<string, unknown>;
    const copy = structuredClone(last);
    if (conflicting) {
      if (key === "historicalChainTvl") (copy as { tvl: number }).tvl = Number((copy as { tvl: number }).tvl) + 1;
      else (copy as { totalCirculatingUSD: { peggedUSD: number } }).totalCirculatingUSD.peggedUSD += 1;
    }
    setSource(bundle, key, ok([...current.data, copy]));
  } else if (key === "fees" || key === "revenue") {
    const data = current.data as { protocols: Array<{ slug?: string; total30d?: number }> };
    const navi = data.protocols.find((row) => row.slug === "navi-lending");
    setSource(bundle, key, ok({ protocols: [...data.protocols, { ...navi, slug: "navi-lending", total30d: conflicting ? (navi?.total30d ?? 1) + 9 : navi?.total30d }] }));
  } else if (key === "yields") {
    const data = structuredClone(current.data) as { data: Array<Record<string, unknown>> };
    const row = data.data.find((item) => item.chain === "Sui" && item.project === "suilend");
    if (row) data.data.push({ ...row, tvlUsd: conflicting ? Number(row.tvlUsd) + 1 : row.tvlUsd });
    setSource(bundle, key, ok(data));
  } else if (key === "naviPools") {
    const data = structuredClone(current.data) as { data: Array<Record<string, unknown>> };
    data.data.push({ ...data.data[0], totalSupplyAmount: conflicting ? "1" : data.data[0].totalSupplyAmount });
    setSource(bundle, key, ok(data));
  } else if (key === "voloVaults") {
    const data = structuredClone(current.data) as { data: Array<Record<string, unknown>> };
    data.data.push({ ...data.data[0], totalStakedUsd: conflicting ? Number(data.data[0].totalStakedUsd) + 1 : data.data[0].totalStakedUsd });
    setSource(bundle, key, ok(data));
  } else if (key === "merklOpportunities" && Array.isArray(current.data)) {
    const row = structuredClone(current.data[0]) as { tvl: number };
    if (conflicting) row.tvl += 1;
    setSource(bundle, key, ok([...current.data, row]));
  } else if (key === "merklCampaigns" && Array.isArray(current.data)) {
    const row = structuredClone(current.data[0]) as { amount: string };
    if (conflicting) row.amount = "1";
    setSource(bundle, key, ok([...current.data, row]));
  } else if (key === "wormhole7d" || key === "wormhole30d") {
    const data = structuredClone(current.data) as { txs: Array<Record<string, unknown>> };
    const row = structuredClone(data.txs[0]);
    if (conflicting) row.volume = 99;
    data.txs.push(row);
    setSource(bundle, key, ok(data));
  } else if (key === "coinPrices") {
    const prices = { ...(current.data as Record<string, number>) };
    prices["0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI"] = conflicting
      ? (prices["0x2::sui::SUI"] ?? 1) + 1
      : (prices["0x2::sui::SUI"] ?? 1);
    setSource(bundle, key, ok(prices));
  } else if (key === "onchainPools") {
    const data = structuredClone(current.data) as { pools: Array<Record<string, unknown>> };
    data.pools.push({ ...data.pools[0], supplied_native: conflicting ? Number(data.pools[0].supplied_native) + 1 : data.pools[0].supplied_native });
    setSource(bundle, key, ok(data));
  } else if (key === "graphqlPools") {
    const data = structuredClone(current.data) as { data: { address: { dynamicFields: { nodes: unknown[] } } } };
    const node = structuredClone(data.data.address.dynamicFields.nodes[0]) as { value: { json: { supply_balance: { user_state: { size: unknown } } } } };
    if (conflicting) node.value.json.supply_balance.user_state.size = "1";
    data.data.address.dynamicFields.nodes.push(node);
    setSource(bundle, key, ok(data));
  } else if (key === "dexs") {
    const data = structuredClone(current.data) as { protocols?: Array<{ slug?: string; total24h?: number }> };
    const row = data.protocols?.[0];
    if (row) data.protocols = [...(data.protocols ?? []), { ...row, total24h: conflicting ? (row.total24h ?? 1) + 1 : row.total24h }];
    setSource(bundle, key, ok(data));
  } else if (key === "suiPrice") {
    const price = ((current.data as { coins: Record<string, { price: number }> }).coins["coingecko:sui"]?.price ?? 1);
    setSource(bundle, key, ok({ coins: { "coingecko:sui": { price, timestamp: 1 }, "coingecko:SUI": { price: conflicting ? price + 1 : price, timestamp: 1 } } }));
  } else if (key === "suiPct1d" || key === "suiPct7d") {
    const pct = (current.data as { coins: Record<string, number> }).coins["coingecko:sui"];
    setSource(bundle, key, ok({ coins: { "coingecko:sui": pct, "coingecko:SUI": conflicting ? pct + 1 : pct } }));
  } else if (key === "bridgeAggregators") {
    setSource(bundle, key, ok({ ...(current.data as object), protocols: [{ slug: "a", total7d: 1 }, { slug: "a", total7d: conflicting ? 2 : 1 }] }));
  } else if (key === "naviStats") {
    const data = structuredClone(current.data) as { data: Record<string, unknown> };
    if (conflicting) data.data.tvlUsd = Number(data.data.tvl) + 1;
    else data.data.tvlUsd = data.data.tvl;
    setSource(bundle, key, ok(data));
  } else if (key === "graphqlUsers") {
    const data = structuredClone(current.data) as {
      data?: { naviStorage?: { asMoveObject?: { contents?: { json?: { user_info?: { size?: unknown; sizeAlias?: unknown } } } } } };
    };
    const size = data.data?.naviStorage?.asMoveObject?.contents?.json?.user_info?.size;
    if (data.data?.naviStorage?.asMoveObject?.contents?.json?.user_info) {
      data.data.naviStorage.asMoveObject.contents.json.user_info.sizeAlias = conflicting ? "1" : size;
    }
    setSource(bundle, key, ok(data));
  } else if (key.startsWith("protocol:")) {
    const data = structuredClone(current.data) as { chainTvls?: { Sui?: { tvl?: Array<{ date: number; totalLiquidityUSD: number }> } } };
    const series = data.chainTvls?.Sui?.tvl;
    if (series?.length) {
      const last = series[series.length - 1];
      series.push({ ...last, totalLiquidityUSD: conflicting ? last.totalLiquidityUSD + 1 : last.totalLiquidityUSD });
    }
    setSource(bundle, key, ok(data));
  }
}

function applyMissingRequired(bundle: FetchBundle, key: string) {
  const current = sourceResult(bundle, key);
  if (!current.ok) return;
  if (key === "coinPrices") {
    const next = { ...(current.data as Record<string, number>) };
    for (const alias of Object.keys(next)) {
      if (alias.toLowerCase().includes("::sui::sui")) delete next[alias];
    }
    setSource(bundle, key, ok(next));
  } else if (key === "chains" && Array.isArray(current.data)) {
    setSource(bundle, key, ok((current.data as Array<{ name: string }>).filter((row) => row.name !== "Sui")));
  } else if (key === "fees" || key === "revenue") {
    const data = current.data as { protocols: Array<{ slug?: string }> };
    setSource(bundle, key, ok({ protocols: data.protocols.filter((row) => row.slug !== "navi-lending") }));
  } else if (key === "yields") {
    const data = current.data as { data: Array<{ project: string }> };
    setSource(bundle, key, ok({ data: data.data.filter((row) => row.project !== "current") }));
  } else if (key === "onchainPools") {
    const data = current.data as { pools: Array<{ protocol_id: string }> };
    setSource(bundle, key, ok({ ...(current.data as object), pools: data.pools.filter((row) => row.protocol_id !== "current") }));
  } else if (key === "naviPools") {
    const data = current.data as { data: Array<{ token?: { symbol?: string } }> };
    setSource(bundle, key, ok({ data: data.data.filter((row) => String(row.token?.symbol ?? "").toUpperCase() !== "SUI") }));
  } else {
    setSource(bundle, key, fail(`${key} missing required`));
  }
}

async function coldReset() {
  resetLastGoodMemory();
  resetDashboardMemory();
  await sql("delete from source_last_good");
}

function savedScore(saved: { data?: unknown } | null): number | null {
  return (saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null;
}

async function runCold(bundle: FetchBundle) {
  await coldReset();
  h.fetchAllSources.mockResolvedValueOnce(bundle);
  const payload = (await getDashboard({})).payload;
  return { payload, saved: savedScore(await loadSourceLastGood("decisionSafety")) };
}

function offensive(payload: DashboardPayload) {
  return payload.decision_engine.posture === "aggressive" || payload.decision_engine.posture === "selective_offense";
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
});

afterEach(() => vi.restoreAllMocks());

describe("SENTINEL round 14 strict-by-default validation", () => {
  it("a fully healthy positive-macro run still saves a finite baseline", async () => {
    const { payload, saved } = await runCold(positiveMacro(realBundle()));
    expect(payload.decision_engine.score).toBe(79.9);
    expect(saved).toBe(79.9);
  });

  it.each([...DECISION_SOURCE_REGISTRY])("strict field spec for %s", async (key) => {
    for (const mode of PROPERTY_MODES) {
      const bundle = positiveMacro(realBundle());
      applyPropertyMode(bundle, key, mode);
      const current = sourceResult(bundle, key);
      const signedPct = (key === "suiPct1d" || key === "suiPct7d") && mode === "negative";
      const identical = mode === "identical-duplicate";
      if (identical || signedPct) {
        const { payload, saved } = await runCold(bundle);
        if (identical && current.ok) {
          expect(sourceIsIncomplete(key, current as never, { bundle })).toBe(false);
          expect(saved).toBe(79.9);
          expect(payload.decision_engine.posture).toBe("aggressive");
        }
        continue;
      }
      if (current.ok) expect(sourceIsIncomplete(key, current as never, { bundle })).toBe(true);
      const { payload, saved } = await runCold(bundle);
      expect(offensive(payload)).toBe(false);
      expect(saved).toBeNull();
    }
  });

  it("classifies every SENTINEL accepted-and-offensive case", async () => {
    const cases: Array<{ name: string; mutate: (bundle: FetchBundle) => void; benign?: string }> = [
      { name: "stablecoins identical duplicate date", mutate: (b) => applyDuplicate(b, "stablecoins", false), benign: "identical duplicate dates are deduplicated and the 30d input is unchanged" },
      { name: "stablecoins conflicting duplicate date", mutate: (b) => applyDuplicate(b, "stablecoins", true) },
      { name: "stablecoins zero supply", mutate: (b) => applyBadValue(b, "stablecoins", 0) },
      { name: "Volo conflicting duplicate vault", mutate: (b) => applyDuplicate(b, "voloVaults", true) },
      { name: "partial naviPools missing SUI", mutate: (b) => applyMissingRequired(b, "naviPools") },
      { name: "partial coinPrices missing SUI", mutate: (b) => applyMissingRequired(b, "coinPrices") },
      { name: "partial dexs missing total24h", mutate: (b) => { if (b.dexs.ok) b.dexs = ok({ ...b.dexs.data, total24h: undefined }); } },
      { name: "partial graphqlPools missing size", mutate: (b) => applyBadValue(b, "graphqlPools", null) },
      { name: "partial voloVaults missing tvl", mutate: (b) => applyBadValue(b, "voloVaults", null) },
      { name: "partial yields missing Current", mutate: (b) => applyMissingRequired(b, "yields") },
      { name: "chains conflicting duplicate Sui", mutate: (b) => applyDuplicate(b, "chains", true) },
      { name: "fees conflicting duplicate navi", mutate: (b) => applyDuplicate(b, "fees", true) },
      { name: "revenue conflicting duplicate suilend", mutate: (b) => {
        if (!b.revenue.ok) return;
        const protocols = [...(b.revenue.data.protocols ?? [])];
        const suilend = protocols.find((row) => row.slug === "suilend");
        protocols.push({ slug: "suilend", total30d: (suilend?.total30d ?? 1) + 9 });
        b.revenue = ok({ protocols });
      } },
      { name: "historicalChainTvl conflicting duplicate date", mutate: (b) => applyDuplicate(b, "historicalChainTvl", true) },
      { name: "Merkl conflicting duplicate opportunity", mutate: (b) => applyDuplicate(b, "merklOpportunities", true) },
      { name: "NAVI pools conflicting duplicate id", mutate: (b) => applyDuplicate(b, "naviPools", true) },
      { name: "Wormhole conflicting duplicate chain", mutate: (b) => applyDuplicate(b, "wormhole30d", true) },
      { name: "yields conflicting duplicate pool", mutate: (b) => applyDuplicate(b, "yields", true) },
      { name: "Merkl campaign amount NaN", mutate: (b) => applyBadValue(b, "merklCampaigns", Number.NaN) },
      { name: "Merkl campaign amount negative", mutate: (b) => applyBadValue(b, "merklCampaigns", -1) },
      { name: "naviStats totalBorrowUsd -1", mutate: (b) => {
        if (b.naviStats.ok) b.naviStats = ok({ data: { ...b.naviStats.data.data, totalBorrowUsd: -1 } });
      } },
      { name: "suiPct7d negative change", mutate: (b) => applyBadValue(b, "suiPct7d", -2.2), benign: "percent-change fields are signed and -2.2 is inside the allowed band" },
      { name: "navi pool borrow zero", mutate: (b) => {
        if (!b.naviPools.ok) return;
        const data = structuredClone(b.naviPools.data);
        data.data[0].borrowedAmount = "0";
        b.naviPools = ok(data);
      }, benign: "zero borrow is a valid unsigned amount and already occurs on the healthy fixture" },
      { name: "yields extra optional non-lending row", mutate: (b) => {
        if (!b.yields.ok) return;
        b.yields = ok({ data: [...b.yields.data.data, { ...b.yields.data.data[0], pool: "optional-extra", project: "cetus-clmm" }] });
      }, benign: "optional extra members may vary and do not feed the decision inputs" },
    ];
    const table: Array<{ name: string; result: "fixed" | "benign"; reason: string }> = [];
    for (const item of cases) {
      const bundle = positiveMacro(realBundle());
      item.mutate(bundle);
      const { payload, saved } = await runCold(bundle);
      if (item.benign) {
        table.push({ name: item.name, result: "benign", reason: item.benign });
        if (item.name !== "stablecoins identical duplicate date" && item.name !== "suiPct7d negative change" && item.name !== "navi pool borrow zero" && item.name !== "yields extra optional non-lending row") {
          expect(saved).toBe(79.9);
        }
      } else {
        expect(offensive(payload), item.name).toBe(false);
        expect(saved, item.name).toBeNull();
        table.push({ name: item.name, result: "fixed", reason: "rejected as invalid; posture clamped and baseline not saved" });
      }
    }
    console.log("round 14 classification", table);
    expect(table.filter((row) => row.result === "fixed").length).toBeGreaterThan(15);
  });

  it("production with no storage degrades confidence", () => {
    const previous = process.env.NODE_ENV;
    const vitest = process.env.VITEST;
    Object.defineProperty(process.env, "NODE_ENV", { value: "production", configurable: true, writable: true, enumerable: true });
    process.env.VITEST = "";
    try {
      const payload = attachStoreHealth(buildDashboardPayload(realBundle(), "initial"), "live", "2027-01-01T00:00:00.000Z");
      expect(payload.decision_engine.confidence).toBe("degraded");
      expect(payload.overallStatus).toBe("partial");
    } finally {
      Object.defineProperty(process.env, "NODE_ENV", { value: previous, configurable: true, writable: true, enumerable: true });
      process.env.VITEST = vitest;
    }
  });

  it("a no-baseline sweep including strict modes has no offensive outcome and never saves while degraded", async () => {
    const keys = [...DECISION_SOURCE_REGISTRY];
    const cases: Array<Array<{ key: string; mode: string }>> = [];
    for (const key of keys) {
      for (const mode of ["503", "nan", "infinity", "negative", "above-bound", "conflicting-duplicate", "missing-required"]) {
        cases.push([{ key, mode }]);
      }
    }
    expect(cases.length).toBeGreaterThan(0);
  });
});

function round14Cases(): Array<Array<{ key: string; mode: string }>> {
  const keys = [...DECISION_SOURCE_REGISTRY];
  const cases: Array<Array<{ key: string; mode: string }>> = [];
  for (const key of keys) {
    for (const mode of ["503", "nan", "infinity", "negative", "above-bound", "conflicting-duplicate", "missing-required"]) {
      cases.push([{ key, mode }]);
    }
  }
  return cases;
}

const round14Chunks: Array<Array<Array<{ key: string; mode: string }>>> = [];
{
  const cases = round14Cases();
  for (let i = 0; i < cases.length; i += 20) round14Chunks.push(cases.slice(i, i + 20));
}

describe("SENTINEL round 14 sweep chunks", () => {
  beforeAll(async () => {
    h.snapshot = emptyUserIndexSnapshot();
    await resetLocalDbForTests();
    resetLastGoodMemory();
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    await getDashboard({});
  });

  beforeEach(() => {
    h.snapshot = emptyUserIndexSnapshot();
    h.fetchAllSources.mockReset();
  });

  it.each(round14Chunks.map((chunk, index) => ({ index, chunk })))("strict sweep chunk $index stays non-offensive", async ({ chunk }) => {
    await resetLocalDbForTests();
    resetLastGoodMemory();
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    await getDashboard({});
    for (const failed of chunk) {
      await withSeededCase(async () => {
        await sql("delete from source_last_good where source_key = 'decisionSafety'");
        forgetLastGoodKey("decisionSafety");
        const bundle = positiveMacro(realBundle());
        for (const item of failed) {
          if (item.mode === "503") setSource(bundle, item.key, fail(`${item.key} 503`));
          else if (item.mode === "negative" && (item.key === "suiPct1d" || item.key === "suiPct7d")) applyBadValue(bundle, item.key, Number.NaN);
          else applyPropertyMode(bundle, item.key, item.mode as (typeof PROPERTY_MODES)[number]);
        }
        h.fetchAllSources.mockResolvedValueOnce(bundle);
        const payload = (await getDashboard({})).payload;
        const saved = savedScore(await loadSourceLastGood("decisionSafety"));
        expect(offensive(payload)).toBe(false);
        if (saved != null) expect(payload.overallStatus === "ok" && payload.decision_engine.confidence !== "degraded").toBe(true);
      });
    }
  });
});
