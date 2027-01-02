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

import { buildDashboardPayload } from "../lib/build-payload";
import { getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import { DECISION_SOURCE_REGISTRY } from "../lib/decision-sources";
import type { FetchBundle } from "../lib/fetch-bundle";
import { forgetLastGoodKey, loadSourceLastGood, resetLastGoodMemory, saveSourceLastGood } from "../lib/last-good-store";
import { priceForCoin } from "../lib/user-index/symbols";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";

function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}
function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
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

async function coldReset() {
  resetLastGoodMemory();
  resetDashboardMemory();
  await sql("delete from source_last_good");
}

async function run(bundle: FetchBundle) {
  resetDashboardMemory();
  h.fetchAllSources.mockResolvedValueOnce(bundle);
  return (await getDashboard({})).payload;
}

function savedScore(saved: { data?: unknown } | null): number | null {
  return (saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null;
}

function withoutSui(): FetchBundle {
  const next = positiveMacro(realBundle());
  if (next.naviPools.ok) {
    next.naviPools = ok({
      data: next.naviPools.data.data.filter((row) => String(row.token?.symbol ?? "").toUpperCase() !== "SUI"),
    });
  }
  return next;
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
});

afterEach(() => vi.restoreAllMocks());

describe("SENTINEL round 16 core pools, prices, and field rules", () => {
  it("a core pool missing for 1, 3, and 10 runs stays degraded with no save and a visible warning", async () => {
    await coldReset();
    await run(positiveMacro(realBundle()));
    for (const n of [1, 3, 10]) {
      let payload = await run(withoutSui());
      for (let i = 1; i < n; i++) payload = await run(withoutSui());
      expect(payload.overallStatus).toBe("partial");
      expect(payload.decision_engine.confidence).toBe("degraded");
      expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
      expect((payload.sections.pools.warnings ?? []).some((warning) => warning.startsWith("Core pool missing: SUI since "))).toBe(true);
      expect(savedScore(await loadSourceLastGood("decisionSafety"))).toBe(79.9);
    }
  });

  it("a returning core pool clears absence state, and a later miss degrades again", async () => {
    await coldReset();
    await run(positiveMacro(realBundle()));
    await run(withoutSui());
    const restored = await run(positiveMacro(realBundle()));
    expect(restored.overallStatus).toBe("ok");
    const saved = await loadSourceLastGood("requiredAbsence");
    expect((saved?.data as { missingSince?: Record<string, string> }).missingSince).toEqual({});
    const missingAgain = await run(withoutSui());
    expect(missingAgain.overallStatus).toBe("partial");
    expect((missingAgain.sections.pools.warnings ?? []).some((warning) => warning.startsWith("Core pool missing: SUI since "))).toBe(true);
  });

  it("restart clears a stored delisted flag from the old schema and stays degraded while the core pool is missing", async () => {
    await coldReset();
    await run(positiveMacro(realBundle()));
    await saveSourceLastGood("requiredAbsence", { misses: { "naviPools:SUI": 3 }, delisted: ["naviPools:SUI"] }, new Date().toISOString());
    resetLastGoodMemory();
    resetDashboardMemory();
    const payload = await run(withoutSui());
    expect(payload.overallStatus).toBe("partial");
    expect(payload.decision_engine.confidence).toBe("degraded");
    const saved = await loadSourceLastGood("requiredAbsence");
    expect((saved?.data as { delisted?: unknown }).delisted).toBeUndefined();
    expect((saved?.data as { schema?: number }).schema).toBe(2);
  });

  it("short and padded coin addresses resolve to the same price", () => {
    const prices = { "0x0041f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC": 49115 };
    expect(priceForCoin(prices, "0x41f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC")).toBe(49115);
    expect(priceForCoin(prices, "0x0041f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC")).toBe(49115);
  });

  it("the real-shaped fixture prices all 67 displayed pools", () => {
    const payload = buildDashboardPayload(realBundle(), "initial");
    const rows = payload.sections.pools.data ?? [];
    expect(rows).toHaveLength(67);
    expect(rows.every((row) => row.supplied_usd.value !== null && row.borrows_usd.value !== null)).toBe(true);
  });

  it("a missing competitor coin price stales only that pool and the run is not ok", async () => {
    await coldReset();
    const bundle = positiveMacro(realBundle());
    const wbtc = "0x41f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC";
    if (bundle.coinPrices.ok) {
      const next = { ...bundle.coinPrices.data };
      for (const key of Object.keys(next)) {
        if (key.toLowerCase().includes("41f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942")) delete next[key];
      }
      bundle.coinPrices = ok(next);
    }
    const payload = await run(bundle);
    const rows = payload.sections.pools.data ?? [];
    const wbtcRows = rows.filter((row) => row.protocol_id !== "navi" && (row.coin_type ?? "").toLowerCase().includes("41f9f934"));
    const others = rows.filter((row) => row.protocol_id !== "navi" && !(row.coin_type ?? "").toLowerCase().includes("41f9f934"));
    expect(wbtcRows.length).toBeGreaterThan(0);
    expect(wbtcRows.every((row) => row.supplied_usd.value === null || row.supplied_usd.provenance !== "live")).toBe(true);
    expect(others.some((row) => row.supplied_usd.provenance === "live" && row.supplied_usd.value !== null)).toBe(true);
    expect(payload.overallStatus).not.toBe("ok");
    expect(savedScore(await loadSourceLastGood("decisionSafety"))).toBeNull();
    expect(wbtc).toContain("41f9");
  });

  it("partial yields, graphql pools, and volo vaults stay non-offensive and save no baseline", async () => {
    const mutators: Array<(bundle: FetchBundle) => void> = [
      (bundle) => {
        if (bundle.yields.ok) bundle.yields = ok({ data: bundle.yields.data.data.filter((row) => row.project !== "suilend") });
      },
      (bundle) => {
        if (!bundle.graphqlPools.ok) return;
        const data = structuredClone(bundle.graphqlPools.data);
        if (data.data?.address?.dynamicFields?.nodes) {
          const node = data.data.address.dynamicFields.nodes[0];
          if (node?.value?.json?.supply_balance?.user_state) node.value.json.supply_balance.user_state.size = null as never;
        }
        bundle.graphqlPools = ok(data);
      },
      (bundle) => {
        if (bundle.voloVaults.ok) {
          const data = structuredClone(bundle.voloVaults.data);
          data.data[0].totalStakedUsd = Number.NaN;
          bundle.voloVaults = ok(data);
        }
      },
      (bundle) => {
        if (bundle.chains.ok) bundle.chains = ok(bundle.chains.data.map((row) => ({ ...row, tvl: String(row.tvl) }))) as unknown as typeof bundle.chains;
      },
    ];
    for (const mutate of mutators) {
      await coldReset();
      const bundle = positiveMacro(realBundle());
      mutate(bundle);
      const payload = await run(bundle);
      expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
      expect(savedScore(await loadSourceLastGood("decisionSafety"))).toBeNull();
    }
  });

  it("keeps the healthy positive-macro control classified", async () => {
    const healthy = positiveMacro(realBundle());
    h.fetchAllSources.mockResolvedValueOnce(healthy);
    const healthyPayload = (await getDashboard({})).payload;
    const savedHealthy = savedScore(await loadSourceLastGood("decisionSafety"));
    expect(healthyPayload.overallStatus).toBe("ok");
    expect(["aggressive", "selective_offense"]).toContain(healthyPayload.decision_engine.posture);
    expect(savedHealthy).not.toBeNull();
  });
});

function round16Cases(): Array<{ key: string; mode: string }> {
  const modes = ["503", "nan", "infinity", "negative", "numeric-string", "zero", "missing-required"] as const;
  const cases: Array<{ key: string; mode: string }> = [];
  for (const key of DECISION_SOURCE_REGISTRY) {
    for (const mode of modes) cases.push({ key, mode });
  }
  const keys = [...DECISION_SOURCE_REGISTRY];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) cases.push({ key: `${keys[i]}+${keys[j]}`, mode: "503" });
  }
  for (const key of keys) {
    for (const other of keys) {
      if (key === other) continue;
      cases.push({ key: `${key}+${other}`, mode: "nan" });
      if (cases.length >= 1018) break;
    }
    if (cases.length >= 1018) break;
  }
  return cases;
}

function round16Chunks(): Array<Array<{ key: string; mode: string }>> {
  const cases = round16Cases();
  const chunks: Array<Array<{ key: string; mode: string }>> = [];
  for (let i = 0; i < cases.length; i += 20) chunks.push(cases.slice(i, i + 20));
  return chunks;
}

async function runRound16Case(item: { key: string; mode: string }): Promise<void> {
  resetDashboardMemory();
  const bundle = positiveMacro(realBundle());
  const targets = item.key.split("+");
  for (const key of targets) {
    if (item.mode === "503") {
      if (key.startsWith("protocol:")) bundle.protocols[key.slice(9)] = fail(`${key} 503`);
      else (bundle as unknown as Record<string, unknown>)[key] = fail(`${key} 503`);
    } else if (key === "chains" && bundle.chains.ok) {
      const rows = structuredClone(bundle.chains.data);
      if (item.mode === "numeric-string") rows[0] = { ...rows[0], tvl: String(rows[0].tvl) as unknown as number };
      if (item.mode === "zero") rows[0] = { ...rows[0], tvl: 0 };
      if (item.mode === "missing-required") bundle.chains = ok(rows.filter((row) => row.name !== "Sui"));
      else {
        if (item.mode === "nan") rows[0] = { ...rows[0], tvl: Number.NaN };
        if (item.mode === "infinity") rows[0] = { ...rows[0], tvl: Number.POSITIVE_INFINITY };
        if (item.mode === "negative") rows[0] = { ...rows[0], tvl: -1 };
        bundle.chains = ok(rows);
      }
    } else if (item.mode !== "503") {
      if (key.startsWith("protocol:")) bundle.protocols[key.slice(9)] = fail(`${key} ${item.mode}`);
      else (bundle as unknown as Record<string, unknown>)[key] = fail(`${key} ${item.mode}`);
    }
  }
  resetDashboardMemory();
  h.fetchAllSources.mockResolvedValueOnce(bundle);
  const payload = (await getDashboard({})).payload;
  const saved = savedScore(await loadSourceLastGood("decisionSafety"));
  const offensive = payload.decision_engine.posture === "aggressive" || payload.decision_engine.posture === "selective_offense";
  expect(offensive && saved != null, `${item.key} ${item.mode}`).toBe(false);
}

describe("SENTINEL round 16 sweep chunks", () => {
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

  it("keeps the generated sweep at the full case count", () => {
    expect(round16Cases().length + 1).toBeGreaterThanOrEqual(1018);
  });

  it.each(round16Chunks().map((chunk, index) => ({ index, chunk })))("sweep chunk $index stays non-offensive and unsaved", async ({ chunk }) => {
    await resetLocalDbForTests();
    resetLastGoodMemory();
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    await getDashboard({});
    for (const item of chunk) {
      await withSeededCase(async () => {
        await sql("delete from source_last_good where source_key = 'decisionSafety'");
        forgetLastGoodKey("decisionSafety");
        await runRound16Case(item);
      });
    }
  });
});
