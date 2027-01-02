import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  fetchAllSources: vi.fn(),
}));

vi.mock("../lib/user-index/store", async () => {
  const { emptyUserIndexSnapshot } = await import("../lib/user-index/scan");
  return {
    ensureUserIndexStarted: vi.fn(),
    getUserIndexSnapshot: () => emptyUserIndexSnapshot(),
  };
});

vi.mock("../lib/fetch-bundle", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/fetch-bundle")>()),
  fetchAllSources: h.fetchAllSources,
}));

import { buildDashboardPayload } from "../lib/build-payload";
import { getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import { DECISION_SOURCE_REGISTRY, sourceIsIncomplete } from "../lib/decision-sources";
import { loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";

const RECORDED_SCORE = 62.4;

beforeEach(async () => {
  process.env.HTTP_REPLAY_DIR = "tests/fixtures/http-2027-01-01";
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  await sql("delete from source_last_good");
});

afterEach(() => {
  delete process.env.HTTP_REPLAY_DIR;
});

describe("SENTINEL round 18 HTTP replay", () => {
  it("replays recorded upstream HTTP through the real adapters and saves the recorded score", async () => {
    const actual = await vi.importActual<typeof import("../lib/fetch-bundle")>("../lib/fetch-bundle");
    const bundle = await actual.fetchAllSources();
    h.fetchAllSources.mockResolvedValue(bundle);
    const failed = DECISION_SOURCE_REGISTRY.filter((key) => {
      const result = key.startsWith("protocol:")
        ? bundle.protocols[key.slice("protocol:".length)]
        : (bundle as unknown as Record<string, { ok: boolean }>)[key];
      return !result?.ok || sourceIsIncomplete(key, result as never, { bundle });
    });
    expect(failed).toEqual([]);
    expect(DECISION_SOURCE_REGISTRY).toHaveLength(29);
    expect(bundle.chains.ok && bundle.chains.malformedCount).toBe(0);
    expect(bundle.yields.ok && bundle.yields.malformedCount).toBe(0);
    expect(bundle.fees.ok && bundle.fees.malformedCount).toBe(0);
    expect(bundle.revenue.ok && bundle.revenue.malformedCount).toBe(0);

    const built = buildDashboardPayload(bundle, "initial");
    const rows = built.sections.pools.data ?? [];
    expect(rows).toHaveLength(67);
    expect(rows.every((row) => row.supplied_usd.value !== null && row.borrows_usd.value !== null)).toBe(true);

    const payload = (await getDashboard({})).payload;
    const saved = (await loadSourceLastGood("decisionSafety"))?.data as { healthyScore?: number | null } | undefined;
    console.log("http replay", {
      sources: DECISION_SOURCE_REGISTRY.length - failed.length,
      pools: rows.length,
      status: payload.overallStatus,
      score: payload.decision_engine.score,
      saved: saved?.healthyScore ?? null,
    });
    expect(payload.overallStatus).toBe("ok");
    expect(payload.decision_engine.score).toBe(RECORDED_SCORE);
    expect(payload.meta.source_mode).toBe("replay");
    expect(saved?.healthyScore ?? null).toBeNull();
  });
});
