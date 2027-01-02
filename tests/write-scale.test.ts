import { beforeEach, expect, it, vi } from "vitest";
import { realShapedBundle } from "./fixture-cache";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";

const h = vi.hoisted(() => ({ snapshot: null as unknown, fetchAllSources: vi.fn() }));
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
import { resetLastGoodMemory } from "../lib/last-good-store";

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  await resetLocalDbForTests();
  resetLastGoodMemory();
  resetDashboardMemory();
});

async function snapshotRows() {
  return sql<{ source_key: string; xmin: string; bytes: number }>(
    "select source_key, xmin::text as xmin, length(payload::text) as bytes from source_last_good order by source_key",
  );
}

it("measures bytes rewritten across unchanged, one-source, and full refreshes", async () => {
  h.fetchAllSources.mockResolvedValue(realShapedBundle());
  await getDashboard({});
  const first = await snapshotRows();

  resetRefreshCooldownForTests();
  let t = performance.now();
  await getDashboard({ refresh: true });
  const unchangedMs = +(performance.now() - t).toFixed(1);
  const second = await snapshotRows();
  const unchangedRewritten = second.filter((row) => first.find((item) => item.source_key === row.source_key)?.xmin !== row.xmin);

  const changed = realShapedBundle();
  if (changed.stablecoins.ok) {
    changed.stablecoins = {
      ...changed.stablecoins,
      data: changed.stablecoins.data.map((row, index) =>
        index === 0 ? { ...row, totalCirculatingUSD: { peggedUSD: 123456 } } : row,
      ),
    };
    delete changed.stablecoins.inputHash;
  }
  h.fetchAllSources.mockResolvedValue(changed);
  resetRefreshCooldownForTests();
  t = performance.now();
  await getDashboard({ refresh: true });
  const oneMs = +(performance.now() - t).toFixed(1);
  const third = await snapshotRows();
  const oneRewritten = third.filter((row) => second.find((item) => item.source_key === row.source_key)?.xmin !== row.xmin);

  resetLastGoodMemory();
  resetDashboardMemory();
  await sql("delete from source_last_good");
  await sql("delete from source_freshness");
  h.fetchAllSources.mockResolvedValue(realShapedBundle());
  t = performance.now();
  await getDashboard({});
  const allMs = +(performance.now() - t).toFixed(1);
  const allBytes = (await snapshotRows()).reduce((sum, row) => sum + Number(row.bytes), 0);

    console.log(
    "SCALE",
    JSON.stringify({
      rows: first.length,
      totalBytes: first.reduce((sum, row) => sum + Number(row.bytes), 0),
      unchangedMs,
      unchangedRewritten: unchangedRewritten.map((row) => row.source_key),
      unchangedBytes: unchangedRewritten.reduce((sum, row) => sum + Number(row.bytes), 0),
      oneMs,
      oneRewritten: oneRewritten.map((row) => `${row.source_key}:${row.bytes}`),
      oneBytes: oneRewritten.reduce((sum, row) => sum + Number(row.bytes), 0),
      allMs,
      allBytes,
    }),
  );
  expect(unchangedRewritten).toEqual([]);
  expect(oneRewritten.map((row) => row.source_key)).toEqual(["stablecoins"]);
  expect(oneRewritten.reduce((sum, row) => sum + Number(row.bytes), 0)).toBeLessThan(20_000);
  expect(allBytes).toBeGreaterThan(900_000);
});
