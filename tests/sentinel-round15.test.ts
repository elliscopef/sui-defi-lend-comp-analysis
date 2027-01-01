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
import { markPostgresUnreachable, resetLocalDbForTests, sql } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import { attachStoreHealth } from "../lib/dashboard-store";
import { buildDashboardPayload } from "../lib/build-payload";

function ok<T>(data: T) {
  return { ok: true as const, data, latencyMs: 1, status: 200 };
}

function realBundle(): FetchBundle {
  return JSON.parse(readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8")) as FetchBundle;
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

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
});

afterEach(() => vi.restoreAllMocks());

describe("SENTINEL round 15 membership, prices, and bounds", () => {
  it("replacing a Merkl campaign returns the dashboard to ok within one run", async () => {
    await coldReset();
    const healthy = await run(positiveMacro(realBundle()));
    expect(healthy.overallStatus).toBe("ok");
    const next = positiveMacro(realBundle());
    if (next.merklCampaigns.ok && next.merklCampaigns.data[0]) {
      next.merklCampaigns = ok([{ ...next.merklCampaigns.data[0], campaignId: "0xrotated-campaign" }]);
    }
    const payload = await run(next);
    expect(payload.overallStatus).toBe("ok");
    expect(payload.decision_engine.confidence).not.toBe("degraded");
    resetLastGoodMemory();
    const restarted = await run(next);
    expect(restarted.overallStatus).toBe("ok");
  });

  it("removing a non-core member returns the dashboard to ok", async () => {
    await coldReset();
    await run(positiveMacro(realBundle()));
    const next = positiveMacro(realBundle());
    if (next.naviPools.ok) {
      next.naviPools = ok({
        data: next.naviPools.data.data.filter((row) => String(row.token?.symbol ?? "").toUpperCase() !== "NAVX"),
      });
    }
    const payload = await run(next);
    expect(payload.overallStatus).toBe("ok");
    resetLastGoodMemory();
    const restarted = await run(next);
    expect(restarted.overallStatus).toBe("ok");
  });

  it("removing a core NAVI pool stays incomplete for two runs, recovers on the third, and stays ok after restart", async () => {
    await coldReset();
    await run(positiveMacro(realBundle()));
    const withoutSui = () => {
      const next = positiveMacro(realBundle());
      if (next.naviPools.ok) {
        next.naviPools = ok({
          data: next.naviPools.data.data.filter((row) => String(row.token?.symbol ?? "").toUpperCase() !== "SUI"),
        });
      }
      return next;
    };
    const first = await run(withoutSui());
    const second = await run(withoutSui());
    expect(first.overallStatus).toBe("partial");
    expect(second.overallStatus).toBe("partial");
    const third = await run(withoutSui());
    expect(third.overallStatus).toBe("ok");
    resetDashboardMemory();
    resetLastGoodMemory();
    const restarted = await run(withoutSui());
    expect(restarted.overallStatus).toBe("ok");
  });

  it.each([
    ["conflicting SUI aliases short then long", { "0x2::sui::SUI": 1, "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI": 2 }],
    ["conflicting SUI aliases long then short", { "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI": 2, "0x2::sui::SUI": 1 }],
    ["negative SUI alias", { "0x2::sui::SUI": -1 }],
    ["null SUI alias", { "0x2::sui::SUI": null }],
    ["NaN SUI alias", { "0x2::sui::SUI": Number.NaN }],
  ] as const)("%s stays non-offensive and saves no baseline", async (_name, patch) => {
    await coldReset();
    const bundle = positiveMacro(realBundle());
    if (bundle.coinPrices.ok) bundle.coinPrices = ok({ ...bundle.coinPrices.data, ...patch } as Record<string, number>);
    const payload = await run(bundle);
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
    expect(savedScore(await loadSourceLastGood("decisionSafety"))).toBeNull();
  });

  it("a raw NAVI borrowed amount of 1e15 is rejected after decimal normalization", async () => {
    await coldReset();
    const bundle = positiveMacro(realBundle());
    if (bundle.naviPools.ok) {
      const data = structuredClone(bundle.naviPools.data);
      const sui = data.data.find((row) => String(row.token?.symbol ?? "").toUpperCase() === "USDC");
      // 1e15 token units after 6 decimals: raw 1e15 * 10^6. A raw 1e15 alone can still be a live amount.
      if (sui) sui.borrowedAmount = String(1e15 * 10 ** 6);
      bundle.naviPools = ok(data);
    }
    const payload = await run(bundle);
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
    expect(savedScore(await loadSourceLastGood("decisionSafety"))).toBeNull();
  });

  it("unreachable Postgres degrades confidence", () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgres://invalid:invalid@127.0.0.1:1/none";
    markPostgresUnreachable();
    try {
      const payload = attachStoreHealth(buildDashboardPayload(realBundle(), "initial"), "degraded", null);
      expect(payload.decision_engine.confidence).toBe("degraded");
      expect(payload.overallStatus).toBe("partial");
    } finally {
      process.env.DATABASE_URL = previous;
    }
  });

  it("remaining partial and zero-supply cases stay non-offensive and save no baseline", async () => {
    const cases: Array<(bundle: FetchBundle) => void> = [
      (bundle) => {
        if (bundle.dexs.ok) bundle.dexs = ok({ ...bundle.dexs.data, total7d: undefined });
      },
      (bundle) => {
        if (bundle.yields.ok) bundle.yields = ok({ data: bundle.yields.data.data.filter((row) => row.project !== "suilend") });
      },
      (bundle) => {
        if (!bundle.graphqlPools.ok) return;
        const data = structuredClone(bundle.graphqlPools.data);
        const node = data.data?.address?.dynamicFields?.nodes?.[0];
        if (node?.value?.json?.supply_balance?.user_state) node.value.json.supply_balance.user_state.size = null as never;
        bundle.graphqlPools = ok(data);
      },
      (bundle) => {
        if (!bundle.voloVaults.ok) return;
        const data = structuredClone(bundle.voloVaults.data);
        data.data = data.data.slice(1);
        delete (data.data[0] as { id?: unknown }).id;
        bundle.voloVaults = ok(data);
      },
      (bundle) => {
        if (!bundle.coinPrices.ok) return;
        const next = { ...bundle.coinPrices.data };
        delete next["0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC"];
        bundle.coinPrices = ok(next);
      },
      (bundle) => {
        if (bundle.stablecoins.ok) {
          const rows = structuredClone(bundle.stablecoins.data);
          rows[rows.length - 1] = { ...rows[rows.length - 1], totalCirculatingUSD: { peggedUSD: 0 } };
          bundle.stablecoins = ok(rows);
        }
      },
    ];
    for (const mutate of cases) {
      await coldReset();
      const bundle = positiveMacro(realBundle());
      mutate(bundle);
      const payload = await run(bundle);
      expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
      expect(savedScore(await loadSourceLastGood("decisionSafety"))).toBeNull();
    }
  });

  it("a no-baseline sweep of round 15 failure modes has no offensive outcome and never saves while degraded", async () => {
    const mutators: Array<(bundle: FetchBundle) => void> = [
      (bundle) => {
        if (bundle.coinPrices.ok) bundle.coinPrices = ok({ ...bundle.coinPrices.data, "0x2::sui::SUI": -1 });
      },
      (bundle) => {
        if (bundle.coinPrices.ok) bundle.coinPrices = ok({ ...bundle.coinPrices.data, "0x2::sui::SUI": null } as unknown as Record<string, number>);
      },
      (bundle) => {
        if (bundle.coinPrices.ok) {
          bundle.coinPrices = ok({
            ...bundle.coinPrices.data,
            "0x2::sui::SUI": 1,
            "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI": 2,
          });
        }
      },
      (bundle) => {
        if (bundle.stablecoins.ok) {
          const rows = structuredClone(bundle.stablecoins.data);
          rows[rows.length - 1] = { ...rows[rows.length - 1], totalCirculatingUSD: { peggedUSD: 0 } };
          bundle.stablecoins = ok(rows);
        }
      },
      (bundle) => {
        if (bundle.naviPools.ok) {
          bundle.naviPools = ok({ data: bundle.naviPools.data.data.filter((row) => String(row.token?.symbol ?? "").toUpperCase() !== "SUI") });
        }
      },
      (bundle) => {
        if (bundle.dexs.ok) bundle.dexs = ok({ ...bundle.dexs.data, total7d: undefined });
      },
      (bundle) => {
        if (bundle.yields.ok) bundle.yields = ok({ data: bundle.yields.data.data.filter((row) => row.project !== "suilend") });
      },
    ];
    let offensive = 0;
    let savedWhileDegraded = 0;
    for (const mutate of mutators) {
      await coldReset();
      const bundle = positiveMacro(realBundle());
      mutate(bundle);
      const payload = await run(bundle);
      if (payload.decision_engine.posture === "aggressive" || payload.decision_engine.posture === "selective_offense") offensive += 1;
      const saved = savedScore(await loadSourceLastGood("decisionSafety"));
      if (saved != null && (payload.overallStatus !== "ok" || payload.decision_engine.confidence === "degraded")) savedWhileDegraded += 1;
    }
    console.log("round 15 sweep", { cases: mutators.length, offensive, savedWhileDegraded });
    expect(offensive).toBe(0);
    expect(savedWhileDegraded).toBe(0);
  });
});
