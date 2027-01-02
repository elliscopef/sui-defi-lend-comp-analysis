import {
  applyLastGood,
  applyUserIndex,
  buildDashboardPayload,
  markStale,
  refreshPoolDerivedMetrics,
  rescoreDecisionFromPayload,
  type DecisionSafetyMemory,
} from "./build-payload";
import { fetchAllSources, type FetchBundle } from "./fetch-bundle";
import {
  DECISION_SOURCE_REGISTRY,
  missingStaticRequiredMembers,
  registryStatus,
  rejectEmptySources,
  type RequiredAbsenceState,
} from "./decision-sources";
import { parseFiniteNumber } from "./finite";
import type { FetchResult } from "./http";
import { storeDurability } from "./db";
import {
  abortRefreshWrites,
  beginRefreshWrites,
  commitRefreshWrites,
  loadSourceLastGood,
  preloadLastGood,
  persistSuccessfulSources,
  restoreFailedSources,
  saveSourceLastGood,
} from "./last-good-store";
import { isPersistablePriceMap, mergeCoinPrices } from "./price-fallback";
import { normalizeCoinType } from "./user-index/symbols";
import { readRequiredIdOverrides, REQUIRED_YIELD_POOL_IDS } from "./required-members";
import { replayEnabled } from "./http-replay";
import { onSourceModeChange, syncSourceMode, type SourceMode } from "./source-mode";
import { assertNoReplayInProduction } from "./replay-guard";
import { ensureUserIndexStarted } from "./user-index/store";
import type { DashboardPayload, PoolRow, ProtocolRow } from "./types";

const TTL_MS = 300_000;
const COOLDOWN_MS = 10_000;

let cache: { payload: DashboardPayload; storedAt: number; sourceMode: SourceMode } | null = null;
let inflight: Promise<DashboardPayload> | null = null;
let lastManualAt = 0;

const SOURCE_KEYS = [
  "chains",
  "historicalChainTvl",
  "stablecoins",
  "dexs",
  "suiPrice",
  "suiPct1d",
  "suiPct7d",
  "wormhole7d",
  "wormhole30d",
  "bridgeAggregators",
  "fees",
  "revenue",
  "yields",
  "merklOpportunities",
  "merklCampaigns",
  "naviPools",
  "naviStats",
  "graphqlUsers",
  "graphqlPools",
  "onchainPools",
  "coinPrices",
  "voloVaults",
] as const;

export function getCachedPayload(): DashboardPayload | null {
  return cache?.payload ?? null;
}

export function cacheAgeMs(): number {
  return cache ? Date.now() - cache.storedAt : Number.POSITIVE_INFINITY;
}

export function resetRefreshCooldownForTests(): void {
  if (process.env.VITEST !== "true") throw new Error("cooldown reset is test-only");
  lastManualAt = 0;
}

export function resetDashboardMemory(): void {
  cache = null;
  inflight = null;
  lastManualAt = 0;
  memoryAbsence = {};
  decisionMemory = { healthyScore: null, healthyPosture: null, guardrails: [] };
}

function sourceEntries(bundle: FetchBundle): Array<[string, FetchResult<unknown>]> {
  const entries: Array<[string, FetchResult<unknown>]> = SOURCE_KEYS.map((key) => [
    key,
    bundle[key] as FetchResult<unknown>,
  ]);
  for (const [slug, result] of Object.entries(bundle.protocols)) {
    entries.push([`protocol:${slug}`, result as FetchResult<unknown>]);
  }
  return entries;
}

async function restoreBundle(bundle: FetchBundle): Promise<{ bundle: FetchBundle; staleKeys: string[] }> {
  const flat: Record<string, unknown> = {};
  for (const [key, result] of sourceEntries(bundle)) flat[key] = result;
  const restored = await restoreFailedSources(flat, Object.keys(flat));
  const next: FetchBundle = { ...bundle, protocols: { ...bundle.protocols } };
  for (const key of SOURCE_KEYS) {
    (next as unknown as Record<string, unknown>)[key] = restored.bundle[key];
  }
  for (const slug of Object.keys(bundle.protocols)) {
    const restoredProtocol = restored.bundle[`protocol:${slug}`] as FetchResult<unknown> | undefined;
    if (restoredProtocol) next.protocols[slug] = restoredProtocol as FetchBundle["protocols"][string];
  }
  return { bundle: next, staleKeys: restored.staleKeys };
}

function markRestoredStale(payload: DashboardPayload, staleKeys: string[]): DashboardPayload {
  if (!staleKeys.length) return payload;
  const stale = new Set(staleKeys);
  if (payload.sections.pools.data) {
    payload.sections.pools.data = payload.sections.pools.data.map((row: PoolRow) => {
      const naviStale = row.protocol_id === "navi" && stale.has("naviPools");
      const competitorStale = row.protocol_id !== "navi" && (stale.has("yields") || stale.has("onchainPools"));
      return naviStale || competitorStale ? markStale(row) : row;
    });
    if ([...stale].some((k) => k === "naviPools" || k === "yields" || k === "onchainPools")) {
      payload.sections.pools.status = "degraded";
      payload.sections.pools.warnings = [
        ...(payload.sections.pools.warnings ?? []),
        "Stale: pool rows restored from persisted last-good source data",
      ];
    }
  }
  if (payload.sections.protocols.data) {
    const slugById: Record<string, string> = {
      navi: "navi-lending",
      suilend: "suilend",
      fluid: "fluid-lending",
      current: "current-lending",
    };
    let changed = false;
    payload.sections.protocols.data = payload.sections.protocols.data.map((row: ProtocolRow) => {
      if (stale.has(`protocol:${slugById[row.id]}`)) {
        changed = true;
        return markStale(row);
      }
      return row;
    });
    if (changed) {
      payload.sections.protocols.status = "degraded";
      payload.sections.protocols.warnings = [
        ...(payload.sections.protocols.warnings ?? []),
        "Stale: protocol rows restored from persisted last-good source data",
      ];
    }
  }
  if (payload.sections.macro.data) {
    const macro = payload.sections.macro.data;
    const next = { ...macro };
    let macroChanged = false;
    const staleField = <K extends keyof typeof next>(key: K) => {
      next[key] = markStale(next[key]);
      macroChanged = true;
    };
    if (stale.has("chains")) staleField("chain_tvl_usd");
    if (stale.has("historicalChainTvl")) {
      staleField("chain_tvl_7d_pct");
      staleField("chain_tvl_30d_pct");
    }
    if (stale.has("stablecoins")) {
      staleField("stablecoin_supply_usd");
      staleField("stablecoin_30d_pct");
      staleField("stablecoin_30d_usd_delta");
      staleField("bridged_stablecoin_usd");
      staleField("bridged_stablecoin_30d_pct");
    }
    if (stale.has("suiPrice")) staleField("sui_price_usd");
    if (stale.has("suiPct1d")) staleField("sui_price_24h_pct");
    if (stale.has("suiPct7d")) staleField("sui_price_7d_pct");
    if (stale.has("dexs")) {
      staleField("dex_volume_24h_usd");
      staleField("dex_volume_7d_pct");
    }
    if (macroChanged) {
      payload.sections.macro.data = next;
      payload.sections.macro.status = "degraded";
    }
  }
  if (payload.sections.macro.data && stale.has("bridgeAggregators")) {
    const macro = payload.sections.macro.data;
    payload.sections.macro.data = {
      ...macro,
      bridge_aggregator_volume_7d_usd: markStale(macro.bridge_aggregator_volume_7d_usd),
      bridge_aggregator_volume_30d_usd: markStale(macro.bridge_aggregator_volume_30d_usd),
    };
    payload.sections.macro.status = "degraded";
    payload.sections.macro.warnings = [
      ...(payload.sections.macro.warnings ?? []),
      "Stale: bridge aggregator volume restored from persisted last-good source data",
    ];
  }
  if (payload.sections.macro.data && (stale.has("wormhole7d") || stale.has("wormhole30d"))) {
    const macro = payload.sections.macro.data;
    payload.sections.macro.data = {
      ...macro,
      net_bridge_flow_7d_usd: stale.has("wormhole7d") ? markStale(macro.net_bridge_flow_7d_usd) : macro.net_bridge_flow_7d_usd,
      net_bridge_flow_30d_usd: stale.has("wormhole30d") ? markStale(macro.net_bridge_flow_30d_usd) : macro.net_bridge_flow_30d_usd,
      wormhole_in_7d_usd: stale.has("wormhole7d") ? markStale(macro.wormhole_in_7d_usd) : macro.wormhole_in_7d_usd,
      wormhole_out_7d_usd: stale.has("wormhole7d") ? markStale(macro.wormhole_out_7d_usd) : macro.wormhole_out_7d_usd,
    };
    payload.sections.macro.status = "degraded";
    payload.sections.macro.warnings = [
      ...(payload.sections.macro.warnings ?? []),
      "Stale: Wormhole bridge flow restored from persisted last-good source data",
    ];
  }
  if (payload.sections.protocols.data && (stale.has("revenue") || stale.has("fees"))) {
    payload.sections.protocols.data = payload.sections.protocols.data.map((row: ProtocolRow) => ({
      ...row,
      revenue_30d_usd: stale.has("revenue") ? markStale(row.revenue_30d_usd) : row.revenue_30d_usd,
      revenue_share_pct: stale.has("revenue") ? markStale(row.revenue_share_pct) : row.revenue_share_pct,
      subsidy_to_revenue_ratio: stale.has("revenue") ? markStale(row.subsidy_to_revenue_ratio) : row.subsidy_to_revenue_ratio,
      fees_30d_usd: stale.has("fees") ? markStale(row.fees_30d_usd) : row.fees_30d_usd,
    }));
    payload.sections.protocols.status = "degraded";
    payload.sections.protocols.warnings = [
      ...(payload.sections.protocols.warnings ?? []),
      "Stale: revenue or fee inputs restored from persisted last-good source data",
    ];
  }
  if (payload.sections.subsidies.data && (stale.has("merklCampaigns") || stale.has("merklOpportunities"))) {
    payload.sections.subsidies.data = markStale(payload.sections.subsidies.data);
    payload.sections.subsidies.status = "degraded";
  }
  if (
    payload.sections.users.data &&
    ["graphqlUsers", "graphqlPools", "naviStats"].some((k) => stale.has(k))
  ) {
    payload.sections.users.data = markStale(payload.sections.users.data);
    payload.sections.users.status = "degraded";
    payload.sections.users.warnings = [
      ...(payload.sections.users.warnings ?? []),
      "Stale: user counts restored from persisted last-good source data",
    ];
  }
  if (stale.has("coinPrices") && payload.sections.pools.data) {
    payload.sections.pools.status = "degraded";
  }
  const sourceHit: Record<string, string[]> = {
    navi_mcp: ["naviPools", "naviStats", "voloVaults"],
    defillama: ["chains", "historicalChainTvl", "stablecoins", "yields", "fees", "revenue", "protocol:navi-lending", "protocol:suilend", "protocol:fluid-lending", "protocol:current-lending"],
    merkl: ["merklCampaigns", "merklOpportunities"],
    sui_rpc: ["graphqlUsers", "graphqlPools"],
    wormhole: ["wormhole7d", "wormhole30d"],
    sui_reserves: ["onchainPools", "coinPrices"],
  };
  payload.meta.sources = payload.meta.sources.map((s) =>
    (sourceHit[s.key] ?? []).some((k) => stale.has(k)) ? { ...s, status: "stale" } : s,
  );
  payload.meta.served_from_last_good = true;
  payload.overallStatus = payload.overallStatus === "ok" ? "partial" : payload.overallStatus;
  return payload;
}

function finalizeStatus(payload: DashboardPayload, previous: DashboardPayload | null): DashboardPayload {
  const degraded = Object.values(payload.sections).some((section) => section.status !== "ok");
  const used = Object.values(payload.sections).some((section) =>
    (section.warnings ?? []).some((w) => w.startsWith("Stale:")),
  );
  payload.meta.served_from_last_good = Boolean(payload.meta.served_from_last_good || used);
  payload.meta.last_good_utc = payload.meta.served_from_last_good
    ? previous?.valuationTimestampUtc ?? null
    : null;
  if (degraded || payload.meta.served_from_last_good) {
    if (payload.overallStatus === "ok") payload.overallStatus = "partial";
    payload.meta.refresh = {
      ...payload.meta.refresh,
      status: payload.overallStatus === "error" ? "failed" : "partial_failure",
    };
  }
  if (used) {
    payload.meta.sources = payload.meta.sources.map((s) =>
      s.status === "unavailable"
        ? { ...s, status: "stale", last_success_utc: previous?.valuationTimestampUtc ?? s.last_success_utc }
        : s,
    );
  }
  return payload;
}

function coinMatches(poolCoin: string | null | undefined, staleCoins: string[]): boolean {
  if (!poolCoin) return false;
  const normalized = normalizeCoinType(poolCoin) ?? poolCoin;
  return staleCoins.some((coin) => (normalizeCoinType(coin) ?? coin) === normalized);
}

/** Retained (last-good) coins that price at least one displayed pool row. */
export function usedStaleCoins(rows: PoolRow[] | null | undefined, staleCoins: string[]): string[] {
  if (!rows?.length) return [];
  return staleCoins.filter((coin) => rows.some((row) => coinMatches(row.coin_type, [coin])));
}

async function reconcilePrices(
  bundle: FetchBundle,
): Promise<{ bundle: FetchBundle; stale: boolean; staleCoins: string[] }> {
  const saved = await loadSourceLastGood("coinPrices");
  const savedPrices = (saved?.data ?? null) as Record<string, number> | null;
  const freshPrices = bundle.coinPrices.ok ? bundle.coinPrices.data : null;
  const merged = mergeCoinPrices(freshPrices, savedPrices);
  if (merged.freshCoins.length > 0 && isPersistablePriceMap(merged.prices)) {
    await saveSourceLastGood("coinPrices", merged.prices, new Date().toISOString());
  }
  return {
    bundle: {
      ...bundle,
      coinPrices: Object.keys(merged.prices).length
        ? { ok: true, data: merged.prices, latencyMs: bundle.coinPrices.latencyMs, status: bundle.coinPrices.status ?? 200 }
        : bundle.coinPrices,
    },
    stale: merged.merged || !bundle.coinPrices.ok,
    staleCoins: merged.staleCoins,
  };
}

async function restorePoolUsdFromStore(payload: DashboardPayload): Promise<DashboardPayload> {
  const saved = await loadSourceLastGood("poolRows");
  const previousRows = Array.isArray(saved?.data) ? (saved?.data as PoolRow[]) : null;
  if (!previousRows || !payload.sections.pools.data) return payload;
  // Fill USD on rows that are still displayed. Do not splice pools that the absence check already dropped.
  payload.sections.pools.data = payload.sections.pools.data.map((row) => {
    if (row.protocol_id === "navi" || row.supplied_usd.value !== null) return row;
    const prev = previousRows.find((item) => item.pool_id === row.pool_id);
    if (!prev || prev.supplied_usd.value === null) return row;
    return {
      ...row,
      supplied_usd: { ...prev.supplied_usd, provenance: "stale" },
      borrows_usd: prev.borrows_usd.value !== null ? { ...prev.borrows_usd, provenance: "stale" } : row.borrows_usd,
      net_available_usd:
        prev.net_available_usd.value !== null ? { ...prev.net_available_usd, provenance: "stale" } : row.net_available_usd,
    };
  });
  return payload;
}

const BALANCED_BAND_TOP = 54.9;

export function runtimeFlags(): string[] {
  const flags: string[] = [];
  if (process.env.HTTP_REPLAY_DIR?.trim()) flags.push(`HTTP_REPLAY_DIR=${process.env.HTTP_REPLAY_DIR.trim()}`);
  if (process.env.VITEST === "true") flags.push("VITEST=true");
  if (process.env.ALLOW_NULL_OPTIONAL_FEE_REVENUE === "false") flags.push("ALLOW_NULL_OPTIONAL_FEE_REVENUE=false");
  if (process.env.REQUIRED_ID_OVERRIDES?.trim()) flags.push("REQUIRED_ID_OVERRIDES=set");
  return flags;
}

let startupLogged = false;
function logStartupEnv(): void {
  if (startupLogged) return;
  startupLogged = true;
  const overrides = readRequiredIdOverrides();
  console.info("NAVI Intel startup", {
    overrides: overrides.active,
    overrideError: overrides.error,
    flags: runtimeFlags(),
  });
}

/** Last display rule. Only degraded, partial, not-ok, and last-good or exception fallbacks are clamped. */
export function clampDisplayPayload(
  payload: DashboardPayload,
  opts: { fallback?: boolean } = {},
): DashboardPayload {
  const fallback = Boolean(opts.fallback || payload.meta.served_from_last_good);
  const degraded = payload.decision_engine.confidence === "degraded";
  if (payload.overallStatus === "ok" && !degraded && !fallback) {
    return payload;
  }
  const score = payload.decision_engine.score;
  const posture = payload.decision_engine.posture;
  return {
    ...payload,
    decision_engine: {
      ...payload.decision_engine,
      confidence: payload.decision_engine.confidence === "degraded" || payload.overallStatus !== "ok" ? "degraded" : payload.decision_engine.confidence,
      score: score !== null && score > BALANCED_BAND_TOP ? BALANCED_BAND_TOP : score,
      posture: posture === "aggressive" || posture === "selective_offense" ? "balanced" : posture,
    },
  };
}

export function attachStoreHealth(
  payload: DashboardPayload,
  storeStatus: "live" | "degraded",
  savedAt: string | null,
): DashboardPayload {
  const durability = storeDurability();
  // Only claim a save time when the store is healthy and durable; otherwise nothing was reliably saved.
  const reportedSavedAt = storeStatus === "live" && durability.durable ? savedAt : null;
  payload.meta.last_good_store = {
    durable: durability.durable && storeStatus === "live",
    kind: durability.kind,
    status: storeStatus,
    saved_at_utc: reportedSavedAt,
  };
  payload.meta.sources = [
    ...payload.meta.sources.filter((s) => s.key !== "last_good_store"),
    {
      key: "last_good_store",
      name: "Last-good store",
      status: storeStatus === "live" && durability.durable ? "live" : "partial",
      last_success_utc: reportedSavedAt,
      cache_age_s: 0,
      latency_ms: 0,
      freshness_window_s: 0,
      error: storeStatus === "degraded" ? "Last-good store unavailable; serving fresh source data" : null,
      fallback: durability.durable
        ? `Durable ${durability.kind}`
        : "Last-good store is not durable",
      endpoints: [],
      fields: ["per-source last-good snapshots"],
    },
  ];
  if (storeStatus === "degraded" && payload.overallStatus === "ok") payload.overallStatus = "partial";
  // Missing or unreachable storage cannot keep a healthy baseline, so confidence must degrade.
  if (storeStatus === "degraded" || ((process.env.DATABASE_URL?.trim() ?? "") !== "" && !durability.durable) || (
    process.env.NODE_ENV === "production" &&
    process.env.VITEST !== "true" &&
    !durability.durable
  )) {
    payload.decision_engine = { ...payload.decision_engine, confidence: "degraded" };
    if (payload.overallStatus === "ok") payload.overallStatus = "partial";
  }
  if (!durability.durable && !payload.meta.served_from_last_good) payload.meta.last_good_utc = null;
  if (durability.durable && storeStatus === "live" && reportedSavedAt && !payload.meta.served_from_last_good && payload.overallStatus === "ok") {
    payload.meta.last_good_utc = reportedSavedAt;
  }
  return payload;
}

async function pull(trigger: "manual" | "auto" | "initial"): Promise<DashboardPayload> {
  try {
    return await buildFreshPayload(trigger);
  } catch (err) {
    if (cache?.payload) {
      const stale = applyUserIndex({
        ...markStale(cache.payload),
        overallStatus: "partial",
        meta: {
          ...cache.payload.meta,
          served_from_last_good: true,
          last_good_utc: cache.payload.valuationTimestampUtc,
          refresh: { ...cache.payload.meta.refresh, status: "partial_failure", trigger },
        },
      });
      stale.decision_engine = { ...stale.decision_engine, confidence: "degraded" };
      const clamped = clampDisplayPayload(stale, { fallback: true });
      cache = { payload: clamped, storedAt: Date.now(), sourceMode: syncSourceMode() };
      return clamped;
    }
    throw err;
  }
}

const POOL_ABSENCE_RUNS = 3;
let memoryAbsence: Record<string, number> = {};
let memoryAbsenceMode: SourceMode | null = null;
let decisionMemory: DecisionSafetyMemory = { healthyScore: null, healthyPosture: null, guardrails: [] };
let decisionMemoryMode: SourceMode | null = null;

onSourceModeChange(() => {
  cache = null;
  inflight = null;
  memoryAbsence = {};
  memoryAbsenceMode = null;
  decisionMemory = { healthyScore: null, healthyPosture: null, guardrails: [] };
  decisionMemoryMode = null;
});

async function loadDecisionMemory(): Promise<{ memory: DecisionSafetyMemory; degraded: boolean }> {
  try {
    const saved = await loadSourceLastGood("decisionSafety");
    if (saved?.data && typeof saved.data === "object" && saved.sourceMode === syncSourceMode()) {
      const data = saved.data as DecisionSafetyMemory;
      decisionMemoryMode = saved.sourceMode;
      decisionMemory = {
        healthyScore: typeof data.healthyScore === "number" ? data.healthyScore : null,
        healthyPosture: data.healthyPosture ?? null,
        guardrails: Array.isArray(data.guardrails) ? data.guardrails : [],
      };
    }
    if (decisionMemoryMode !== syncSourceMode()) {
      decisionMemory = { healthyScore: null, healthyPosture: null, guardrails: [] };
      decisionMemoryMode = syncSourceMode();
    }
    return { memory: decisionMemory, degraded: false };
  } catch {
    if (decisionMemoryMode !== syncSourceMode()) {
      return { memory: { healthyScore: null, healthyPosture: null, guardrails: [] }, degraded: true };
    }
    return { memory: decisionMemory, degraded: true };
  }
}

/**
 * p4b (NAVI subsidy-to-revenue) is normally unavailable on a healthy run because
 * NAVI native subsidy is not a confirmed Merkl daily burn. Every other decision
 * input is present on a healthy real payload. A null value outside this list,
 * or any stale/restored input, blocks saving the healthy baseline.
 */
const ALLOW_MISSING_DECISION_INPUTS = new Set(["p4b"]);

function decisionInputsComplete(payload: DashboardPayload): boolean {
  if (payload.meta.served_from_last_good) return false;
  const inputsComplete = payload.decision_engine.pillars.every((pillar) =>
    pillar.sub_metrics.every((item) => {
      const provenance = item.input_value.provenance;
      if (provenance === "stale") return false;
      if (item.input_value.value === null || provenance === "unavailable") {
        return ALLOW_MISSING_DECISION_INPUTS.has(item.id);
      }
      if (!Number.isFinite(item.input_value.value)) return false;
      return provenance === "live" || provenance === "estimated";
    }),
  );
  const feesFresh = (payload.sections.protocols.data ?? []).every(
    (row) =>
      parseFiniteNumber(row.fees_30d_usd.value) !== null &&
      row.fees_30d_usd.provenance !== "stale" &&
      parseFiniteNumber(row.revenue_30d_usd.value) !== null &&
      row.revenue_30d_usd.provenance !== "stale",
  );
  const chainTvlLive = parseFiniteNumber(payload.sections.macro.data?.chain_tvl_usd.value) !== null;
  return inputsComplete && feesFresh && chainTvlLive;
}

/**
 * Single save choke point. A baseline is written only for a fully healthy run:
 * overall ok, confidence not degraded, every data source live, and every
 * decision input except p4b a finite number. The last-good store's own
 * durability badge is excluded: tests use in-memory PGlite, and a degraded
 * store already forces overallStatus to partial before this check.
 */
export function baselineMayBeSaved(payload: DashboardPayload, registryHealthyRun: boolean): boolean {
  if (!registryHealthyRun) return false;
  if (payload.meta.source_mode === "replay") return false;
  if (payload.overallStatus !== "ok") return false;
  if (payload.decision_engine.confidence === "degraded") return false;
  if (payload.meta.served_from_last_good) return false;
  if (Object.values(payload.sections).some((section) => section.status !== "ok")) return false;
  const unrestored = payload.meta.sources.every(
    (source) => source.key === "last_good_store" || source.status === "live",
  );
  if (!unrestored) return false;
  return decisionInputsComplete(payload);
}

function liveMacroClearsG1(payload: DashboardPayload): boolean {
  const macro = payload.sections.macro.data;
  if (!macro) return false;
  const stable = macro.stablecoin_30d_pct;
  const bridge = macro.net_bridge_flow_30d_usd;
  if (stable.value === null || bridge.value === null) return false;
  if (stable.provenance === "stale" || bridge.provenance === "stale") return false;
  if (stable.provenance === "unavailable" || bridge.provenance === "unavailable") return false;
  return !(stable.value < -5 && bridge.value < 0);
}

let registryHealthy = false;

async function saveDecisionMemory(
  payload: DashboardPayload,
  previous: DecisionSafetyMemory,
): Promise<boolean> {
  const complete = baselineMayBeSaved(payload, registryHealthy);
  let guardrails = complete
    ? payload.decision_engine.guardrail_overrides
    : [
        ...payload.decision_engine.guardrail_overrides,
        ...previous.guardrails.filter(
          (held) => !payload.decision_engine.guardrail_overrides.some((item) => item.id === held.id),
        ),
      ];
  if (liveMacroClearsG1(payload)) {
    guardrails = guardrails.filter((item) => item.id !== "G1");
  }
  const next: DecisionSafetyMemory = {
    healthyScore: complete ? payload.decision_engine.score : previous.healthyScore,
    healthyPosture: complete ? payload.decision_engine.posture : previous.healthyPosture,
    guardrails,
  };
  decisionMemory = next;
  decisionMemoryMode = syncSourceMode();
  try {
    await saveSourceLastGood("decisionSafety", next, new Date().toISOString());
    return false;
  } catch {
    return true;
  }
}

async function dropAbsentPools(
  merged: DashboardPayload,
  freshIds: Set<string>,
  fetched: FetchBundle,
): Promise<{ payload: DashboardPayload; degraded: boolean }> {
  const healthy = fetched.yields.ok && fetched.naviPools.ok && fetched.onchainPools.ok;
  if (!healthy || !merged.sections.pools.data) return { payload: merged, degraded: false };
  let degraded = false;
  let counts = memoryAbsenceMode === syncSourceMode() ? memoryAbsence : {};
  try {
    const saved = await loadSourceLastGood("poolAbsence");
    if (saved?.data && typeof saved.data === "object" && saved.sourceMode === syncSourceMode()) {
      counts = saved.data as Record<string, number>;
    }
  } catch {
    degraded = true;
    counts = memoryAbsenceMode === syncSourceMode() ? memoryAbsence : {};
  }
  const next: Record<string, number> = {};
  const requiredPoolIds = new Set<string>([...REQUIRED_YIELD_POOL_IDS, ...Array.from({ length: 35 }, (_, id) => `navi-${id}`)]);
  const kept = merged.sections.pools.data.filter((row) => {
    if (freshIds.has(row.pool_id)) return true;
    // Required pools never age out. Retirement is only via REQUIRED_ID_OVERRIDES.
    if (requiredPoolIds.has(row.pool_id)) {
      degraded = true;
      return true;
    }
    const count = (counts[row.pool_id] ?? 0) + 1;
    if (count >= POOL_ABSENCE_RUNS) return false;
    next[row.pool_id] = count;
    return true;
  });
  memoryAbsence = next;
  memoryAbsenceMode = syncSourceMode();
  try {
    await saveSourceLastGood("poolAbsence", next, new Date().toISOString());
  } catch {
    degraded = true;
  }
  merged.sections.pools.data = kept;
  return { payload: merged, degraded };
}

async function loadRequiredAbsence(): Promise<RequiredAbsenceState> {
  try {
    const saved = await loadSourceLastGood("requiredAbsence");
    const data = saved?.data as { schema?: number; missingSince?: Record<string, string>; delisted?: unknown } | undefined;
    // be4d3ab stored auto-delist flags. Drop that schema so a laundered flag cannot survive startup.
    if (!data || data.schema !== 2 || Array.isArray(data.delisted)) {
      const cleared: RequiredAbsenceState = { schema: 2, missingSince: {} };
      await saveSourceLastGood("requiredAbsence", cleared, new Date().toISOString()).catch(() => undefined);
      return cleared;
    }
    return { schema: 2, missingSince: data.missingSince && typeof data.missingSince === "object" ? data.missingSince : {} };
  } catch {
    return { schema: 2, missingSince: {} };
  }
}

function missingRequiredNow(bundle: FetchBundle): string[] {
  const missing: string[] = [];
  for (const key of DECISION_SOURCE_REGISTRY) {
    const result = key.startsWith("protocol:")
      ? bundle.protocols[key.slice("protocol:".length)]
      : (bundle as unknown as Record<string, { ok: boolean; data?: unknown }>)[key];
    if (!result?.ok) continue;
    try {
      for (const member of missingStaticRequiredMembers(key, result.data)) missing.push(`${key}:${member}`);
    } catch {
      missing.push(`${key}:malformed`);
    }
  }
  return missing;
}

async function trackRequiredAbsence(bundle: FetchBundle, state: RequiredAbsenceState): Promise<RequiredAbsenceState> {
  const now = new Date().toISOString();
  // A full NAVI outage cannot prove the core pool returned, so keep the absence record and its timestamp.
  if (!bundle.naviPools.ok) return state;
  const missing = missingRequiredNow(bundle).filter((member) => member.startsWith("naviPools:"));
  const next: RequiredAbsenceState = { schema: 2, missingSince: {} };
  for (const member of missing) next.missingSince[member] = state.missingSince[member] ?? now;
  try {
    await saveSourceLastGood("requiredAbsence", next, now);
  } catch {
    // The warning still uses the in-memory absence time if the store write fails.
  }
  return next;
}

export function corePoolMissingWarnings(state: RequiredAbsenceState): string[] {
  return Object.entries(state.missingSince).map(([member, since]) => {
    const id = member.slice("naviPools:".length);
    const coin = id === "0" ? "SUI" : id === "10" ? "USDC" : id === "34" ? "USDSUI" : id;
    return `Core pool missing: ${coin} since ${since}`;
  });
}

async function buildFreshPayload(trigger: "manual" | "auto" | "initial"): Promise<DashboardPayload> {
  const previousDecision = decisionMemory;
  const previousDecisionMode = decisionMemoryMode;
  const previousAbsence = memoryAbsence;
  const previousAbsenceMode = memoryAbsenceMode;
  const previousCache = cache;
  beginRefreshWrites();
  let built: DashboardPayload | null = null;
  try {
    await preloadLastGood();
    built = await buildFreshPayloadUncommitted(trigger);
    await commitRefreshWrites();
    return built;
  } catch (error) {
    abortRefreshWrites();
    decisionMemory = previousDecision;
    decisionMemoryMode = previousDecisionMode;
    memoryAbsence = previousAbsence;
    memoryAbsenceMode = previousAbsenceMode;
    if (!built) {
      if (previousCache) {
        const stale = clampDisplayPayload(
          attachStoreHealth(
            {
              ...previousCache.payload,
              overallStatus: "partial",
              decision_engine: { ...previousCache.payload.decision_engine, confidence: "degraded" },
            },
            "degraded",
            null,
          ),
          { fallback: true },
        );
        cache = { payload: stale, storedAt: Date.now(), sourceMode: syncSourceMode() };
      } else {
        cache = null;
      }
      throw error;
    }
    const degraded = clampDisplayPayload(
      attachStoreHealth(
        {
          ...built,
          overallStatus: "partial",
          decision_engine: { ...built.decision_engine, confidence: "degraded" },
        },
        "degraded",
        null,
      ),
    );
    cache = { payload: degraded, storedAt: Date.now(), sourceMode: syncSourceMode() };
    return degraded;
  }
}

async function buildFreshPayloadUncommitted(trigger: "manual" | "auto" | "initial"): Promise<DashboardPayload> {
  const rawFetched = await fetchAllSources();
  const aged = await trackRequiredAbsence(rawFetched, await loadRequiredAbsence());
  const freshPriceCoins =
    rawFetched.coinPrices.ok && rawFetched.coinPrices.data && typeof rawFetched.coinPrices.data === "object"
      ? Object.keys(rawFetched.coinPrices.data)
      : [];
  const fetched = rejectEmptySources(rawFetched);
  const fetchedAt = new Date().toISOString();
  registryHealthy = false;
  let storeStatus: "live" | "degraded" = "live";
  let working = fetched;
  let staleKeys: string[] = [];
  let staleCoins: string[] = [];
  try {
    const priced = await reconcilePrices(fetched);
    working = priced.bundle;
    staleCoins = priced.staleCoins;
    if (priced.stale) staleKeys.push("coinPrices");
    const entries = sourceEntries(fetched).filter(([key]) => key !== "coinPrices");
    await persistSuccessfulSources(entries, fetchedAt);
    const restored = await restoreBundle(working);
    working = restored.bundle;
    staleKeys = [...new Set([...staleKeys, ...restored.staleKeys])];
  } catch {
    storeStatus = "degraded";
    working = fetched;
  }

  let built: DashboardPayload;
  try {
    built = buildDashboardPayload(working, trigger);
  } catch {
    built = buildDashboardPayload(rejectEmptySources({ ...working, yields: { ok: false, error: "yields parse threw", latencyMs: 0, status: 200 } }), trigger);
    built.overallStatus = "partial";
    built.decision_engine = { ...built.decision_engine, confidence: "degraded" };
  }
  // A retained price for a coin no displayed pool uses (e.g. a delisted asset) is not a stale dashboard.
  // When the price source itself failed, stay conservative and keep the coinPrices stale flag.
  // A partial fresh map marks stale only the pools whose coin was missing from that fresh map.
  if (rawFetched.coinPrices.ok) {
    const freshCanonical = new Set(freshPriceCoins.map((coin) => normalizeCoinType(coin) ?? coin));
    staleCoins = (built.sections.pools.data ?? [])
      .map((row) => row.coin_type)
      .filter((coin): coin is string => Boolean(coin))
      .filter((coin) => !freshCanonical.has(normalizeCoinType(coin) ?? coin));
  }
  staleCoins = usedStaleCoins(built.sections.pools.data, staleCoins);
  if (fetched.coinPrices.ok && !staleCoins.length) {
    staleKeys = staleKeys.filter((key) => key !== "coinPrices");
  } else if (rawFetched.coinPrices.ok && staleCoins.length) {
    staleKeys = staleKeys.filter((key) => key !== "coinPrices");
  }
  const fresh = markRestoredStale(built, staleKeys);
  if (staleCoins.length && fresh.sections.pools.data) {
    fresh.sections.pools.data = fresh.sections.pools.data.map((row) =>
      row.protocol_id !== "navi" && coinMatches(row.coin_type, staleCoins) ? markStale(row) : row,
    );
    fresh.sections.pools.status = "degraded";
    fresh.sections.pools.warnings = [
      ...(fresh.sections.pools.warnings ?? []),
      `Stale: last-good prices kept for ${staleCoins.length} coin(s)`,
    ];
  }
  if (!fetched.graphqlUsers.ok || !fetched.graphqlPools.ok || !fetched.naviStats.ok) {
    if (fresh.sections.users.data) fresh.sections.users.data = markStale(fresh.sections.users.data);
    fresh.sections.users.status = "degraded";
    fresh.sections.users.warnings = [
      ...(fresh.sections.users.warnings ?? []),
      "Stale: user sources failed",
    ];
  }
  let previous = cache?.payload ?? null;
  if (!previous) {
    try {
      const savedRows = await loadSourceLastGood("poolRows");
      if (Array.isArray(savedRows?.data)) {
        previous = {
          ...fresh,
          sections: {
            ...fresh.sections,
            pools: {
              ...fresh.sections.pools,
              data: savedRows.data as PoolRow[],
              fetchedAt: savedRows.fetchedAt,
            },
          },
        };
      }
    } catch {
      storeStatus = "degraded";
    }
  }
  const freshPoolIds = new Set((fresh.sections.pools.data ?? []).map((row) => row.pool_id));
  let merged = finalizeStatus(applyUserIndex(applyLastGood(fresh, previous)), previous);
  const absence = await dropAbsentPools(merged, freshPoolIds, fetched);
  merged = absence.payload;
  if (absence.degraded) storeStatus = "degraded";
  try {
    merged = await restorePoolUsdFromStore(merged);
    const competitorUsdReady = (merged.sections.pools.data ?? [])
      .filter((row) => row.protocol_id !== "navi")
      .every((row) => row.supplied_usd.value !== null);
    if (competitorUsdReady && merged.sections.pools.data) {
      await saveSourceLastGood("poolRows", merged.sections.pools.data, fetchedAt);
    }
  } catch {
    storeStatus = "degraded";
  }
  merged = refreshPoolDerivedMetrics(merged);
  const loaded = await loadDecisionMemory();
  if (loaded.degraded) storeStatus = "degraded";
  const safety = loaded.memory;
  if (merged.meta.served_from_last_good || Object.values(merged.sections).some((section) => section.status === "degraded")) {
    merged = rescoreDecisionFromPayload(merged, safety);
  }
  const registry = registryStatus(fetched, staleKeys, undefined, [], true);
  const freshMissingRequired = missingRequiredNow(rawFetched);
  const inputsComplete = decisionInputsComplete(merged);
  registryHealthy = registry.healthy && inputsComplete && !merged.meta.served_from_last_good && freshMissingRequired.length === 0;
  if (!registryHealthy) {
    merged.decision_engine = { ...merged.decision_engine, confidence: "degraded" };
    if (merged.overallStatus === "ok") merged.overallStatus = "partial";
  }
  if (
    (merged.sections.macro.data === null ||
      merged.sections.macro.data.stablecoin_30d_pct.value === null ||
      merged.sections.macro.data.net_bridge_flow_30d_usd.value === null ||
      merged.sections.macro.data.chain_tvl_30d_pct.value === null) &&
    merged.overallStatus === "ok"
  ) {
    merged.overallStatus = "partial";
  }
  const overrides = readRequiredIdOverrides();
  merged.meta.required_id_overrides = overrides.active;
  merged.meta.required_id_override_error = overrides.error;
  merged.meta.runtime_flags = runtimeFlags();
  if (overrides.error) {
    merged.sections.pools.warnings = [...(merged.sections.pools.warnings ?? []), overrides.error];
    merged.sections.pools.status = "degraded";
    merged.overallStatus = "partial";
    merged.decision_engine = { ...merged.decision_engine, confidence: "degraded" };
    registryHealthy = false;
  }
  const coreWarnings = corePoolMissingWarnings(aged);
  if (coreWarnings.length) {
    merged.sections.pools.warnings = [...(merged.sections.pools.warnings ?? []), ...coreWarnings];
    merged.sections.pools.status = "degraded";
    merged.overallStatus = "partial";
    merged.decision_engine = {
      ...merged.decision_engine,
      confidence: "degraded",
      score: merged.decision_engine.score !== null && merged.decision_engine.score > 54.9 ? 54.9 : merged.decision_engine.score,
      posture:
        merged.decision_engine.posture === "aggressive" || merged.decision_engine.posture === "selective_offense"
          ? "balanced"
          : merged.decision_engine.posture,
    };
  }
  const nullUsd = (merged.sections.pools.data ?? []).filter(
    (row) => row.supplied_usd.value === null || row.borrows_usd.value === null,
  );
  if (nullUsd.length) {
    merged.sections.pools.data = (merged.sections.pools.data ?? []).map((row) =>
      row.supplied_usd.value === null || row.borrows_usd.value === null ? markStale(row) : row,
    );
    merged.sections.pools.status = "degraded";
    merged.sections.pools.warnings = [
      ...(merged.sections.pools.warnings ?? []),
      `Pool USD unavailable: ${nullUsd.map((row) => row.pool_label).join(", ")}`,
    ];
    merged.overallStatus = "partial";
    merged.decision_engine = {
      ...merged.decision_engine,
      confidence: "degraded",
      score: merged.decision_engine.score !== null && merged.decision_engine.score > 54.9 ? 54.9 : merged.decision_engine.score,
      posture:
        merged.decision_engine.posture === "aggressive" || merged.decision_engine.posture === "selective_offense"
          ? "balanced"
          : merged.decision_engine.posture,
    };
    registryHealthy = false;
  }
  merged.meta.source_mode = replayEnabled() ? "replay" : "live";
  merged = attachStoreHealth(merged, storeStatus, fetchedAt);
  if (!baselineMayBeSaved(merged, registryHealthy) && merged.overallStatus === "ok" && merged.meta.source_mode !== "replay") {
    merged.overallStatus = "partial";
    merged.decision_engine = { ...merged.decision_engine, confidence: "degraded" };
    merged = attachStoreHealth(merged, storeStatus, fetchedAt);
  }
  if (await saveDecisionMemory(merged, safety)) {
    storeStatus = "degraded";
    merged = attachStoreHealth(merged, storeStatus, fetchedAt);
  }
  if (merged.overallStatus !== "ok") {
    merged = rescoreDecisionFromPayload(merged, safety);
    const score = merged.decision_engine.score;
    const cappedScore =
      safety.healthyScore !== null
        ? score !== null && score > safety.healthyScore
          ? safety.healthyScore
          : score
        : score !== null && score > 54.9
          ? 54.9
          : score;
    const offensive = merged.decision_engine.posture === "aggressive" || merged.decision_engine.posture === "selective_offense";
    merged.decision_engine = {
      ...merged.decision_engine,
      confidence: "degraded",
      score: cappedScore,
      posture: safety.healthyScore === null && offensive ? "balanced" : merged.decision_engine.posture,
    };
    if (coreWarnings.length && (merged.decision_engine.posture === "aggressive" || merged.decision_engine.posture === "selective_offense")) {
      merged.decision_engine = { ...merged.decision_engine, posture: "balanced" };
    }
  }
  merged = clampDisplayPayload(merged);
  cache = { payload: merged, storedAt: Date.now(), sourceMode: syncSourceMode() };
  return merged;
}

export async function getDashboard(opts: {
  refresh?: boolean;
  trigger?: "manual" | "auto" | "initial";
}): Promise<{ payload: DashboardPayload; cooldown: boolean; cooldownRemainingMs: number }> {
  assertNoReplayInProduction();
  syncSourceMode();
  logStartupEnv();
  const refresh = Boolean(opts.refresh);
  const trigger = opts.trigger ?? (refresh ? "manual" : cache ? "auto" : "initial");

  if (refresh) {
    const elapsed = Date.now() - lastManualAt;
    if (lastManualAt && elapsed < COOLDOWN_MS && cache && cache.sourceMode === syncSourceMode() && !inflight) {
      return {
        payload: clampDisplayPayload(applyUserIndex({
          ...cache.payload,
          meta: {
            ...cache.payload.meta,
            refresh: {
              ...cache.payload.meta.refresh,
              cooldown_remaining_ms: COOLDOWN_MS - elapsed,
            },
          },
        })),
        cooldown: true,
        cooldownRemainingMs: COOLDOWN_MS - elapsed,
      };
    }
  } else if (cache && cache.sourceMode === syncSourceMode() && Date.now() - cache.storedAt < TTL_MS) {
    const age = Math.round((Date.now() - cache.storedAt) / 1000);
    const payload = clampDisplayPayload(applyUserIndex({
      ...cache.payload,
      meta: {
        ...cache.payload.meta,
        sources: cache.payload.meta.sources.map((s) => ({ ...s, cache_age_s: age })),
      },
    }));
    return { payload, cooldown: false, cooldownRemainingMs: 0 };
  }

  if (inflight) {
    const payload = clampDisplayPayload(applyUserIndex(await inflight));
    return { payload, cooldown: false, cooldownRemainingMs: 0 };
  }

  inflight = pull(trigger).finally(() => {
    inflight = null;
  });
  if (refresh) lastManualAt = Date.now();
  const payload = clampDisplayPayload(applyUserIndex(await inflight));
  ensureUserIndexStarted();
  await new Promise<void>((resolve) => setImmediate(resolve));
  return { payload, cooldown: false, cooldownRemainingMs: 0 };
}
