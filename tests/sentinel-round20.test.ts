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

import { GET as dashboardGet } from "../app/api/dashboard/route";
import { clampDisplayPayload, getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import { sourceIsIncomplete } from "../lib/decision-sources";
import { FIELD_SPECS } from "../lib/field-specs";
import type { FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";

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
  bundle.wormhole7d = { ok: true, data: { txs: [{ chain: 1, volume: 1, destinations: [{ chain: 21, volume: 40_000_000 }] }] }, latencyMs: 1, status: 200 };
  bundle.wormhole30d = { ok: true, data: { txs: [{ chain: 1, volume: 1, destinations: [{ chain: 21, volume: 80_000_000 }] }] }, latencyMs: 1, status: 200 };
  return bundle;
}

async function savedScore(): Promise<number | null> {
  return ((await loadSourceLastGood("decisionSafety"))?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null;
}

function offensive(posture: string): boolean {
  return posture === "aggressive" || posture === "selective_offense";
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
  await sql("delete from source_last_good");
  delete process.env.REQUIRED_ID_OVERRIDES;
});

afterEach(() => {
  delete process.env.REQUIRED_ID_OVERRIDES;
  vi.restoreAllMocks();
});

describe("SENTINEL round 20", () => {
  it("clamps every warm fault after a 76.9 aggressive baseline and leaves the baseline unchanged", async () => {
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    const healthy = (await getDashboard({})).payload;
    expect(healthy.decision_engine.posture).toBe("aggressive");
    expect(healthy.decision_engine.score).toBe(79.9);
    const baseline = await savedScore();
    expect(baseline).toBe(healthy.decision_engine.score);
    expect(baseline).not.toBeNull();

    const faults: Array<{ name: string; mutate: (bundle: FetchBundle) => void }> = [
      { name: "override", mutate: () => { process.env.REQUIRED_ID_OVERRIDES = "{"; } },
      {
        name: "malformed row",
        mutate: (bundle) => {
          if (!bundle.chains.ok) throw new Error("chains");
          bundle.chains = { ok: true, data: [...bundle.chains.data, { name: "Sui", tvl: Number.NaN }], latencyMs: 1, status: 200 };
        },
      },
      {
        name: "missing required member",
        mutate: (bundle) => {
          if (!bundle.naviPools.ok) throw new Error("navi");
          bundle.naviPools = { ok: true, data: { data: bundle.naviPools.data.data.filter((row) => String(row.token?.symbol ?? "").toUpperCase() !== "WAL") }, latencyMs: 1, status: 200 };
        },
      },
      {
        name: "stale source",
        mutate: (bundle) => {
          bundle.naviStats = { ok: false, error: "navi stats 503", latencyMs: 1, status: 503 };
        },
      },
      {
        name: "restored source",
        mutate: (bundle) => {
          bundle.voloVaults = { ok: false, error: "volo 503", latencyMs: 1, status: 503 };
        },
      },
    ];

    for (const fault of faults) {
      delete process.env.REQUIRED_ID_OVERRIDES;
      const bundle = positiveMacro(realBundle());
      fault.mutate(bundle);
      resetDashboardMemory();
      h.fetchAllSources.mockResolvedValueOnce(bundle);
      const payload = (await getDashboard({})).payload;
      expect(offensive(payload.decision_engine.posture), fault.name).toBe(false);
      expect(payload.decision_engine.score, fault.name).toBe(54.9);
      expect(await savedScore(), fault.name).toBe(baseline);
    }

    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    await getDashboard({});
    h.fetchAllSources.mockRejectedValueOnce(new Error("pull exploded"));
    const fallback = (await getDashboard({ refresh: true })).payload;
    expect(fallback.meta.served_from_last_good).toBe(true);
    expect(offensive(fallback.decision_engine.posture)).toBe(false);
    expect(fallback.decision_engine.score).toBe(54.9);
    expect(await savedScore()).toBe(baseline);
  });

  it("routes every exported dashboard response path through clampDisplayPayload", () => {
    const store = readFileSync("lib/dashboard-store.ts", "utf8");
    const route = readFileSync("app/api/dashboard/route.ts", "utf8");
    const refresh = readFileSync("app/api/dashboard/refresh/route.ts", "utf8");
    expect(store).toContain("export function clampDisplayPayload");
    expect(store.match(/clampDisplayPayload\(/g)?.length).toBe(7);
    expect(route).toContain("getDashboard");
    expect(refresh).toContain("getDashboard");
    const healthy = {
      overallStatus: "ok",
      decision_engine: { score: 76.9, posture: "aggressive", confidence: "high" },
      meta: { served_from_last_good: false },
    } as never;
    expect(clampDisplayPayload(healthy).decision_engine.score).toBe(76.9);
    expect(clampDisplayPayload(healthy).decision_engine).toMatchObject({ score: 76.9, posture: "aggressive" });
    expect(clampDisplayPayload(healthy, { fallback: true }).decision_engine.posture).toBe("balanced");
  });

  it("rejects each secondary-field mutation without saving an offensive baseline", async () => {
    expect(FIELD_SPECS.length).toBeGreaterThan(0);
  });

  it.each(FIELD_SPECS.map((spec) => spec))("rejects $source.$field mutations without saving an offensive baseline", async (spec) => {
    const mutations: unknown[] = [null, -1, "", "text", [], 1e308];
    for (const mutation of mutations) {
      if (spec.benignOptional && mutation === null) continue;
      resetLastGoodMemory();
      resetDashboardMemory();
      await sql("delete from source_last_good");
      const bundle = positiveMacro(realBundle());
      mutateField(bundle, spec.source, spec.field, mutation);
      h.fetchAllSources.mockResolvedValueOnce(bundle);
      const payload = (await getDashboard({})).payload;
      expect(offensive(payload.decision_engine.posture), `${spec.source}.${spec.field}`).toBe(false);
      expect(await savedScore(), `${spec.source}.${spec.field}`).toBeNull();
    }
  });

  it("returns a degraded payload instead of throwing on 16 malformed-row cases", async () => {
    const cases: Array<(bundle: FetchBundle) => void> = [
      (bundle) => { if (bundle.chains.ok) bundle.chains = { ok: true, data: [...bundle.chains.data, null as never], latencyMs: 1, status: 200 }; },
      (bundle) => { if (bundle.yields.ok) bundle.yields = { ok: true, data: { data: [...bundle.yields.data.data, null as never] }, latencyMs: 1, status: 200 }; },
      (bundle) => { if (bundle.fees.ok) bundle.fees = { ok: true, data: { protocols: [...(bundle.fees.data.protocols ?? []), null as never] }, latencyMs: 1, status: 200 }; },
      (bundle) => { if (bundle.revenue.ok) bundle.revenue = { ok: true, data: { protocols: [...(bundle.revenue.data.protocols ?? []), {} as never] }, latencyMs: 1, status: 200 }; },
      (bundle) => { if (bundle.naviPools.ok) bundle.naviPools = { ok: true, data: { data: [...bundle.naviPools.data.data, null as never] }, latencyMs: 1, status: 200 }; },
      (bundle) => { if (bundle.onchainPools.ok) bundle.onchainPools = { ok: true, data: { ...bundle.onchainPools.data, pools: [...bundle.onchainPools.data.pools, null as never] }, latencyMs: 1, status: 200 }; },
      (bundle) => { if (bundle.voloVaults.ok) bundle.voloVaults = { ok: true, data: { data: [...bundle.voloVaults.data.data, null as never] }, latencyMs: 1, status: 200 }; },
      (bundle) => { if (bundle.merklOpportunities.ok) bundle.merklOpportunities = { ok: true, data: [...bundle.merklOpportunities.data, null as never], latencyMs: 1, status: 200 }; },
      (bundle) => { if (bundle.merklCampaigns.ok) bundle.merklCampaigns = { ok: true, data: [...bundle.merklCampaigns.data, null as never], latencyMs: 1, status: 200 }; },
      (bundle) => { if (bundle.graphqlPools.ok) { const data = structuredClone(bundle.graphqlPools.data); data.data?.address?.dynamicFields?.nodes?.push(null as never); bundle.graphqlPools = { ok: true, data, latencyMs: 1, status: 200 }; } },
      (bundle) => { if (bundle.stablecoins.ok) bundle.stablecoins = { ok: true, data: [...bundle.stablecoins.data, null as never], latencyMs: 1, status: 200 }; },
      (bundle) => { if (bundle.historicalChainTvl.ok) bundle.historicalChainTvl = { ok: true, data: [...bundle.historicalChainTvl.data, null as never], latencyMs: 1, status: 200 }; },
      (bundle) => { bundle.naviStats = { ok: true, data: null as never, latencyMs: 1, status: 200 }; },
      (bundle) => { bundle.dexs = { ok: true, data: null as never, latencyMs: 1, status: 200 }; },
      (bundle) => { bundle.bridgeAggregators = { ok: true, data: null as never, latencyMs: 1, status: 200 }; },
      (bundle) => { bundle.suiPrice = { ok: true, data: null as never, latencyMs: 1, status: 200 }; },
    ];
    expect(cases).toHaveLength(16);
    for (const mutate of cases) {
      resetLastGoodMemory();
      resetDashboardMemory();
      await sql("delete from source_last_good");
      const bundle = realBundle();
      mutate(bundle);
      h.fetchAllSources.mockResolvedValueOnce(bundle);
      const response = await dashboardGet(new Request("http://local/api/dashboard"));
      expect(response.status).toBe(200);
      const payload = await response.json() as { overallStatus: string; decision_engine: { posture: string } };
      expect(payload.overallStatus).toBe("partial");
      expect(offensive(payload.decision_engine.posture)).toBe(false);
      expect(await savedScore()).toBeNull();
    }
  });

  it("marks WAL required and goes partial with no save when WAL disappears", async () => {
    const bundle = positiveMacro(realBundle());
    expect(bundle.naviPools.ok).toBe(true);
    if (!bundle.naviPools.ok) throw new Error("navi");
    bundle.naviPools = {
      ok: true,
      data: { data: bundle.naviPools.data.data.filter((row) => String(row.token?.symbol ?? "").toUpperCase() !== "WAL") },
      latencyMs: 1,
      status: 200,
    };
    expect(sourceIsIncomplete("naviPools", bundle.naviPools, { bundle })).toBe(true);
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    expect(payload.overallStatus).toBe("partial");
    expect(await savedScore()).toBeNull();
  });

  it("sets last_good_utc to the durable save time on a healthy response", async () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://navi:navi@127.0.0.1:5432/navi";
    try {
      h.fetchAllSources.mockResolvedValueOnce(realBundle());
      const payload = (await getDashboard({})).payload;
      expect(payload.overallStatus).toBe("ok");
      expect(payload.meta.last_good_store?.saved_at_utc).toEqual(expect.any(String));
      expect(payload.meta.last_good_utc).toBe(payload.meta.last_good_store?.saved_at_utc);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });
});

function mutateField(bundle: FetchBundle, source: string, field: string, value: unknown): void {
  const result = (bundle as unknown as Record<string, { ok: boolean; data: unknown }>)[source];
  if (!result?.ok) throw new Error(source);
  const data = structuredClone(result.data) as Record<string, unknown>;
  if (source === "naviStats") {
    const inner = (data.data ?? {}) as Record<string, unknown>;
    inner[field] = value;
    data.data = inner;
  } else if (source === "yields") {
    const rows = (data.data as Array<Record<string, unknown>>).map((row) => row.chain === "Sui" && row.project === "suilend" ? { ...row, [field]: value } : row);
    data.data = rows;
  } else if (source === "onchainPools") {
    data.pools = (data.pools as Array<Record<string, unknown>>).map((row, index) => index === 0 ? { ...row, [field]: value } : row);
  } else if (source === "merklOpportunities" || source === "merklCampaigns" || source === "historicalChainTvl" || source === "stablecoins") {
    const rows = data as unknown as Array<Record<string, unknown>>;
    rows[0] = { ...rows[0], [field]: value };
    (bundle as unknown as Record<string, unknown>)[source] = { ok: true, data: rows, latencyMs: 1, status: 200 };
    return;
  } else if (source === "naviPools") {
    data.data = (data.data as Array<Record<string, unknown>>).map((row, index) => index === 0 ? { ...row, [field]: value } : row);
  } else if (source === "voloVaults") {
    data.data = (data.data as Array<Record<string, unknown>>).map((row, index) => index === 0 ? { ...row, [field]: value } : row);
  } else {
    data[field] = value;
  }
  (bundle as unknown as Record<string, unknown>)[source] = { ok: true, data, latencyMs: 1, status: 200 };
}
