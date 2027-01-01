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
import { resetLocalDbForTests } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import type { DashboardPayload } from "../lib/types";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}

function realBundle(): FetchBundle {
  return JSON.parse(readFileSync("tests/fixtures/real-shaped-bundle.json", "utf8")) as FetchBundle;
}

function withPositiveBridge(bundle: FetchBundle): FetchBundle {
  return {
    ...bundle,
    wormhole30d: {
      ok: true,
      data: { txs: [{ destinations: [{ chain: 21, volume: 2_000_000 }] }] },
      latencyMs: 1,
      status: 200,
    },
  };
}

function snap(payload: DashboardPayload) {
  const p4b = payload.decision_engine.pillars.flatMap((pillar) => pillar.sub_metrics).find((item) => item.id === "p4b");
  return {
    score: payload.decision_engine.score,
    posture: payload.decision_engine.posture,
    confidence: payload.decision_engine.confidence,
    overall: payload.overallStatus,
    p4b: p4b?.input_value.value ?? null,
    guardrails: payload.decision_engine.guardrail_overrides.map((item) => item.id),
  };
}

async function savedBaseline() {
  const saved = await loadSourceLastGood("decisionSafety");
  return (saved?.data ?? null) as { healthyScore: number | null; healthyPosture: string | null } | null;
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SENTINEL round 9 real-shaped baseline", () => {
  it("a healthy real-shaped run saves the baseline even though p4b is null", async () => {
    h.fetchAllSources.mockResolvedValueOnce(realBundle());
    const healthy = (await getDashboard({})).payload;
    const saved = await savedBaseline();
    console.log("healthy real-shaped", snap(healthy), saved);
    expect(snap(healthy).p4b).toBeNull();
    expect(healthy.decision_engine.score).toBe(65.4);
    expect(saved?.healthyScore).toBe(65.4);
    expect(saved?.healthyPosture).toBe(healthy.decision_engine.posture);
  });

  it("G1 cleared by live macro while NAVI is stale stays at or below the healthy score", async () => {
    h.fetchAllSources.mockResolvedValueOnce(realBundle());
    const healthy = (await getDashboard({})).payload;
    const outage = withPositiveBridge(realBundle());
    outage.naviPools = fail("navi pools 503");
    h.fetchAllSources.mockResolvedValueOnce(outage);
    const payload = (await getDashboard({ refresh: true })).payload;
    console.log("G1 cleared, NAVI stale", snap(payload));
    expect(payload.decision_engine.score ?? 0).toBeLessThanOrEqual(healthy.decision_engine.score ?? 0);
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
  });

  it("Merkl stale with positive bridge flow stays at or below the healthy score", async () => {
    h.fetchAllSources.mockResolvedValueOnce(realBundle());
    const healthy = (await getDashboard({})).payload;
    const outage = withPositiveBridge(realBundle());
    outage.merklCampaigns = fail("merkl campaigns 503");
    outage.merklOpportunities = fail("merkl opportunities 503");
    h.fetchAllSources.mockResolvedValueOnce(outage);
    const payload = (await getDashboard({ refresh: true })).payload;
    console.log("Merkl stale, positive bridge", snap(payload));
    expect(payload.decision_engine.score ?? 0).toBeLessThanOrEqual(healthy.decision_engine.score ?? 0);
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
  });

  it("a macro-only outage stays at or below the healthy score", async () => {
    h.fetchAllSources.mockResolvedValueOnce(realBundle());
    const healthy = (await getDashboard({})).payload;
    const outage = realBundle();
    outage.stablecoins = fail("stablecoins 503");
    outage.historicalChainTvl = fail("historicalChainTvl 503");
    outage.chains = fail("chains 503");
    h.fetchAllSources.mockResolvedValueOnce(outage);
    const payload = (await getDashboard({ refresh: true })).payload;
    console.log("macro-only outage", snap(payload));
    expect(payload.decision_engine.score ?? 0).toBeLessThanOrEqual(healthy.decision_engine.score ?? 0);
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
    const saved = await loadSourceLastGood("decisionSafety");
    const g1 = ((saved?.data as { guardrails?: Array<{ id: string; reason: string }> })?.guardrails ?? []).find(
      (item) => item.id === "G1",
    );
    expect(g1?.reason).toContain("Stablecoin 30d");
  });

  it("with no baseline, a stale input cannot leave an offensive posture", async () => {
    h.fetchAllSources.mockResolvedValueOnce(realBundle());
    await getDashboard({});
    resetLastGoodMemory();
    await resetLocalDbForTests();
    // Re-seed last-good source snapshots without a decision baseline.
    h.fetchAllSources.mockResolvedValueOnce(realBundle());
    resetDashboardMemory();
    await getDashboard({});
    const { saveSourceLastGood } = await import("../lib/last-good-store");
    await saveSourceLastGood(
      "decisionSafety",
      { healthyScore: null, healthyPosture: null, guardrails: [] },
      new Date().toISOString(),
    );
    resetDashboardMemory();
    const outage = withPositiveBridge(realBundle());
    outage.merklCampaigns = fail("merkl campaigns 503");
    outage.merklOpportunities = fail("merkl opportunities 503");
    h.fetchAllSources.mockResolvedValueOnce(outage);
    const payload = (await getDashboard({})).payload;
    console.log("no baseline, Merkl stale", snap(payload));
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
  });

  it("a cold-start historicalChainTvl failure degrades confidence and marks status partial", async () => {
    const bundle = realBundle();
    bundle.historicalChainTvl = fail("historicalChainTvl 503");
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    console.log("historicalChainTvl cold start", snap(payload));
    expect(payload.decision_engine.confidence).toBe("degraded");
    expect(payload.overallStatus).toBe("partial");
  });
});
