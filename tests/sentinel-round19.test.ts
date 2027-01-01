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
import { resetLocalDbForTests, sql } from "../lib/db";
import { DECISION_SOURCE_REGISTRY, sourceIsIncomplete, staticRequiredMembers } from "../lib/decision-sources";
import { countOverviewDrops, validateSuiRows, validateYieldRows, type FetchBundle } from "../lib/fetch-bundle";
import { loadSourceLastGood, resetLastGoodMemory } from "../lib/last-good-store";
import { OPTIONAL_GRAPHQL_POOL_IDS, readRequiredIdOverrides } from "../lib/required-members";
import { normalizeCoinType } from "../lib/user-index/symbols";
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

async function savedScore(): Promise<number | null> {
  return ((await loadSourceLastGood("decisionSafety"))?.data as { healthyScore?: number | null } | undefined)?.healthyScore ?? null;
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
  delete process.env.HTTP_REPLAY_DIR;
  vi.restoreAllMocks();
});

describe("SENTINEL round 19", () => {
  it("caps a malformed override to the 65.4 baseline instead of showing 79.9 aggressive", async () => {
    h.fetchAllSources.mockResolvedValueOnce(realBundle());
    const healthy = (await getDashboard({})).payload;
    expect(healthy.decision_engine.score).toBe(65.4);
    expect(await savedScore()).toBe(65.4);

    process.env.REQUIRED_ID_OVERRIDES = "{";
    resetDashboardMemory();
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    const payload = (await getDashboard({})).payload;
    expect(payload.overallStatus).toBe("partial");
    expect(payload.decision_engine.confidence).toBe("degraded");
    expect(payload.decision_engine.score).toBe(65.4);
    expect(payload.decision_engine.posture).not.toBe("aggressive");
    expect(payload.sections.pools.warnings).toContain("REQUIRED_ID_OVERRIDES is malformed JSON");
    expect(await savedScore()).toBe(65.4);
  }, 20_000);

  it("rejects unknown and wrong-case override keys with no save", async () => {
    const cases = [
      ['{"unknown:id":"retired"}', "REQUIRED_ID_OVERRIDES key unknown:id is unknown or has the wrong case"],
      ['{"naviPools:sui":"retired"}', "REQUIRED_ID_OVERRIDES key naviPools:sui is unknown or has the wrong case"],
      ['{"naviPools:SUI":"retired"}', "REQUIRED_ID_OVERRIDES cannot retire core NAVI pool naviPools:SUI"],
      ['{"voloVaults:0x6e53ffe5b77a85ff609b0813955866ec98a072e4aaf628108e717143ec907bd8":false}', 'REQUIRED_ID_OVERRIDES value for voloVaults:0x6e53ffe5b77a85ff609b0813955866ec98a072e4aaf628108e717143ec907bd8 must be "retired" or null with a reason string'],
      ["{", "REQUIRED_ID_OVERRIDES is malformed JSON"],
    ] as const;
    for (const [raw, error] of cases) {
      resetLastGoodMemory();
      resetDashboardMemory();
      await sql("delete from source_last_good");
      process.env.REQUIRED_ID_OVERRIDES = raw;
      expect(readRequiredIdOverrides().error).toBe(error);
      h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
      const payload = (await getDashboard({})).payload;
      expect(payload.overallStatus).toBe("partial");
      expect(payload.meta.required_id_override_error).toBe(error);
      expect(payload.sections.pools.warnings).toContain(error);
      expect(await savedScore()).toBeNull();
    }
  }, 40_000);

  it("requires every displayed competitor pool and keeps the other 32 GraphQL ids optional", () => {
    const rows = DECISION_SOURCE_REGISTRY.flatMap((key) => staticRequiredMembers(key).map((id) => `${key}:${id}`));
    expect(rows).toHaveLength(106);
    expect(rows).toContain("yields:0669dd74-a4f9-51e7-aa66-08baf7f71995");
    expect(rows).toContain("yields:a1577bc0-3aab-4501-90f0-3c7d5dd78406");
    expect(rows).toContain("yields:b6965104-01e5-460f-ad18-d634e7d62d90");
    expect(OPTIONAL_GRAPHQL_POOL_IDS).toHaveLength(32);
    const bundle = realBundle();
    expect(bundle.graphqlPools.ok).toBe(true);
    if (!bundle.graphqlPools.ok) throw new Error("graphql");
    const missing = structuredClone(bundle.graphqlPools.data);
    missing.data!.address!.dynamicFields!.nodes = missing.data!.address!.dynamicFields!.nodes!.filter(
      (node) => String(node.value?.json?.id) !== "1",
    );
    expect(sourceIsIncomplete("graphqlPools", { ok: true, data: missing, latencyMs: 1, status: 200 }, { bundle })).toBe(false);
    const malformed = structuredClone(bundle.graphqlPools.data);
    const node = malformed.data!.address!.dynamicFields!.nodes!.find((item) => String(item.value?.json?.id) === "1");
    expect(node?.value?.json).toBeTruthy();
    if (node?.value?.json) node.value.json.supply_balance = { user_state: { size: "bad" } } as never;
    expect(sourceIsIncomplete("graphqlPools", { ok: true, data: malformed, latencyMs: 1, status: 200 }, { bundle })).toBe(true);
  });

  it("treats non-Sui rows as silent filters and malformed rows as source failures", () => {
    const chains = validateSuiRows(
      { ok: true, data: [{ name: "Sui", tvl: 1 }, { name: "Ethereum", tvl: 2 }], latencyMs: 1, status: 200 },
      "chains",
      (row) => row.name === "Sui",
      (row) => typeof row.name === "string" && typeof row.tvl === "number",
    );
    expect(chains.ok).toBe(true);
    expect(chains.ok && chains.filteredCount).toBe(1);
    expect(chains.ok && chains.malformedCount).toBe(0);
    expect(chains.ok && chains.data).toEqual([{ name: "Sui", tvl: 1 }]);

    const badChain = validateSuiRows(
      { ok: true, data: [{ name: "Sui", tvl: 1 }, { tvl: 3 } as { name: string; tvl: number }], latencyMs: 1, status: 200 },
      "chains",
      (row) => row.name === "Sui",
      (row) => typeof row.name === "string" && typeof row.tvl === "number",
    );
    expect(badChain.ok).toBe(false);

    const yields = validateYieldRows({
      ok: true,
      data: { data: [{ chain: "Ethereum", project: "aave", symbol: "USDC", pool: "eth-usdc", poolMeta: null, tvlUsd: 1, apyBase: 1, apyReward: null, apy: 1 }] },
      latencyMs: 1,
      status: 200,
    });
    expect(yields.ok).toBe(true);
    expect(yields.ok && yields.filteredCount).toBe(1);
    expect(yields.ok && yields.malformedCount).toBe(0);

    const badYield = validateYieldRows({
      ok: true,
      data: { data: [{ project: "suilend", symbol: "SSUI", pool: "f57bcee2-9eac-565b-a9a9-88c15e040196", poolMeta: null, tvlUsd: 1, apyBase: 1, apyReward: null, apy: 1 } as never] },
      latencyMs: 1,
      status: 200,
    });
    expect(badYield.ok).toBe(false);

    const fees = countOverviewDrops(
      { ok: true, data: { protocols: [{ slug: "navi-lending", total30d: 1 }, { total30d: 2 }] }, latencyMs: 1, status: 200 },
      "fees",
      ["navi-lending"],
    );
    expect(fees.ok).toBe(false);
    const revenue = countOverviewDrops(
      { ok: true, data: { protocols: [{ slug: "navi-lending", total30d: 1 }, { total30d: 2 }] }, latencyMs: 1, status: 200 },
      "revenue",
      ["navi-lending"],
    );
    expect(revenue.ok).toBe(false);
  });

  it("reports 0 malformed rows on the live HTTP replay", async () => {
    process.env.HTTP_REPLAY_DIR = "tests/fixtures/http-2027-01-01";
    const actual = await vi.importActual<typeof import("../lib/fetch-bundle")>("../lib/fetch-bundle");
    const bundle = await actual.fetchAllSources();
    expect(bundle.chains.ok && bundle.chains.malformedCount).toBe(0);
    expect(bundle.yields.ok && bundle.yields.malformedCount).toBe(0);
    expect(bundle.fees.ok && bundle.fees.malformedCount).toBe(0);
    expect(bundle.revenue.ok && bundle.revenue.malformedCount).toBe(0);
    expect(bundle.yields.ok && bundle.yields.filteredCount).toBe(19608);
  }, 60_000);

  it("leaves last_good_utc null when Postgres is missing", async () => {
    h.fetchAllSources.mockResolvedValueOnce(positiveMacro(realBundle()));
    const payload = (await getDashboard({})).payload;
    expect(payload.meta.last_good_store?.durable).toBe(false);
    expect(payload.meta.last_good_utc).toBeNull();
  }, 20_000);

  it("normalizes a top-level vector generic", () => {
    expect(normalizeCoinType("vector<0x2::sui::SUI>")).toBe(
      "vector<0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI>",
    );
  });
});
