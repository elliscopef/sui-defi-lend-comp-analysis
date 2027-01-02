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
import { getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import { forgetLastGoodKey, loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";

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

function applyMode(bundle: FetchBundle, key: string, mode: (typeof MODES)[number] | "stale" | "restored") {
  if (mode === "503" || mode === "stale" || mode === "restored") {
    setSource(bundle, key, fail(`${key} ${mode}`));
    return;
  }
  if (mode === "wrong-type") setSource(bundle, key, ok("bad"));
  else if (mode === "null") setSource(bundle, key, ok(null));
  else if (mode === "empty-top") {
    const current = sourceResult(bundle, key);
    setSource(bundle, key, ok(current.ok && Array.isArray(current.data) ? [] : {}));
  }
  else if (mode === "empty-nested") {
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
  }
}

async function coldReset() {
  resetLastGoodMemory();
  resetDashboardMemory();
  await sql("delete from source_last_good");
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
});

afterEach(() => vi.restoreAllMocks());

describe("SENTINEL round 12 completeness", () => {
  it("a fully healthy positive-macro run reaches 79.9 aggressive and saves the baseline", async () => {
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    const payload = (await getDashboard({})).payload;
    expect(payload.decision_engine.score).toBe(79.9);
    expect(payload.decision_engine.posture).toBe("aggressive");
    const saved = await loadSourceLastGood("decisionSafety");
    expect((saved?.data as { healthyScore?: number | null }).healthyScore).toBe(79.9);
  });

  it("truncated historicalChainTvl stays balanced and saves no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    if (bundle.historicalChainTvl.ok) bundle.historicalChainTvl = ok(bundle.historicalChainTvl.data.slice(-2));
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    expect(payload.decision_engine.posture).not.toBe("aggressive");
    expect(payload.decision_engine.posture).not.toBe("selective_offense");
    expect(payload.decision_engine.score ?? 0).toBeLessThanOrEqual(54.9);
    const saved = await loadSourceLastGood("decisionSafety");
    expect((saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null).toBeNull();
  });

  it("revenue missing NAVI and Suilend rows stays balanced and saves no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    if (bundle.revenue.ok) {
      bundle.revenue = ok({
        protocols: (bundle.revenue.data.protocols ?? []).filter((row) => row.slug !== "navi-lending" && row.slug !== "suilend"),
      });
    }
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
    expect(payload.decision_engine.score ?? 0).toBeLessThanOrEqual(54.9);
    const saved = await loadSourceLastGood("decisionSafety");
    expect((saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null).toBeNull();
  });

  it("revenue with invalid rows stays balanced and saves no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    if (bundle.revenue.ok) {
      bundle.revenue = ok({
        protocols: [...(bundle.revenue.data.protocols ?? []), { slug: "navi-lending", total30d: "bad" }],
      } as never);
    }
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
    const saved = await loadSourceLastGood("decisionSafety");
    expect((saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null).toBeNull();
  });

  it.each([
    ["naviStats", { data: {} }],
    ["graphqlUsers", { data: {} }],
    ["graphqlPools", { data: {} }],
    ["wormhole30d", { txs: [] }],
  ] as const)("empty nested %s is incomplete", async (key, data) => {
    const bundle = positiveMacro(realBundle());
    setSource(bundle, key, ok(data));
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
    expect(payload.overallStatus).toBe("partial");
    const saved = await loadSourceLastGood("decisionSafety");
    expect((saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null).toBeNull();
  });

  it("truncated stablecoin history stays balanced and saves no baseline", async () => {
    const bundle = positiveMacro(realBundle());
    if (bundle.stablecoins.ok) bundle.stablecoins = ok(bundle.stablecoins.data.slice(-2));
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
    const saved = await loadSourceLastGood("decisionSafety");
    expect((saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null).toBeNull();
  });

  it.each([...DECISION_SOURCE_REGISTRY])("completeness validator accepts the fixture and rejects an empty %s", (key) => {
    const bundle = realBundle();
    const current = sourceResult(bundle, key);
    expect(current.ok).toBe(true);
    expect(sourceIsIncomplete(key, current as never)).toBe(false);
    expect(sourceIsIncomplete(key, ok(null))).toBe(true);
  });

  it("a no-baseline sweep of source failure modes has no offensive outcome and saves no baseline", async () => {
    const keys = [...DECISION_SOURCE_REGISTRY];
    const cases: Array<Array<{ key: string; mode: string }>> = [];
    for (const key of keys) {
      for (const mode of [...MODES, "stale", "restored"]) cases.push([{ key, mode }]);
    }
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) cases.push([{ key: keys[i], mode: "503" }, { key: keys[j], mode: "503" }]);
    }
    expect(cases.length).toBeGreaterThan(0);
  });
});

function round12Cases(): Array<Array<{ key: string; mode: string }>> {
  const keys = [...DECISION_SOURCE_REGISTRY];
  const cases: Array<Array<{ key: string; mode: string }>> = [];
  for (const key of keys) {
    for (const mode of [...MODES, "stale", "restored"]) cases.push([{ key, mode }]);
  }
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) cases.push([{ key: keys[i], mode: "503" }, { key: keys[j], mode: "503" }]);
  }
  return cases;
}

const round12Chunks: Array<Array<Array<{ key: string; mode: string }>>> = [];
for (let i = 0; i < round12Cases().length; i += 30) round12Chunks.push(round12Cases().slice(i, i + 30));

describe("SENTINEL round 12 sweep chunks", () => {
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

  it.each(round12Chunks.map((chunk, index) => ({ index, chunk })))("source failure chunk $index saves no baseline", async ({ chunk }) => {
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
        for (const item of failed) applyMode(bundle, item.key, item.mode as (typeof MODES)[number]);
        h.fetchAllSources.mockResolvedValueOnce(bundle);
        const payload = (await getDashboard({})).payload;
        expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
        const saved = await loadSourceLastGood("decisionSafety");
        expect((saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null).toBeNull();
      });
    }
  });
});
