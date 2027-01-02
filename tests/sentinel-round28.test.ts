import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import { realShapedBundle } from "./fixture-cache";
import type { FetchBundle } from "../lib/fetch-bundle";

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

import { getDashboard, resetDashboardMemory, resetRefreshCooldownForTests } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import { failNextLastGoodCommitForTests, loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";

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

async function failWrites(): Promise<void> {
  await sql(`
    create or replace function fail_last_good_write() returns trigger as $$
    begin
      raise exception 'injected last-good write failure';
    end;
    $$ language plpgsql
  `);
  await sql(`
    create trigger fail_last_good_write
    before insert or update on source_last_good
    for each row execute function fail_last_good_write()
  `);
  await sql(`
    create trigger fail_freshness_write
    before insert or update on source_freshness
    for each row execute function fail_last_good_write()
  `);
}

function expectDegraded(payload: {
  overallStatus: string;
  decision_engine: { posture: string; confidence: string };
  meta: { last_good_store?: { status?: string } };
}): void {
  expect(payload.overallStatus).not.toBe("ok");
  expect(payload.decision_engine.posture).not.toBe("aggressive");
  expect(payload.decision_engine.posture).not.toBe("selective_offense");
  expect(payload.meta.last_good_store?.status).toBe("degraded");
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
  h.fetchAllSources.mockResolvedValue(positiveMacro(realShapedBundle()));
});

afterEach(async () => {
  await sql("drop trigger if exists fail_last_good_write on source_last_good").catch(() => undefined);
  await sql("drop trigger if exists fail_freshness_write on source_freshness").catch(() => undefined);
});

describe("SENTINEL round 28 cache after a failed write", () => {
  it("keeps cached, cooldown, and concurrent reads degraded until a refresh commits", async () => {
    const healthy = (await getDashboard({})).payload;
    expect(healthy.overallStatus).toBe("ok");
    expect(healthy.decision_engine.score).toBe(79.9);
    expect(healthy.decision_engine.posture).toBe("aggressive");

    await failWrites();
    const changed = positiveMacro(realShapedBundle());
    if (changed.stablecoins.ok) {
      changed.stablecoins = {
        ...changed.stablecoins,
        data: changed.stablecoins.data.map((row, index) =>
          index === 0 ? { ...row, totalCirculatingUSD: { peggedUSD: 99 } } : row,
        ),
      };
      delete changed.stablecoins.inputHash;
    }
    h.fetchAllSources.mockResolvedValue(changed);
    const failed = (await getDashboard({ refresh: true })).payload;
    expectDegraded(failed);

    const cached = (await getDashboard({})).payload;
    expectDegraded(cached);

    const cooldown = await getDashboard({ refresh: true });
    expect(cooldown.cooldown).toBe(true);
    expectDegraded(cooldown.payload);

    const [first, second] = await Promise.all([getDashboard({}), getDashboard({})]);
    expectDegraded(first.payload);
    expectDegraded(second.payload);

    await sql("drop trigger fail_last_good_write on source_last_good");
    await sql("drop trigger fail_freshness_write on source_freshness");
    h.fetchAllSources.mockResolvedValue(positiveMacro(realShapedBundle()));
    resetRefreshCooldownForTests();
    const restored = (await getDashboard({ refresh: true })).payload;
    expect(restored.overallStatus).toBe("ok");
    expect(restored.decision_engine.score).toBe(79.9);
    expect(restored.decision_engine.posture).toBe("aggressive");
    expect(restored.meta.last_good_store?.status).toBe("live");
    expect(restored.decision_engine.score).toBe(79.9);
  });

  it("rolls back content when the freshness write fails, including in-flight reads", async () => {
    const original = positiveMacro(realShapedBundle());
    h.fetchAllSources.mockResolvedValue(original);
    const healthy = (await getDashboard({})).payload;
    expect(healthy.overallStatus).toBe("ok");
    const before = await sql<{ payload: string }>(
      "select payload::text as payload from source_last_good where source_key = 'stablecoins'",
    );
    const memoryBefore = await loadSourceLastGood("stablecoins");

    const changed = positiveMacro(realShapedBundle());
    if (changed.stablecoins.ok) {
      changed.stablecoins = {
        ...changed.stablecoins,
        data: changed.stablecoins.data.map((row, index) =>
          index === 0 ? { ...row, totalCirculatingUSD: { peggedUSD: 55 } } : row,
        ),
      };
      delete changed.stablecoins.inputHash;
    }
    h.fetchAllSources.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(changed), 40)),
    );
    failNextLastGoodCommitForTests("freshness");

    const refreshFirst = getDashboard({ refresh: true });
    const joinedRefresh = getDashboard({ refresh: true });
    const [failedRefresh, inFlightRead] = await Promise.all([refreshFirst, joinedRefresh]);
    expect(failedRefresh.payload.overallStatus).not.toBe("ok");
    expect(failedRefresh.payload.decision_engine.score).not.toBe(79.9);
    expect(inFlightRead.payload.overallStatus).not.toBe("ok");
    expect(inFlightRead.payload.decision_engine.posture).not.toBe("aggressive");

    h.fetchAllSources.mockResolvedValue(original);
    resetRefreshCooldownForTests();
    await sql("drop trigger if exists fail_freshness_write on source_freshness").catch(() => undefined);
    const healthyAgain = (await getDashboard({ refresh: true })).payload;
    expect(healthyAgain.overallStatus).toBe("ok");

    const readFirst = getDashboard({});
    h.fetchAllSources.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(changed), 40)),
    );
    failNextLastGoodCommitForTests("freshness");
    resetRefreshCooldownForTests();
    const refreshAfterReadStarted = getDashboard({ refresh: true });
    const [earlierRead, secondFailure] = await Promise.all([readFirst, refreshAfterReadStarted]);
    expect(earlierRead.payload.overallStatus).toBe("ok");
    expect(secondFailure.payload.overallStatus).not.toBe("ok");
    expect((await getDashboard({})).payload.overallStatus).not.toBe("ok");

    const after = await sql<{ payload: string }>(
      "select payload::text as payload from source_last_good where source_key = 'stablecoins'",
    );
    expect(after[0]?.payload).toBe(before[0]?.payload);
    const memoryAfter = await loadSourceLastGood("stablecoins");
    expect(JSON.stringify(memoryAfter?.data)).toBe(JSON.stringify(memoryBefore?.data));

    h.fetchAllSources.mockResolvedValue(original);
    resetRefreshCooldownForTests();
    const originalAgain = (await getDashboard({ refresh: true })).payload;
    const storedRows = await sql<{ payload: string }>(
      "select payload from source_last_good where source_key = 'stablecoins'",
    );
    const stored = storedRows.map((row) => ({
      payload: (typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload) as Array<{
        totalCirculatingUSD?: { peggedUSD?: number };
      }>,
    }));
    expect(stored[0]?.payload[0]?.totalCirculatingUSD?.peggedUSD).not.toBe(55);
    if (originalAgain.overallStatus === "ok") {
      expect(stored[0]?.payload[0]?.totalCirculatingUSD?.peggedUSD).toBe(
        (memoryBefore?.data as Array<{ totalCirculatingUSD?: { peggedUSD?: number } }>)[0]?.totalCirculatingUSD?.peggedUSD,
      );
    }

    const retried = (await getDashboard({ refresh: true })).payload;
    expect(retried.meta.last_good_store?.status).toBe("live");
    const fresh = await sql<{ n: number }>(
      "select count(*)::int as n from source_freshness where source_key = 'stablecoins'",
    );
    expect(fresh[0]?.n).toBe(1);
  });

  it("ignores a freshness timestamp whose fingerprint does not match after restart", async () => {
    h.fetchAllSources.mockResolvedValue(positiveMacro(realShapedBundle()));
    await getDashboard({ refresh: true });
    await sql(
      `update source_freshness
          set fetched_at = '2020-01-01T00:00:00Z',
              content_fingerprint = 'stale-fingerprint'
        where source_key = 'stablecoins'`,
    );
    resetLastGoodMemory();
    const loaded = await loadSourceLastGood("stablecoins");
    expect(loaded?.fetchedAt.startsWith("2020-01-01")).toBe(false);
    const content = await sql<{ fetched_at: string }>(
      "select fetched_at::text as fetched_at from source_last_good where source_key = 'stablecoins'",
    );
    expect(new Date(loaded!.fetchedAt).toISOString().slice(0, 19)).toBe(
      new Date(content[0]!.fetched_at).toISOString().slice(0, 19),
    );
  });

  it("does not rewrite poolRows when only freshness changes", async () => {
    const healthy = (await getDashboard({})).payload;
    expect(healthy.overallStatus).toBe("ok");
    const before = await sql<{ xmin: string; payload: string }>(
      "select xmin::text as xmin, payload::text as payload from source_last_good where source_key = 'poolRows'",
    );
    expect(before).toHaveLength(1);
    resetRefreshCooldownForTests();
    const again = (await getDashboard({ refresh: true })).payload;
    expect(again.overallStatus).toBe("ok");
    const after = await sql<{ xmin: string; payload: string }>(
      "select xmin::text as xmin, payload::text as payload from source_last_good where source_key = 'poolRows'",
    );
    expect(after[0]?.xmin).toBe(before[0]?.xmin);
    expect(after[0]?.payload).toBe(before[0]?.payload);
    const fresh = await sql<{ n: number }>("select count(*)::int as n from source_freshness where source_key = 'poolRows'");
    expect(fresh[0]?.n).toBe(1);
  });
});
