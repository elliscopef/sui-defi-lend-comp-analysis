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

import { middleware } from "../middleware";
import { requireOwner } from "../lib/auth";
import { getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import type { FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory, saveSourceLastGood } from "../lib/last-good-store";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";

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
  bundle.wormhole7d = { ok: true, data: { txs: [{ chain: 1, volume: 1, destinations: [{ chain: 21, volume: 40_000_000 }] }] }, latencyMs: 1, status: 200 };
  bundle.wormhole30d = { ok: true, data: { txs: [{ chain: 1, volume: 1, destinations: [{ chain: 21, volume: 80_000_000 }] }] }, latencyMs: 1, status: 200 };
  return bundle;
}

async function snapshotEveryTable(): Promise<string> {
  const tables = await sql<{ table_name: string }>(
    "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
  );
  const dump: Record<string, unknown> = {};
  for (const table of tables) {
    const name = table.table_name;
    if (!/^[a-z0-9_]+$/.test(name)) throw new Error(name);
    dump[name] = await sql(`select * from ${name}`);
  }
  return JSON.stringify(dump);
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
  await sql("delete from source_last_good");
  delete process.env.HTTP_REPLAY_DIR;
});

afterEach(() => {
  delete process.env.HTTP_REPLAY_DIR;
  delete process.env.VERCEL_ENV;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("SENTINEL round 23", () => {
  it("does not let a live price failure read replay prices after switching modes in the same process", async () => {
    const livePrices = { "0x2::sui::SUI": 1.23 };
    await saveSourceLastGood("coinPrices", livePrices, "2027-01-01T00:00:00.000Z");
    const replayBundle = realBundle();
    if (!replayBundle.coinPrices.ok) throw new Error("prices");
    const replayPrices = { ...replayBundle.coinPrices.data };
    for (const key of Object.keys(replayPrices)) {
      if (key === "0x2::sui::SUI" || key.endsWith("::sui::SUI") || key === "SUI") replayPrices[key] = 9.99;
    }
    replayBundle.coinPrices = { ok: true, data: replayPrices, latencyMs: 1, status: 200 };
    process.env.HTTP_REPLAY_DIR = "tests/fixtures/http-2027-01-01";
    h.fetchAllSources.mockResolvedValueOnce(replayBundle);
    const replay = (await getDashboard({ refresh: true })).payload;
    expect(replay.meta.source_mode).toBe("replay");
    const replayPool = (replay.sections.pools.data ?? []).find((row) => row.coin_type === "0x2::sui::SUI" && row.supplied_native.value);
    expect(replayPool?.supplied_usd.value).toBeCloseTo((replayPool?.supplied_native.value ?? 0) * 9.99, 4);

    delete process.env.HTTP_REPLAY_DIR;
    const liveBundle = realBundle();
    liveBundle.coinPrices = { ok: false, error: "prices down", latencyMs: 1, status: 503 };
    h.fetchAllSources.mockResolvedValueOnce(liveBundle);
    const live = (await getDashboard({ refresh: true })).payload;
    expect(live.meta.source_mode).toBe("live");
    expect(live.decision_engine.confidence).toBe("degraded");
    expect(live.overallStatus).not.toBe("ok");
    const livePool = (live.sections.pools.data ?? []).find((row) => row.pool_id === replayPool?.pool_id);
    const leakedUsd = (replayPool?.supplied_native.value ?? 0) * 9.99;
    expect(livePool?.supplied_usd.value).not.toBe(leakedUsd);
    expect(JSON.stringify(live.sections.pools.data)).not.toContain(String(leakedUsd));
    const saved = await loadSourceLastGood("coinPrices");
    expect(saved?.sourceMode).toBe("live");
    expect((saved?.data as Record<string, number>)["0x2::sui::SUI"]).toBe(1.23);
  }, 60_000);

  it("treats VERCEL_ENV alone as a hosted identity gate", async () => {
    const previous = {
      vercelEnv: process.env.VERCEL_ENV,
      vercel: process.env.VERCEL,
      appId: process.env.CURSOR_APP_ID,
    };
    process.env.VERCEL_ENV = "preview";
    delete process.env.VERCEL;
    delete process.env.CURSOR_APP_ID;
    try {
      const page = await middleware(new Request("http://local/pulse"));
      const api = await requireOwner(new Request("http://local/api/dashboard"));
      expect(page.status).toBe(401);
      expect(api?.status).toBe(401);
    } finally {
      if (previous.vercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = previous.vercelEnv;
      if (previous.vercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = previous.vercel;
      if (previous.appId === undefined) delete process.env.CURSOR_APP_ID;
      else process.env.CURSOR_APP_ID = previous.appId;
    }
  });

  it("leaves every persistent table byte-identical after a positive replay, including G1", async () => {
    await saveSourceLastGood(
      "decisionSafety",
      { healthyScore: 62.4, healthyPosture: "balanced", guardrails: [{ id: "G1", reason: "held", capped_to: "balanced" }] },
      "2027-01-01T00:00:00.000Z",
    );
    await saveSourceLastGood("coinPrices", { "0x2::sui::SUI": 1.23 }, "2027-01-01T00:00:00.000Z");
    const before = await snapshotEveryTable();
    process.env.HTTP_REPLAY_DIR = "tests/fixtures/http-2027-01-01";
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    const payload = (await getDashboard({ refresh: true })).payload;
    expect(payload.meta.source_mode).toBe("replay");
    expect(["aggressive", "selective_offense"]).toContain(payload.decision_engine.posture);
    expect(await snapshotEveryTable()).toBe(before);
    delete process.env.HTTP_REPLAY_DIR;
    resetLastGoodMemory();
    const saved = (await loadSourceLastGood("decisionSafety"))?.data as { guardrails?: Array<{ id: string }>; healthyScore?: number };
    expect(saved.healthyScore).toBe(62.4);
    expect(saved.guardrails?.some((item) => item.id === "G1")).toBe(true);
  }, 60_000);
});
