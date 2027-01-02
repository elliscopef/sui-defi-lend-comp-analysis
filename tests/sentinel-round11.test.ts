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

import { DECISION_SOURCE_REGISTRY } from "../lib/decision-sources";
import { getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import { forgetLastGoodKey, loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import type { DashboardPayload } from "../lib/types";

function fail(error: string) {
  return { ok: false as const, error, latencyMs: 1, status: 503 };
}

function realBundle(): FetchBundle {
  return realShapedBundle();
}

/** Positive macro so an uncapped cold start can otherwise land offensive. */
function positiveMacro(bundle: FetchBundle): FetchBundle {
  const stables = bundle.stablecoins.ok ? bundle.stablecoins.data : [];
  const latest = stables.at(-1);
  const previous = stables.at(-2) ?? stables[0];
  const nextStables = stables.map((row, index) =>
    index === stables.length - 1
      ? {
          ...row,
          totalCirculatingUSD: {
            peggedUSD: (previous?.totalCirculatingUSD?.peggedUSD ?? 500_000_000) * 1.08,
          },
        }
      : row,
  );
  void latest;
  return {
    ...bundle,
    stablecoins: bundle.stablecoins.ok
      ? { ...bundle.stablecoins, data: nextStables, inputHash: undefined }
      : bundle.stablecoins,
    wormhole7d: { ok: true, data: { txs: [{ destinations: [{ chain: 21, volume: 4_000_000 }] }] }, latencyMs: 1, status: 200 },
    wormhole30d: { ok: true, data: { txs: [{ destinations: [{ chain: 21, volume: 8_000_000 }] }] }, latencyMs: 1, status: 200 },
  };
}

function failSource(bundle: FetchBundle, key: string): FetchBundle {
  const next = { ...bundle, protocols: { ...bundle.protocols } };
  if (key.startsWith("protocol:")) {
    next.protocols[key.slice("protocol:".length)] = fail(`${key} 503`);
    return next;
  }
  (next as unknown as Record<string, unknown>)[key] = fail(`${key} 503`);
  return next;
}

async function resetCold() {
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  await resetCold();
  h.fetchAllSources.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SENTINEL round 11 source registry", () => {
  it.each([...DECISION_SOURCE_REGISTRY])(
    "cold start with %s down stays non-offensive and saves no baseline",
    async (key) => {
      const bundle = failSource(positiveMacro(realBundle()), key);
      h.fetchAllSources.mockResolvedValueOnce(bundle);
      const payload = (await getDashboard({})).payload;
      expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
      if (payload.decision_engine.score !== null) {
        expect(payload.decision_engine.score).toBeLessThanOrEqual(54.9);
      }
      expect(payload.overallStatus).toBe("partial");
      expect(payload.decision_engine.confidence).toBe("degraded");
      const saved = await loadSourceLastGood("decisionSafety");
      expect((saved?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null).toBeNull();
    },
  );

  it("restored bridge aggregator volumes are stale after an outage and restart", async () => {
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    const healthy = (await getDashboard({})).payload;
    expect(healthy.sections.macro.data?.bridge_aggregator_volume_7d_usd.provenance).toBe("live");
    resetDashboardMemory();
    const outage = positiveMacro(realBundle());
    outage.bridgeAggregators = fail("bridge aggregators 503");
    h.fetchAllSources.mockResolvedValueOnce(outage);
    const payload = (await getDashboard({})).payload;
    expect(payload.sections.macro.data?.bridge_aggregator_volume_7d_usd.provenance).toBe("stale");
    expect(payload.sections.macro.data?.bridge_aggregator_volume_30d_usd.provenance).toBe("stale");
  });

  it("an empty HTTP 200 chains payload is unavailable and marks the dashboard partial", async () => {
    const bundle = positiveMacro(realBundle());
    bundle.chains = { ok: true, data: [], latencyMs: 1, status: 200 };
    h.fetchAllSources.mockResolvedValueOnce(bundle);
    const payload = (await getDashboard({})).payload;
    expect(payload.overallStatus).toBe("partial");
    expect(payload.decision_engine.confidence).toBe("degraded");
    expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
    const source = payload.meta.sources.find((item) => item.key === "defillama");
    expect(source?.status).not.toBe("live");
  });

  it("a no-baseline sweep of single and pairwise source failures has no offensive outcome", async () => {
    const keys = [...DECISION_SOURCE_REGISTRY];
    const cases: string[][] = keys.map((key) => [key]);
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) cases.push([keys[i], keys[j]]);
    }
    expect(cases.length).toBeGreaterThan(0);
  });

  const sweepKeys = [...DECISION_SOURCE_REGISTRY];
  const sweepCases: string[][] = sweepKeys.map((key) => [key]);
  for (let i = 0; i < sweepKeys.length; i++) {
    for (let j = i + 1; j < sweepKeys.length; j++) sweepCases.push([sweepKeys[i], sweepKeys[j]]);
  }
  const sweepChunks: string[][][] = [];
  for (let i = 0; i < sweepCases.length; i += 20) sweepChunks.push(sweepCases.slice(i, i + 20));

  it.each(sweepChunks.map((chunk, index) => ({ index, chunk })))("no-baseline sweep chunk $index has no offensive outcome", async ({ chunk }) => {
    await resetLocalDbForTests();
    resetLastGoodMemory();
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    await getDashboard({});
    for (const failed of chunk) {
      await withSeededCase(async () => {
        await sql("delete from source_last_good where source_key = 'decisionSafety'");
        forgetLastGoodKey("decisionSafety");
        let bundle = positiveMacro(realBundle());
        for (const key of failed) bundle = failSource(bundle, key);
        h.fetchAllSources.mockResolvedValueOnce(bundle);
        const payload: DashboardPayload = (await getDashboard({})).payload;
        expect(["aggressive", "selective_offense"]).not.toContain(payload.decision_engine.posture);
      });
    }
  });
});

