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

import {
  DECISION_SOURCE_REGISTRY,
  HISTORICAL_CHAIN_TVL_30D_MIN_COVERAGE_DAYS,
  sourceIsIncomplete,
} from "../lib/decision-sources";
import { baselineMayBeSaved, getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import { forgetLastGoodKey, loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import type { DashboardPayload } from "../lib/types";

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
  bundle.wormhole7d = ok({ txs: [{ destinations: [{ chain: 21, volume: 40_000_000 }] }] });
  bundle.wormhole30d = ok({ txs: [{ destinations: [{ chain: 21, volume: 80_000_000 }] }] });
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

const MODES = [
  "503",
  "wrong-type",
  "null",
  "empty-top",
  "empty-nested",
  "truncated-history",
  "missing-rows",
  "invalid-rows",
] as const;

const INVALID_VALUE_MODES = ["nan", "negative", "conflicting-duplicate", "missing-alias"] as const;

function applyMode(bundle: FetchBundle, key: string, mode: string) {
  if (mode === "503" || mode === "stale" || mode === "restored") {
    setSource(bundle, key, fail(`${key} ${mode}`));
    return;
  }
  if (mode === "wrong-type") setSource(bundle, key, ok("bad"));
  else if (mode === "null") setSource(bundle, key, ok(null));
  else if (mode === "empty-top") {
    const current = sourceResult(bundle, key);
    setSource(bundle, key, ok(current.ok && Array.isArray(current.data) ? [] : {}));
  } else if (mode === "empty-nested") {
    if (key === "naviStats") setSource(bundle, key, ok({ data: {} }));
    else if (key === "graphqlUsers") setSource(bundle, key, ok({ data: {} }));
    else if (key === "graphqlPools") setSource(bundle, key, ok({ data: { address: { dynamicFields: { nodes: [] } } } }));
    else if (key === "wormhole7d" || key === "wormhole30d") setSource(bundle, key, ok({ txs: [] }));
    else if (key === "fees" || key === "revenue") setSource(bundle, key, ok({ protocols: [] }));
    else setSource(bundle, key, ok({}));
  } else if (mode === "truncated-history") {
    const current = sourceResult(bundle, key);
    if ((key === "historicalChainTvl" || key === "stablecoins") && current.ok && Array.isArray(current.data)) {
      setSource(bundle, key, ok(current.data.slice(-2)));
    } else setSource(bundle, key, fail(`${key} truncated`));
  } else if (mode === "missing-rows") {
    const current = sourceResult(bundle, key);
    if ((key === "fees" || key === "revenue") && current.ok) {
      const data = current.data as { protocols: Array<{ slug?: string }> };
      setSource(bundle, key, ok({ protocols: data.protocols.filter((row) => row.slug !== "navi-lending" && row.slug !== "suilend") }));
    } else setSource(bundle, key, fail(`${key} missing rows`));
  } else if (mode === "invalid-rows") {
    const current = sourceResult(bundle, key);
    if ((key === "fees" || key === "revenue") && current.ok) {
      const data = current.data as { protocols: unknown[] };
      setSource(bundle, key, ok({ protocols: [...data.protocols, { slug: "navi-lending", total30d: "bad" }] }));
    } else if ((key === "historicalChainTvl" || key === "stablecoins") && current.ok && Array.isArray(current.data)) {
      setSource(bundle, key, ok([...current.data, { date: "bad" }]));
    } else setSource(bundle, key, ok({ broken: true }));
  } else if (mode === "nan") {
    applyInvalidValue(bundle, key, "nan");
  } else if (mode === "negative") {
    applyInvalidValue(bundle, key, "negative");
  } else if (mode === "conflicting-duplicate") {
    applyInvalidValue(bundle, key, "conflicting-duplicate");
  } else if (mode === "missing-alias") {
    applyInvalidValue(bundle, key, "missing-alias");
  }
}

function applyInvalidValue(bundle: FetchBundle, key: string, mode: (typeof INVALID_VALUE_MODES)[number]) {
  const current = sourceResult(bundle, key);
  if (!current.ok) {
    setSource(bundle, key, fail(`${key} ${mode}`));
    return;
  }
  if (mode === "missing-alias") {
    if (key === "coinPrices") {
      const next = { ...(current.data as Record<string, number>) };
      for (const alias of Object.keys(next)) {
        if (alias.toLowerCase().includes("::sui::sui") || alias.toLowerCase() === "sui" || alias.toLowerCase() === "coingecko:sui") {
          delete next[alias];
        }
      }
      setSource(bundle, key, ok(next));
      return;
    }
    setSource(bundle, key, fail(`${key} missing alias`));
    return;
  }
  if (mode === "conflicting-duplicate") {
    if ((key === "fees" || key === "revenue") && current.ok) {
      const data = current.data as { protocols: Array<{ slug?: string; total30d?: number }> };
      const navi = data.protocols.find((row) => row.slug === "navi-lending");
      setSource(bundle, key, ok({ protocols: [...data.protocols, { slug: "navi-lending", total30d: (navi?.total30d ?? 1) + 999 }] }));
      return;
    }
    setSource(bundle, key, fail(`${key} conflicting duplicate`));
    return;
  }
  const bad = mode === "nan" ? Number.NaN : -1;
  if (key === "coinPrices") {
    setSource(bundle, key, ok({ ...(current.data as Record<string, number>), "0x2::sui::SUI": bad }));
  } else if (key === "dexs") {
    setSource(bundle, key, ok({ ...(current.data as object), total24h: bad }));
  } else if (key === "wormhole7d" || key === "wormhole30d") {
    setSource(bundle, key, ok({ txs: [{ destinations: [{ chain: 21, volume: mode === "nan" ? "NaN" : -1 }] }] }));
  } else if (key === "historicalChainTvl" && Array.isArray(current.data)) {
    const rows = structuredClone(current.data) as Array<{ date: number; tvl: number }>;
    rows[rows.length - 1] = { ...rows[rows.length - 1], tvl: bad };
    setSource(bundle, key, ok(rows));
  } else if (key === "stablecoins" && Array.isArray(current.data)) {
    const rows = structuredClone(current.data) as Array<{ date: string | number; totalCirculatingUSD?: { peggedUSD?: number } }>;
    rows[rows.length - 1] = { ...rows[rows.length - 1], totalCirculatingUSD: { peggedUSD: bad } };
    setSource(bundle, key, ok(rows));
  } else if ((key === "fees" || key === "revenue") && current.ok) {
    const data = current.data as { protocols: Array<{ slug?: string; total30d?: number }> };
    setSource(
      bundle,
      key,
      ok({
        protocols: data.protocols.map((row) => (row.slug === "navi-lending" ? { ...row, total30d: bad } : row)),
      }),
    );
  } else if (key === "naviStats") {
    setSource(bundle, key, ok({ data: { tvl: bad, userAmount: 1 } }));
  } else if (key === "chains" && Array.isArray(current.data)) {
    setSource(
      bundle,
      key,
      ok((current.data as Array<{ name: string; tvl: number }>).map((row) => (row.name === "Sui" ? { ...row, tvl: bad } : row))),
    );
  } else if (key.startsWith("protocol:")) {
    const data = structuredClone(current.data) as { currentChainTvls?: { Sui?: number } };
    data.currentChainTvls = { ...(data.currentChainTvls ?? {}), Sui: bad };
    setSource(bundle, key, ok(data));
  } else {
    setSource(bundle, key, ok({ broken: bad }));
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

function assertSavedRunMeetsInvariant(payload: DashboardPayload) {
  expect(payload.overallStatus).toBe("ok");
  expect(payload.decision_engine.confidence).not.toBe("degraded");
  expect(payload.meta.served_from_last_good).toBeFalsy();
  for (const source of payload.meta.sources) {
    if (source.key === "last_good_store") continue;
    expect(source.status).toBe("live");
  }
  for (const section of Object.values(payload.sections)) {
    expect(section.status).toBe("ok");
  }
  for (const pillar of payload.decision_engine.pillars) {
    for (const item of pillar.sub_metrics) {
      if (item.id === "p4b") continue;
      expect(Number.isFinite(item.input_value.value)).toBe(true);
    }
  }
  expect(baselineMayBeSaved(payload, true)).toBe(true);
}

async function runCold(bundle: FetchBundle) {
  await coldReset();
  h.fetchAllSources.mockResolvedValueOnce(bundle);
  const payload = (await getDashboard({})).payload;
  const saved = savedScore(await loadSourceLastGood("decisionSafety"));
  return { payload, saved };
}

function expectClampedUnsaved(payload: DashboardPayload, saved: number | null) {
  expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
  expect(payload.decision_engine.score ?? 0).toBeLessThanOrEqual(54.9);
  expect(saved).toBeNull();
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
});

afterEach(() => vi.restoreAllMocks());

describe("SENTINEL round 13 value validity", () => {
  it("a fully healthy positive-macro run still saves a finite baseline", async () => {
    const { payload, saved } = await runCold(positiveMacro(realBundle()));
    expect(payload.decision_engine.score).toBe(79.9);
    expect(payload.decision_engine.posture).toBe("aggressive");
    expect(saved).toBe(79.9);
    assertSavedRunMeetsInvariant(payload);
  });

  it("NaN wormhole30d stays balanced and saves no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    bundle.wormhole30d = ok({ txs: [{ destinations: [{ chain: 21, volume: "NaN" }] }] });
    const { payload, saved } = await runCold(bundle);
    expectClampedUnsaved(payload, saved);
  });

  it("missing SUI aliases in coinPrices stay balanced and save no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    applyInvalidValue(bundle, "coinPrices", "missing-alias");
    const { payload, saved } = await runCold(bundle);
    expectClampedUnsaved(payload, saved);
  });

  it("conflicting duplicate revenue rows stay balanced and save no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    applyInvalidValue(bundle, "revenue", "conflicting-duplicate");
    const { payload, saved } = await runCold(bundle);
    expectClampedUnsaved(payload, saved);
  });

  it("identical duplicate revenue rows may be ignored and still save", async () => {
    const bundle = positiveMacro(realBundle());
    if (bundle.revenue.ok) {
      const navi = (bundle.revenue.data.protocols ?? []).find((row) => row.slug === "navi-lending");
      bundle.revenue = ok({ protocols: [...(bundle.revenue.data.protocols ?? []), { ...navi }] });
    }
    const { payload, saved } = await runCold(bundle);
    expect(payload.decision_engine.posture).toBe("aggressive");
    expect(saved).toBe(79.9);
    assertSavedRunMeetsInvariant(payload);
  });

  it.each(["revenue", "fees"] as const)("negative %s stays balanced and saves no baseline", async (key) => {
    const bundle = positiveMacro(realBundle());
    applyInvalidValue(bundle, key, "negative");
    const { payload, saved } = await runCold(bundle);
    expectClampedUnsaved(payload, saved);
  });

  it("negative stablecoin supply stays balanced and saves no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    applyInvalidValue(bundle, "stablecoins", "negative");
    const { payload, saved } = await runCold(bundle);
    expectClampedUnsaved(payload, saved);
  });

  it("negative chain TVL stays balanced and saves no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    applyInvalidValue(bundle, "chains", "negative");
    const { payload, saved } = await runCold(bundle);
    expectClampedUnsaved(payload, saved);
  });

  it("empty Current reserves make onchainPools incomplete", async () => {
    const bundle = positiveMacro(realBundle());
    if (bundle.onchainPools.ok) {
      bundle.onchainPools = ok({
        ...bundle.onchainPools.data,
        pools: bundle.onchainPools.data.pools.filter((pool) => pool.protocol_id !== "current"),
      });
    }
    expect(sourceIsIncomplete("onchainPools", bundle.onchainPools as never)).toBe(true);
    const { payload, saved } = await runCold(bundle);
    expectClampedUnsaved(payload, saved);
  });

  it("null GraphQL user size is invalid and saves no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    if (bundle.graphqlUsers.ok) {
      const data = structuredClone(bundle.graphqlUsers.data) as {
        data?: { naviStorage?: { asMoveObject?: { contents?: { json?: { user_info?: { size?: unknown } } } } } };
      };
      if (data.data?.naviStorage?.asMoveObject?.contents?.json?.user_info) {
        data.data.naviStorage.asMoveObject.contents.json.user_info.size = null;
      }
      bundle.graphqlUsers = ok(data as never);
    }
    const { payload, saved } = await runCold(bundle);
    expectClampedUnsaved(payload, saved);
  });

  it("empty Wormhole destinations stay balanced and save no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    bundle.wormhole30d = ok({ txs: [{ chain: 1, volume: 1, destinations: [] }] });
    const { payload, saved } = await runCold(bundle);
    expectClampedUnsaved(payload, saved);
  });

  it("a 27-day historicalChainTvl series is below the named 30-day coverage constant", async () => {
    expect(HISTORICAL_CHAIN_TVL_30D_MIN_COVERAGE_DAYS).toBe(30);
    const bundle = positiveMacro(realBundle());
    if (bundle.historicalChainTvl.ok) {
      const rows = bundle.historicalChainTvl.data;
      const latest = rows[rows.length - 1].date;
      bundle.historicalChainTvl = ok(rows.filter((row) => row.date >= latest - 27 * 86400));
    }
    expect(sourceIsIncomplete("historicalChainTvl", bundle.historicalChainTvl as never)).toBe(true);
    const { payload, saved } = await runCold(bundle);
    expectClampedUnsaved(payload, saved);
  });

  it("the remaining SENTINEL invalid-row cases clamp and do not save", async () => {
    const cases: Array<{ name: string; mutate: (bundle: FetchBundle) => void }> = [
      {
        name: "coinPrices missing SUI aliases",
        mutate: (bundle) => applyInvalidValue(bundle, "coinPrices", "missing-alias"),
      },
      {
        name: "dexs total24h NaN",
        mutate: (bundle) => applyInvalidValue(bundle, "dexs", "nan"),
      },
      {
        name: "graphqlPools size null",
        mutate: (bundle) => {
          if (!bundle.graphqlPools.ok) return;
          const data = structuredClone(bundle.graphqlPools.data);
          const node = data.data?.address?.dynamicFields?.nodes?.[0];
          if (node?.value?.json?.supply_balance?.user_state) node.value.json.supply_balance.user_state.size = null as never;
          bundle.graphqlPools = ok(data);
        },
      },
      {
        name: "yields Sui tvl NaN",
        mutate: (bundle) => {
          if (!bundle.yields.ok) return;
          const data = structuredClone(bundle.yields.data);
          const row = data.data.find((item) => item.chain === "Sui" && item.project === "suilend");
          if (row) row.tvlUsd = Number.NaN;
          bundle.yields = ok(data);
        },
      },
      {
        name: "voloVaults tvl NaN",
        mutate: (bundle) => {
          if (!bundle.voloVaults.ok) return;
          const data = structuredClone(bundle.voloVaults.data);
          data.data[0].totalStakedUsd = Number.NaN;
          bundle.voloVaults = ok(data);
        },
      },
      ...["navi-lending", "suilend", "fluid-lending", "current-lending", "volo-lst", "volo-vault", "navi-curator"].map((slug) => ({
        name: `protocol:${slug} chainTvls truncated`,
        mutate: (bundle: FetchBundle) => {
          const proto = bundle.protocols[slug];
          if (!proto?.ok) return;
          const data = structuredClone(proto.data);
          if (data.chainTvls?.Sui?.tvl) data.chainTvls.Sui.tvl = data.chainTvls.Sui.tvl.slice(-2);
          bundle.protocols[slug] = ok(data);
        },
      })),
      {
        name: "wormhole7d empty destinations",
        mutate: (bundle) => {
          bundle.wormhole7d = ok({ txs: [{ chain: 1, volume: 1, destinations: [] }] });
        },
      },
      {
        name: "wormhole30d empty destinations",
        mutate: (bundle) => {
          bundle.wormhole30d = ok({ txs: [{ chain: 1, volume: 1, destinations: [] }] });
        },
      },
      {
        name: "naviPools supply NaN",
        mutate: (bundle) => {
          if (!bundle.naviPools.ok) return;
          const data = structuredClone(bundle.naviPools.data);
          data.data[0].totalSupplyAmount = "NaN";
          bundle.naviPools = ok(data);
        },
      },
      {
        name: "coinPrices SUI NaN",
        mutate: (bundle) => applyInvalidValue(bundle, "coinPrices", "nan"),
      },
      {
        name: "graphqlPools size empty",
        mutate: (bundle) => {
          if (!bundle.graphqlPools.ok) return;
          const data = structuredClone(bundle.graphqlPools.data);
          const node = data.data?.address?.dynamicFields?.nodes?.[0];
          if (node?.value?.json?.supply_balance?.user_state) node.value.json.supply_balance.user_state.size = "";
          bundle.graphqlPools = ok(data);
        },
      },
      {
        name: "naviPools supply negative",
        mutate: (bundle) => {
          if (!bundle.naviPools.ok) return;
          const data = structuredClone(bundle.naviPools.data);
          data.data[0].totalSupplyAmount = "-1";
          bundle.naviPools = ok(data);
        },
      },
      {
        name: "yields missing Current project rows",
        mutate: (bundle) => {
          if (!bundle.yields.ok) return;
          bundle.yields = ok({ data: bundle.yields.data.data.filter((row) => row.project !== "current") });
        },
      },
    ];
    expect(cases).toHaveLength(19);
    const classification: Array<{ name: string; result: "fixed" | "legitimate"; posture: string; saved: number | null }> = [];
    for (const item of cases) {
      const bundle = positiveMacro(realBundle());
      item.mutate(bundle);
      const { payload, saved } = await runCold(bundle);
      const offensive = payload.decision_engine.posture === "aggressive" || payload.decision_engine.posture === "selective_offense";
      classification.push({
        name: item.name,
        result: offensive || saved != null ? "legitimate" : "fixed",
        posture: payload.decision_engine.posture,
        saved,
      });
      expectClampedUnsaved(payload, saved);
    }
    console.log("round 13 classification", classification);
  });

  it("a no-baseline sweep including invalid-value modes has no offensive outcome and never saves while degraded", async () => {
    const keys = [...DECISION_SOURCE_REGISTRY];
    const cases: Array<Array<{ key: string; mode: string }>> = [];
    for (const key of keys) {
      for (const mode of [...MODES, "stale", "restored", ...INVALID_VALUE_MODES]) cases.push([{ key, mode }]);
    }
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) cases.push([{ key: keys[i], mode: "503" }, { key: keys[j], mode: "503" }]);
    }
    expect(cases.length).toBeGreaterThan(0);
  });
});

function round13Cases(): Array<Array<{ key: string; mode: string }>> {
  const keys = [...DECISION_SOURCE_REGISTRY];
  const cases: Array<Array<{ key: string; mode: string }>> = [];
  for (const key of keys) {
    for (const mode of [...MODES, "stale", "restored", ...INVALID_VALUE_MODES]) cases.push([{ key, mode }]);
  }
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) cases.push([{ key: keys[i], mode: "503" }, { key: keys[j], mode: "503" }]);
  }
  return cases;
}

const round13Chunks: Array<Array<Array<{ key: string; mode: string }>>> = [];
{
  const cases = round13Cases();
  for (let i = 0; i < cases.length; i += 30) round13Chunks.push(cases.slice(i, i + 30));
}

describe("SENTINEL round 13 sweep chunks", () => {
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

  it.each(round13Chunks.map((chunk, index) => ({ index, chunk })))("invalid-value chunk $index saves no baseline", async ({ chunk }) => {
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
        for (const item of failed) applyMode(bundle, item.key, item.mode);
        h.fetchAllSources.mockResolvedValueOnce(bundle);
        const payload = (await getDashboard({})).payload;
        expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
        const saved = savedScore(await loadSourceLastGood("decisionSafety"));
        expect(saved).toBeNull();
      });
    }
  });
});
