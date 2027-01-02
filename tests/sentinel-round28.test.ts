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
import { closeLocalDbForTests, resetLocalDbForTests, sql } from "../lib/db";
import { resetLastGoodMemory } from "../lib/last-good-store";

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
});

describe("SENTINEL round 28 cache after a failed write", () => {
  it("keeps cached, cooldown, and concurrent reads degraded until a refresh commits", async () => {
    const healthy = (await getDashboard({})).payload;
    expect(healthy.overallStatus).toBe("ok");
    expect(healthy.decision_engine.score).toBe(79.9);
    expect(healthy.decision_engine.posture).toBe("aggressive");

    await failWrites();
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
    resetRefreshCooldownForTests();
    const restored = (await getDashboard({ refresh: true })).payload;
    expect(restored.overallStatus).toBe("ok");
    expect(restored.decision_engine.score).toBe(79.9);
    expect(restored.decision_engine.posture).toBe("aggressive");
    expect(restored.meta.last_good_store?.status).toBe("live");
  });

  it("fails a pending local query when the database worker exits", async () => {
    await sql("select 1");
    const worker = (globalThis as { dbWorker?: { terminate: () => Promise<number> } }).dbWorker;
    expect(worker).toBeTruthy();
    const pending = sql("select count(*) from generate_series(1, 2000000)");
    await new Promise((resolve) => setImmediate(resolve));
    await worker?.terminate();
    await expect(pending).rejects.toThrow(/PGlite worker exited/);
    await closeLocalDbForTests();
  });
});
