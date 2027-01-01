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

function snap(payload: DashboardPayload) {
  return {
    score: payload.decision_engine.score,
    posture: payload.decision_engine.posture,
    confidence: payload.decision_engine.confidence,
  };
}

async function expectNoOffensiveColdStart(bundle: FetchBundle, label: string) {
  h.fetchAllSources.mockResolvedValueOnce(bundle);
  const payload = (await getDashboard({})).payload;
  console.log(label, snap(payload));
  expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
  if (payload.decision_engine.score !== null) expect(payload.decision_engine.score).toBeLessThanOrEqual(54.9);
  const saved = await loadSourceLastGood("decisionSafety");
  expect((saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null).toBeNull();
  return payload;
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

describe("SENTINEL round 10 cold start without a baseline", () => {
  it("cold start with Merkl down stays balanced or lower", async () => {
    const bundle = realBundle();
    bundle.merklCampaigns = fail("merkl campaigns 503");
    bundle.merklOpportunities = fail("merkl opportunities 503");
    await expectNoOffensiveColdStart(bundle, "Merkl down");
  });

  it("cold start with DefiLlama protocols down stays balanced or lower", async () => {
    const bundle = realBundle();
    for (const slug of Object.keys(bundle.protocols)) {
      bundle.protocols[slug] = fail(`${slug} 503`);
    }
    await expectNoOffensiveColdStart(bundle, "protocols down");
  });

  it("cold start with revenue down stays balanced or lower", async () => {
    const bundle = realBundle();
    bundle.revenue = fail("revenue 503");
    await expectNoOffensiveColdStart(bundle, "revenue down");
  });

  it("cold start with fees, chains, or Volo down does not save a baseline", async () => {
    for (const key of ["fees", "chains", "voloVaults"] as const) {
      resetLastGoodMemory();
      await resetLocalDbForTests();
      resetDashboardMemory();
      const bundle = realBundle();
      bundle[key] = fail(`${key} 503`);
      h.fetchAllSources.mockResolvedValueOnce(bundle);
      await getDashboard({});
      const saved = await loadSourceLastGood("decisionSafety");
      expect((saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null).toBeNull();
    }
  }, 20_000);

  it("a NAVI stats or Volo outage degrades confidence", async () => {
    h.fetchAllSources.mockResolvedValueOnce(realBundle());
    await getDashboard({});
    const statsDown = realBundle();
    statsDown.naviStats = fail("navi stats 503");
    h.fetchAllSources.mockResolvedValueOnce(statsDown);
    expect((await getDashboard({ refresh: true })).payload.decision_engine.confidence).toBe("degraded");

    const voloDown = realBundle();
    voloDown.voloVaults = fail("volo 503");
    h.fetchAllSources.mockResolvedValueOnce(voloDown);
    expect((await getDashboard({ refresh: true })).payload.decision_engine.confidence).toBe("degraded");
  });

  it("a stablecoins-only restore marks only stablecoin macro inputs stale", async () => {
    h.fetchAllSources.mockResolvedValueOnce(realBundle());
    await getDashboard({});
    const outage = realBundle();
    outage.stablecoins = fail("stablecoins 503");
    h.fetchAllSources.mockResolvedValueOnce(outage);
    const payload = (await getDashboard({ refresh: true })).payload;
    const macro = payload.sections.macro.data;
    expect(macro?.stablecoin_30d_pct.provenance).toBe("stale");
    expect(macro?.chain_tvl_30d_pct.provenance).not.toBe("stale");
    expect(macro?.net_bridge_flow_30d_usd.provenance).not.toBe("stale");
  });
});
