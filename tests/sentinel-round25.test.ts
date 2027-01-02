import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyUserIndexSnapshot } from "../lib/user-index/scan";
import { realShapedBundle } from "./fixture-cache";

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

import { fetchCoinMetadata } from "../lib/adapters/onchain-pools";
import { getDashboard, resetDashboardMemory } from "../lib/dashboard-store";
import { resetLocalDbForTests, sql } from "../lib/db";
import {
  failNextLastGoodCommitForTests,
  loadSourceLastGood,
  resetLastGoodMemory,
  saveSourceLastGood,
} from "../lib/last-good-store";

const SUI = "0x2::sui::SUI";

function metadataResponse(symbol: string, decimals: number) {
  return new Response(JSON.stringify({ data: { coinMetadata: { symbol, decimals }, c0: { symbol, decimals } } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(async () => {
  h.snapshot = emptyUserIndexSnapshot();
  resetLastGoodMemory();
  await resetLocalDbForTests();
  resetDashboardMemory();
  h.fetchAllSources.mockReset();
  delete process.env.HTTP_REPLAY_DIR;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.HTTP_REPLAY_DIR;
});

describe("SENTINEL round 25 metadata and persistence", () => {
  it("replay metadata is not reused after switching to live", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navi-replay-"));
    const normalized = "0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI";
    const body = JSON.stringify({
      query: "query($coinType: String!) { coinMetadata(coinType: $coinType) { symbol decimals } }",
      variables: { coinType: normalized },
    });
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        records: [
          {
            method: "POST",
            url: "https://graphql.mainnet.sui.io/graphql",
            body,
            status: 200,
            response: { data: { coinMetadata: { symbol: "REPLAYSUI", decimals: 3 } } },
          },
        ],
      }),
    );
    process.env.HTTP_REPLAY_DIR = dir;
    const replay = await fetchCoinMetadata([SUI]);
    expect([...replay.values()][0]?.symbol).toBe("REPLAYSUI");

    delete process.env.HTTP_REPLAY_DIR;
    const fetchMock = vi.fn(async () => metadataResponse("SUI", 9));
    vi.stubGlobal("fetch", fetchMock);
    const live = await fetchCoinMetadata([SUI]);
    expect(fetchMock).toHaveBeenCalled();
    expect([...live.values()][0]?.symbol).toBe("SUI");
    expect([...live.values()][0]?.decimals).toBe(9);
    expect([...live.values()].some((row) => row.symbol === "REPLAYSUI")).toBe(false);
  });

  it("retries metadata on the next refresh after the upstream recovers", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(metadataResponse("SUI", 9));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchCoinMetadata([SUI])).rejects.toThrow(/HTTP 503|metadata/);
    const recovered = await fetchCoinMetadata([SUI]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect([...recovered.values()][0]).toEqual({ symbol: "SUI", decimals: 9 });
  });

  it("bounds metadata attempts and time when every metadata response is 503", async () => {
    const fetchMock = vi.fn(async () => new Response("unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const started = Date.now();
    await expect(fetchCoinMetadata([SUI, "0x2::sui::SUI"])).rejects.toThrow(/HTTP 503|metadata/);
    const elapsed = Date.now() - started;
    console.log("metadata all-503", { attempts: fetchMock.mock.calls.length, elapsedMs: elapsed });
    expect(fetchMock.mock.calls.length).toBe(1);
    expect(elapsed).toBeLessThan(2_000);
  });

  it("rewrites last-good rows after a failed commit and keeps that across a memory reset", async () => {
    const bundle = realShapedBundle();
    h.fetchAllSources.mockResolvedValue(bundle);
    const first = (await getDashboard({ refresh: true })).payload;
    expect(first.meta.last_good_store?.status).toBe("live");
    const before = await sql<{ payload: unknown }>("select payload from source_last_good where source_key = 'stablecoins'");
    expect(before).toHaveLength(1);

    const changed = realShapedBundle();
    if (changed.stablecoins.ok) {
      changed.stablecoins = {
        ...changed.stablecoins,
        data: changed.stablecoins.data.map((row, index) =>
          index === 0 ? { ...row, totalCirculatingUSD: { peggedUSD: 123 } } : row,
        ),
      };
      delete changed.stablecoins.inputHash;
    }
    h.fetchAllSources.mockResolvedValue(changed);
    failNextLastGoodCommitForTests();
    resetDashboardMemory();
    const failed = (await getDashboard({ refresh: true })).payload;
    expect(failed.overallStatus).not.toBe("ok");
    const stale = await sql<{ payload: string }>(
      "select payload from source_last_good where source_key = 'stablecoins'",
    );
    const stalePayload = (typeof stale[0]?.payload === "string" ? JSON.parse(stale[0].payload) : stale[0]?.payload) as Array<{
      totalCirculatingUSD?: { peggedUSD?: number };
    }>;
    expect(stalePayload[0]?.totalCirculatingUSD?.peggedUSD).not.toBe(123);

    resetDashboardMemory();
    const retried = (await getDashboard({ refresh: true })).payload;
    const writtenRows = await sql<{ payload: string }>(
      "select payload from source_last_good where source_key = 'stablecoins'",
    );
    const written = writtenRows.map((row) => ({
      payload: (typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload) as Array<{
        totalCirculatingUSD?: { peggedUSD?: number };
      }>,
    }));
    expect(written[0]?.payload[0]?.totalCirculatingUSD?.peggedUSD).toBe(123);
    expect(retried.meta.last_good_store?.status).toBe("live");

    resetLastGoodMemory();
    resetDashboardMemory();
    const afterRestart = await loadSourceLastGood("stablecoins");
    expect((afterRestart?.data as Array<{ totalCirculatingUSD?: { peggedUSD?: number } }>)[0]?.totalCirculatingUSD?.peggedUSD).toBe(123);
  });

  it("rolls back a mid failure and accepts a later read and retry", async () => {
    const bundle = realShapedBundle();
    h.fetchAllSources.mockResolvedValue(bundle);
    failNextLastGoodCommitForTests("mid");
    resetDashboardMemory();
    const failed = (await getDashboard({ refresh: true })).payload;
    expect(failed.overallStatus).not.toBe("ok");
    const rows = await sql<{ n: number }>("select count(*)::int as n from source_last_good");
    expect(rows[0]?.n ?? 0).toBe(0);
    resetDashboardMemory();
    const retried = (await getDashboard({ refresh: true })).payload;
    expect(retried.meta.last_good_store?.status).toBe("live");
    const written = await sql<{ n: number }>("select count(*)::int as n from source_last_good");
    expect(written[0]?.n ?? 0).toBeGreaterThan(0);
  });

  it("rolls back a deferred failure at COMMIT and keeps the previous rows", async () => {
    const bundle = realShapedBundle();
    h.fetchAllSources.mockResolvedValue(bundle);
    const healthy = (await getDashboard({ refresh: true })).payload;
    expect(healthy.meta.last_good_store?.status).toBe("live");
    const before = await sql<{ n: number; stamp: string }>(
      "select count(*)::int as n, min(updated_at)::text as stamp from source_last_good",
    );
    expect(before[0]?.n ?? 0).toBeGreaterThan(0);

    await sql(`
      create or replace function fail_deferred_commit() returns trigger as $$
      begin
        raise exception 'deferred commit failure';
      end;
      $$ language plpgsql
    `);
    await sql(`
      create constraint trigger fail_deferred_commit
      after insert or update on source_last_good
      deferrable initially deferred
      for each row execute function fail_deferred_commit()
    `);

    const changed = realShapedBundle();
    if (changed.stablecoins.ok) {
      changed.stablecoins = {
        ...changed.stablecoins,
        data: changed.stablecoins.data.map((row, index) =>
          index === 0 ? { ...row, totalCirculatingUSD: { peggedUSD: 77 } } : row,
        ),
      };
      delete changed.stablecoins.inputHash;
    }
    h.fetchAllSources.mockResolvedValue(changed);
    resetDashboardMemory();
    const failed = (await getDashboard({ refresh: true })).payload;
    expect(failed.overallStatus).not.toBe("ok");
    expect(failed.meta.last_good_store?.status).toBe("degraded");
    const after = await sql<{ n: number; stamp: string }>(
      "select count(*)::int as n, min(updated_at)::text as stamp from source_last_good",
    );
    expect(after[0]?.n).toBe(before[0]?.n);
    expect(after[0]?.stamp).toBe(before[0]?.stamp);
    const readable = await sql<{ n: number }>("select count(*)::int as n from source_last_good");
    expect(readable[0]?.n).toBe(before[0]?.n);

    await sql("drop trigger fail_deferred_commit on source_last_good");
    h.fetchAllSources.mockResolvedValue(realShapedBundle());
    resetDashboardMemory();
    const retried = (await getDashboard({ refresh: true })).payload;
    expect(retried.meta.last_good_store?.status).toBe("live");
  });

  it("leaves every source fingerprint unchanged when commit fails, then rewrites only the changed source", async () => {
    const bundle = realShapedBundle();
    h.fetchAllSources.mockResolvedValue(bundle);
    await getDashboard({ refresh: true });
    const before = await sql<{ source_key: string; content_fingerprint: string; fresh_fingerprint: string }>(
      `select p.source_key, p.content_fingerprint, f.content_fingerprint as fresh_fingerprint
         from source_last_good p
         join source_freshness f on f.source_key = p.source_key
        order by p.source_key`,
    );
    expect(before.length).toBeGreaterThan(1);

    const changed = realShapedBundle();
    if (changed.stablecoins.ok) {
      changed.stablecoins = {
        ...changed.stablecoins,
        data: changed.stablecoins.data.map((row, index) =>
          index === 0 ? { ...row, totalCirculatingUSD: { peggedUSD: 321 } } : row,
        ),
      };
      delete changed.stablecoins.inputHash;
    }
    h.fetchAllSources.mockResolvedValue(changed);
    failNextLastGoodCommitForTests("commit");
    resetDashboardMemory();
    const failed = (await getDashboard({ refresh: true })).payload;
    expect(failed.meta.last_good_store?.status).toBe("degraded");
    const afterFail = await sql<{ source_key: string; content_fingerprint: string; fresh_fingerprint: string }>(
      `select p.source_key, p.content_fingerprint, f.content_fingerprint as fresh_fingerprint
         from source_last_good p
         join source_freshness f on f.source_key = p.source_key
        order by p.source_key`,
    );
    expect(afterFail).toEqual(before);

    resetDashboardMemory();
    const retried = (await getDashboard({ refresh: true })).payload;
    expect(retried.meta.last_good_store?.status).toBe("live");
    const afterRetry = await sql<{ source_key: string; content_fingerprint: string }>(
      "select source_key, content_fingerprint from source_last_good order by source_key",
    );
    const changedKeys = afterRetry
      .filter((row) => before.find((item) => item.source_key === row.source_key)?.content_fingerprint !== row.content_fingerprint)
      .map((row) => row.source_key);
    expect(changedKeys).toEqual(["stablecoins"]);
  });

  it("writes again when the same object is mutated after it was saved", async () => {
    const payload = { total: 1 };
    await saveSourceLastGood("mutation-probe", payload, "2027-01-01T00:00:00.000Z");
    payload.total = 2;
    await saveSourceLastGood("mutation-probe", payload, "2027-01-01T00:00:01.000Z");
    const rows = await sql<{ payload: string }>(
      "select payload from source_last_good where source_key = 'mutation-probe'",
    );
    const probe = (typeof rows[0]?.payload === "string" ? JSON.parse(rows[0].payload) : rows[0]?.payload) as { total: number };
    expect(probe.total).toBe(2);
  });
});
