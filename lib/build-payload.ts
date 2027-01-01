import {
  classifyAsset,
  extractFluidSuiTvl,
  isMainMarketPool,
  joinMerklToFluidUsdc,
  naviAmountUsd,
  protocolIdFromYieldsProject,
  seriesDeltaPct,
  wormholeSuiNetFlow,
  YIELDS_PROJECTS,
} from "./integrity";
import { metric, pctDelta, unavailable, worstProvenance } from "./metrics";
import { bandPosture, scoreDecisionEngine, type DecisionInputs } from "./decision-engine";
import { formatEt } from "./time";
import type { FetchBundle, LlamaProtocol, YieldPool } from "./fetch-bundle";
import type {
  DashboardPayload,
  Metric,
  PoolRow,
  ProtocolId,
  ProtocolRow,
  Provenance,
  SectionResult,
  SourceHealth,
  SubsidyCampaign,
  SuiMacroData,
  UserCountMatrix,
} from "./types";
import { ENDPOINTS } from "./endpoints";
import { indexOnchainPools } from "./adapters/onchain-pools";
import { usdValue, utilizationPct, variancePct } from "./adapters/scale";
import { scaleNaviAmount } from "./integrity";
import { confirmFluidMerklCampaign, postCliffApyEstimate } from "./war-room";
import { lookupPoolUsers } from "./user-index/scan";
import { getUserIndexSnapshot } from "./user-index/store";
import { parseFiniteNumber, parseNonNegativeNumber } from "./finite";
import { normalizeCoinType, poolKeyForSymbol } from "./user-index/symbols";
import type { IndexedProtocolId, ScanCoverage, UserIndexSnapshot } from "./user-index/types";

const PROTOCOL_META: Record<ProtocolId, { name: string; slug: string }> = {
  navi: { name: "NAVI Protocol", slug: "navi-lending" },
  suilend: { name: "Suilend", slug: "suilend" },
  fluid: { name: "Fluid (Sui)", slug: "fluid-lending" },
  current: { name: "Current Finance", slug: "current-lending" },
};

/** Finite number from a number or numeric string; anything else is null (never a truthiness check, so 0 survives). */
function finiteOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** Unix seconds → ISO string, or null when the upstream timestamp is not a usable positive number. */
function unixSecondsToIso(seconds: unknown): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isoNow(ms = Date.now()): string {
  return new Date(ms).toISOString();
}

function overviewValue(
  overview: FetchBundle["fees"],
  slug: string,
  field: "total24h" | "total7d" | "total30d",
): number | null {
  if (!overview.ok) return null;
  if (!overview.data || !Array.isArray(overview.data.protocols)) return null;
  const hit = overview.data.protocols.find((p) => p.slug === slug);
  const v = hit?.[field];
  return typeof v === "number" ? v : null;
}

function llamaSeries(
  protocol: LlamaProtocol | undefined,
  key: string,
): Array<{ date: number; totalLiquidityUSD: number }> {
  return protocol?.chainTvls?.[key]?.tvl ?? [];
}

function llamaCurrent(protocol: LlamaProtocol | undefined, key: string): number | null {
  const v = protocol?.currentChainTvls?.[key];
  return typeof v === "number" ? v : null;
}

function histDelta(
  series: Array<{ date: number; tvl: number }>,
  days: number,
): number | null {
  if (series.length < 2) return null;
  const latest = series[series.length - 1];
  const target = latest.date - days * 86400;
  let best = series[0];
  let bestDiff = Infinity;
  for (const p of series) {
    const d = Math.abs(p.date - target);
    if (d < bestDiff) {
      best = p;
      bestDiff = d;
    }
  }
  if (bestDiff > 3 * 86400 || best.tvl === 0) return null;
  return ((latest.tvl - best.tvl) / best.tvl) * 100;
}

function stableDelta(
  series: Array<{ date: string | number; totalCirculatingUSD?: { peggedUSD?: number } }>,
  days: number,
): { latest: number | null; prev: number | null; pct: number | null; usd: number | null } {
  if (!series.length) return { latest: null, prev: null, pct: null, usd: null };
  const latestVal = series[series.length - 1]?.totalCirculatingUSD?.peggedUSD ?? null;
  const latestDate = parseFiniteNumber(series[series.length - 1]?.date);
  if (latestDate === null) return { latest: null, prev: null, pct: null, usd: null };
  const target = latestDate - days * 86400;
  let best = series[0];
  let bestDiff = Infinity;
  for (const p of series) {
    const date = parseFiniteNumber(p.date);
    if (date === null) continue;
    const d = Math.abs(date - target);
    if (d < bestDiff) {
      best = p;
      bestDiff = d;
    }
  }
  const prev = best?.totalCirculatingUSD?.peggedUSD ?? null;
  return {
    latest: latestVal,
    prev,
    pct: pctDelta(latestVal, prev),
    usd: latestVal !== null && prev !== null ? latestVal - prev : null,
  };
}

/** Chart points for rows that actually carry a value; a missing point is a gap, never a 0. */
function seriesPoints<T extends { date: string | number }>(
  rows: T[],
  pick: (row: T) => unknown,
): Array<{ date: number; value: number }> {
  const out: Array<{ date: number; value: number }> = [];
  for (const row of rows) {
    const value = pick(row);
    const date = parseFiniteNumber(row.date);
    if (typeof value === "number" && Number.isFinite(value) && date !== null) out.push({ date, value });
  }
  return out;
}

function section<T>(
  data: T | null,
  fetchedAt: string,
  latencyMs: number,
  source: string,
  warnings: string[],
  error?: string,
): SectionResult<T> {
  if (data === null) {
    return {
      status: "error",
      data: null,
      fetchedAt,
      latencyMs,
      source,
      warnings,
      error: error ?? "Section unavailable",
    };
  }
  return {
    status: warnings.length ? "degraded" : "ok",
    data,
    fetchedAt,
    latencyMs,
    source,
    warnings: warnings.length ? warnings : undefined,
  };
}

function merklProtocolId(id: unknown): ProtocolId | "unknown" {
  const v = (typeof id === "string" ? id : "").toLowerCase();
  if (v.includes("fluid")) return "fluid";
  if (v.includes("navi")) return "navi";
  if (v.includes("suilend")) return "suilend";
  if (v.includes("current")) return "current";
  return "unknown";
}

export function buildDashboardPayload(
  bundle: FetchBundle,
  trigger: "manual" | "auto" | "initial",
): DashboardPayload {
  const nowIso = isoNow();
  const fetchedAt = nowIso;
  const notes: string[] = [
    "DefiLlama Bridges API unavailable (503) — showing Wormhole + Aggregator fallback",
  ];
  const warningsMacro: string[] = [];
  const warningsProtocols: string[] = [];
  const warningsSubs: string[] = [];
  const warningsPools: string[] = [];
  const warningsUsers: string[] = [];

  const suiChain = bundle.chains.ok && Array.isArray(bundle.chains.data)
    ? bundle.chains.data.find((c) => c.name === "Sui")
    : undefined;
  const chainTvl = suiChain?.tvl ?? null;
  const hist =
    bundle.historicalChainTvl.ok && Array.isArray(bundle.historicalChainTvl.data)
      ? bundle.historicalChainTvl.data
      : [];
  const stables =
    bundle.stablecoins.ok && Array.isArray(bundle.stablecoins.data) ? bundle.stablecoins.data : [];
  if (!bundle.historicalChainTvl.ok) {
    warningsMacro.push(`historicalChainTvl: ${bundle.historicalChainTvl.error}`);
  } else if (!Array.isArray(bundle.historicalChainTvl.data)) {
    warningsMacro.push("historicalChainTvl malformed: expected an array");
  }
  if (bundle.stablecoins.ok && !Array.isArray(bundle.stablecoins.data)) {
    warningsMacro.push("stablecoins malformed: expected an array");
  }
  const stable = stableDelta(stables, 30);
  const bridgedLatest = stables.at(-1)?.totalBridgedToUSD?.peggedUSD ?? null;
  const bridgedPrev = (() => {
    if (!stables.length) return null;
    const latestDate = parseFiniteNumber(stables[stables.length - 1].date);
    if (latestDate === null) return null;
    const target = latestDate - 30 * 86400;
    let best = stables[0];
    let bestDiff = Infinity;
    for (const p of stables) {
      const date = parseFiniteNumber(p.date);
      if (date === null) continue;
      const d = Math.abs(date - target);
      if (d < bestDiff) {
        best = p;
        bestDiff = d;
      }
    }
    return best.totalBridgedToUSD?.peggedUSD ?? null;
  })();

  const worm7 = bundle.wormhole7d.ok
    ? wormholeSuiNetFlow(bundle.wormhole7d.data)
    : null;
  const worm30 = bundle.wormhole30d.ok
    ? wormholeSuiNetFlow(bundle.wormhole30d.data)
    : null;
  if (!bundle.wormhole7d.ok) warningsMacro.push(`Wormhole 7d: ${bundle.wormhole7d.error}`);
  if (!bundle.wormhole30d.ok) warningsMacro.push(`Wormhole 30d: ${bundle.wormhole30d.error}`);
  if (!bundle.bridgeAggregators.ok) {
    warningsMacro.push(`Bridge aggregators: ${bundle.bridgeAggregators.error}`);
  }

  const price = bundle.suiPrice.ok
    ? bundle.suiPrice.data?.coins?.["coingecko:sui"]?.price ?? null
    : null;
  const pct1d = bundle.suiPct1d.ok
    ? bundle.suiPct1d.data?.coins?.["coingecko:sui"] ?? null
    : null;
  const pct7d = bundle.suiPct7d.ok
    ? bundle.suiPct7d.data?.coins?.["coingecko:sui"] ?? null
    : null;

  const macroLatency = Math.max(
    bundle.chains.latencyMs,
    bundle.historicalChainTvl.latencyMs,
    bundle.stablecoins.latencyMs,
    bundle.dexs.latencyMs,
    bundle.suiPrice.latencyMs,
    bundle.wormhole7d.latencyMs,
  );

  const macro: SuiMacroData | null =
    chainTvl === null && !bundle.stablecoins.ok && !bundle.suiPrice.ok
      ? null
      : {
          chain_tvl_usd: metric(chainTvl, "usd", "live", "defillama", fetchedAt, {
            reason: "Sui chain TVL missing",
          }),
          chain_tvl_7d_pct: metric(histDelta(hist, 7), "pct", "live", "defillama", fetchedAt, {
            reason: "7d chain TVL history unavailable",
          }),
          chain_tvl_30d_pct: metric(histDelta(hist, 30), "pct", "live", "defillama", fetchedAt, {
            reason: "30d chain TVL history unavailable",
          }),
          stablecoin_supply_usd: metric(
            stable.latest,
            "usd",
            "live",
            "defillama",
            fetchedAt,
            { reason: "Stablecoin supply unavailable" },
          ),
          stablecoin_30d_pct: metric(stable.pct, "pct", "live", "defillama", fetchedAt, {
            reason: "Stablecoin 30d delta unavailable",
          }),
          stablecoin_30d_usd_delta: metric(stable.usd, "usd", "live", "defillama", fetchedAt, {
            reason: "Stablecoin 30d USD delta unavailable",
          }),
          net_bridge_flow_7d_usd: metric(
            worm7?.net ?? null,
            "usd",
            "estimated",
            "wormhole",
            fetchedAt,
            {
              method: "Wormhole-only bridge flow",
              reason: "Wormhole 7d flow unavailable",
            },
          ),
          net_bridge_flow_30d_usd: metric(
            worm30?.net ?? null,
            "usd",
            "estimated",
            "wormhole",
            fetchedAt,
            {
              method: "Wormhole-only bridge flow",
              reason: "Wormhole 30d flow unavailable",
            },
          ),
          wormhole_in_7d_usd: metric(worm7?.inbound ?? null, "usd", "estimated", "wormhole", fetchedAt, {
            method: "Wormhole-only inbound",
            reason: "Wormhole inbound unavailable",
          }),
          wormhole_out_7d_usd: metric(worm7?.outbound ?? null, "usd", "estimated", "wormhole", fetchedAt, {
            method: "Wormhole-only outbound",
            reason: "Wormhole outbound unavailable",
          }),
          bridge_aggregator_volume_7d_usd: metric(
            bundle.bridgeAggregators.ok ? bundle.bridgeAggregators.data.total7d ?? null : null,
            "usd",
            "live",
            "defillama",
            fetchedAt,
            { reason: "Bridge aggregator 7d volume unavailable" },
          ),
          bridge_aggregator_volume_30d_usd: metric(
            bundle.bridgeAggregators.ok ? bundle.bridgeAggregators.data.total30d ?? null : null,
            "usd",
            "live",
            "defillama",
            fetchedAt,
            { reason: "Bridge aggregator 30d volume unavailable" },
          ),
          bridged_stablecoin_usd: metric(
            bridgedLatest,
            "usd",
            "live",
            "defillama",
            fetchedAt,
            { reason: "Bridged stablecoin stock unavailable" },
          ),
          bridged_stablecoin_30d_pct: metric(
            pctDelta(bridgedLatest, bridgedPrev),
            "pct",
            "live",
            "defillama",
            fetchedAt,
            { reason: "Bridged stablecoin 30d delta unavailable" },
          ),
          sui_price_usd: metric(price, "usd", "live", "defillama", fetchedAt, {
            reason: "SUI price unavailable",
          }),
          sui_price_24h_pct: metric(pct1d, "pct", "live", "defillama", fetchedAt, {
            reason: "SUI 24h change unavailable",
          }),
          sui_price_7d_pct: metric(pct7d, "pct", "live", "defillama", fetchedAt, {
            reason: "SUI 7d change unavailable",
          }),
          dex_volume_24h_usd: metric(
            bundle.dexs.ok ? bundle.dexs.data.total24h ?? null : null,
            "usd",
            "live",
            "defillama",
            fetchedAt,
            { reason: "DEX volume unavailable" },
          ),
          dex_volume_7d_pct: metric(
            bundle.dexs.ok ? bundle.dexs.data.change_7d ?? null : null,
            "pct",
            "live",
            "defillama",
            fetchedAt,
            { reason: "DEX 7d change unavailable" },
          ),
          series: {
            stablecoin_supply: seriesPoints(stables.slice(-120), (p) => p.totalCirculatingUSD?.peggedUSD),
            net_bridge_flow: [],
            chain_tvl: hist.slice(-120).map((p) => ({ date: p.date, value: p.tvl })),
            sui_price: [],
            bridged_stablecoin: seriesPoints(stables.slice(-120), (p) => p.totalBridgedToUSD?.peggedUSD),
          },
        };

  const merklOpps =
    bundle.merklOpportunities.ok && Array.isArray(bundle.merklOpportunities.data)
      ? bundle.merklOpportunities.data
      : [];
  const merklCamps =
    bundle.merklCampaigns.ok && Array.isArray(bundle.merklCampaigns.data)
      ? bundle.merklCampaigns.data
      : [];
  const fluidUsdcOpp = merklOpps.find(
    (o) =>
      merklProtocolId(o.protocol?.id) === "fluid" &&
      typeof o.name === "string" &&
      /usdc/i.test(o.name),
  );
  const merklFluidApr =
    typeof fluidUsdcOpp?.apr === "number"
      ? fluidUsdcOpp.apr
      : merklCamps.find((c) => c.type === "FLUID_SUI_LENDING")?.apr ?? null;

  const campaigns: SubsidyCampaign[] = [];
  if (bundle.merklCampaigns.ok) {
    for (const [campIndex, camp] of merklCamps.entries()) {
      const opp = merklOpps.find((o) => o.id === camp.opportunityId);
      const protocol_id = merklProtocolId(opp?.protocol?.id ?? camp.type);
      const decimals =
        camp.params?.decimalsRewardToken ?? camp.rewardToken?.decimals ?? 9;
      const budgetAmount = parseFiniteNumber(camp.amount);
      const budget = budgetAmount === null ? Number.NaN : budgetAmount / 10 ** decimals;
      const breakdown = opp?.rewardsRecord?.breakdowns?.[0];
      const breakdownAmount = parseFiniteNumber(breakdown?.amount);
      const dailySui = breakdownAmount === null ? null : breakdownAmount / 10 ** (breakdown?.token?.decimals ?? 9);
      const dailyUsd =
        typeof opp?.dailyRewards === "number"
          ? opp.dailyRewards
          : typeof camp.dailyRewards === "number"
            ? camp.dailyRewards
            : breakdown?.value ?? null;
      const campaignId = stringOrNull(camp.campaignId) ?? `merkl-campaign-${campIndex}`;
      // Malformed timestamps must never reach Date#toISOString (RangeError → 500).
      const endIso = unixSecondsToIso(camp.endTimestamp);
      const startIso = unixSecondsToIso(camp.startTimestamp);
      const daysLeft =
        endIso === null ? null : Math.floor((Date.parse(endIso) - Date.now()) / 86400000);
      if (endIso === null) {
        warningsSubs.push(
          `Merkl campaign ${campaignId.slice(0, 10)}: end timestamp malformed; expiry and remaining budget are unavailable`,
        );
      }
      const remainingSui =
        daysLeft === null ? null : dailySui !== null && daysLeft > 0 ? dailySui * daysLeft : daysLeft <= 0 ? 0 : null;
      const rewardPrice = camp.rewardToken?.price ?? breakdown?.token?.price ?? price;
      const incentiveApr = typeof opp?.apr === "number" ? opp.apr : camp.apr ?? null;
      const target =
        stringOrNull(camp.params?.symbolUnderlyingToken) ?? stringOrNull(camp.params?.symbolTargetToken) ?? "—";
      campaigns.push({
        campaign_id: campaignId,
        protocol_id,
        source: "merkl",
        name: stringOrNull(opp?.name) ?? (camp.type === "FLUID_SUI_LENDING" ? "Fluid USDC lending" : "Merkl campaign"),
        target_pool: target,
        side:
          camp.params?.distributionMethodParameters?.distributionSettings?.side === "borrow"
            ? "borrow"
            : "supply",
        status: daysLeft === null ? "unknown" : daysLeft > 0 ? "active" : "ended",
        start_utc: startIso,
        end_utc: endIso,
        days_remaining: metric(daysLeft, "days", "live", "merkl", fetchedAt, {
          reason: "Campaign end timestamp malformed",
        }),
        daily_burn_sui: metric(dailySui, "sui", dailySui === null ? "unavailable" : "live", "merkl", fetchedAt, {
          reason: "Daily SUI burn missing from rewardsRecord",
        }),
        daily_burn_usd: metric(dailyUsd, "usd", dailyUsd === null ? "unavailable" : "live", "merkl", fetchedAt, {
          reason: "Daily USD burn missing",
        }),
        total_budget_sui: metric(Number.isFinite(budget) ? budget : null, "sui", "live", "merkl", fetchedAt),
        remaining_budget_sui: metric(
          remainingSui,
          "sui",
          remainingSui === null ? "unavailable" : "estimated",
          "derived",
          fetchedAt,
          { method: "daily SUI burn × days remaining (source does not report distributed-to-date)" },
        ),
        remaining_budget_usd: metric(
          remainingSui !== null && rewardPrice ? remainingSui * rewardPrice : null,
          "usd",
          "estimated",
          "derived",
          fetchedAt,
          { method: "remaining SUI × reward token price" },
        ),
        base_apr_pct: unavailable("pct", "defillama", "Joined on pool matrix"),
        incentive_apr_pct: metric(incentiveApr, "pct", "live", "merkl", fetchedAt, {
          reason: "Merkl APR unavailable",
        }),
        incentive_share_pct: unavailable("pct", "derived", "Computed after pool join"),
        tvl_at_risk_usd: metric(opp?.tvl ?? null, "usd", "live", "merkl", fetchedAt, {
          reason: "Opportunity TVL unavailable",
        }),
        subsidy_to_revenue_ratio: unavailable("ratio", "derived", "Computed after protocol revenue join"),
        is_major: true,
      });
    }
  } else {
    warningsSubs.push(`Merkl campaigns: ${bundle.merklCampaigns.error}`);
  }

  const naviPoolUsers: Record<string, { depositors: number; borrowers: number }> = {};
  if (bundle.graphqlPools.ok) {
    for (const node of bundle.graphqlPools.data.data?.address?.dynamicFields?.nodes ?? []) {
      const json = node.value?.json;
      if (json?.id === undefined) continue;
      naviPoolUsers[String(json.id)] = {
        depositors: parseNonNegativeNumber(json.supply_balance?.user_state?.size) ?? Number.NaN,
        borrowers: parseNonNegativeNumber(json.borrow_balance?.user_state?.size) ?? Number.NaN,
      };
    }
  } else {
    warningsUsers.push(`NAVI per-pool GraphQL: ${bundle.graphqlPools.error}`);
  }

  const naviActive = bundle.naviStats.ok ? bundle.naviStats.data.data?.userAmount ?? null : null;
  const naviInteract = bundle.naviStats.ok
    ? bundle.naviStats.data.data?.interactionUserAmount ?? null
    : null;
  const naviCumulative = bundle.graphqlUsers.ok
    ? parseNonNegativeNumber(
        bundle.graphqlUsers.data.data?.naviStorage?.asMoveObject?.contents?.json?.user_info?.size,
      )
    : null;
  const suilendObl = bundle.graphqlUsers.ok
    ? parseNonNegativeNumber(
        bundle.graphqlUsers.data.data?.suilendMarket?.asMoveObject?.contents?.json?.obligations?.size,
      )
    : null;

  const users: UserCountMatrix = {
    navi_active_users: metric(
      naviActive,
      "count",
      "live",
      "navi_mcp",
      fetchedAt,
      { reason: "NAVI Open API userAmount unavailable" },
    ),
    navi_interacting_users: metric(
      naviInteract,
      "count",
      "live",
      "navi_mcp",
      fetchedAt,
      { reason: "NAVI interacting users unavailable" },
    ),
    navi_cumulative_onchain: metric(
      Number.isFinite(naviCumulative as number) ? naviCumulative : null,
      "count",
      "live",
      "sui_rpc",
      fetchedAt,
      {
        method: "Cumulative historical addresses with a NAVI user_info table entry",
        reason: "NAVI cumulative on-chain count unavailable",
      },
    ),
    suilend_obligations: metric(
      Number.isFinite(suilendObl as number) ? suilendObl : null,
      "count",
      "live",
      "sui_rpc",
      fetchedAt,
      {
        method: "Total Main Market obligations; obligations != unique wallets",
        reason: "Suilend obligations unavailable",
      },
    ),
    fluid_users: unavailable(
      "count",
      "protocol_api",
      "Unavailable (no keyless public API)",
      fetchedAt,
    ),
    current_users: unavailable(
      "count",
      "protocol_api",
      "Unavailable (no keyless public API)",
      fetchedAt,
    ),
    navi_pool_depositors: naviPoolUsers,
  };

  const yieldPools: YieldPool[] = bundle.yields.ok
    ? bundle.yields.data.data.filter(
        (p) =>
          p.chain === "Sui" &&
          (YIELDS_PROJECTS as readonly string[]).includes(p.project),
      )
    : [];
  if (!bundle.yields.ok) warningsPools.push(`yields.llama.fi/pools: ${bundle.yields.error}`);
  notes.push(
    "yields.llama.fi/poolsBorrow is paywalled (HTTP 402); competitor borrow APY is Unavailable",
  );

  const pools: PoolRow[] = [];

  if (bundle.naviPools.ok) {
    for (const pool of bundle.naviPools.data.data) {
      const symbol = pool.token?.symbol ?? `id-${pool.id}`;
      const supplied = naviAmountUsd(pool.totalSupplyAmount, pool.oracle?.price);
      const borrowed = naviAmountUsd(pool.borrowedAmount, pool.oracle?.price);
      const util =
        supplied !== null && borrowed !== null && supplied > 0
          ? (borrowed / supplied) * 100
          : supplied === 0 && borrowed === 0
            ? 0
            : null;
      // A reported 0% vault APR is a real value, not a missing one.
      const base = finiteOrNull(pool.supplyIncentiveApyInfo?.vaultApr);
      const staking = pool.supplyIncentiveApyInfo?.stakingYieldApy
        ? (parseFiniteNumber(pool.supplyIncentiveApyInfo.stakingYieldApy) ?? Number.NaN)
        : 0;
      const incentiveRaw = pool.supplyIncentiveApyInfo?.boostedApr;
      const incentive =
        incentiveRaw === undefined || incentiveRaw === null || incentiveRaw === ""
          ? null
          : (parseFiniteNumber(incentiveRaw) ?? Number.NaN);
      const reportedTotal = finiteOrNull(pool.supplyIncentiveApyInfo?.apy);
      const reportedUnderlying = pool.supplyIncentiveApyInfo?.underlyingApy
        ? parseFiniteNumber(pool.supplyIncentiveApyInfo.underlyingApy)
        : null;
      const baseLending = base === null ? null : base + (Number.isFinite(staking) ? staking : 0);
      const underlying =
        reportedUnderlying && reportedUnderlying > 0
          ? reportedUnderlying
          : reportedTotal !== null && baseLending !== null
            ? Math.max(0, reportedTotal - baseLending - (incentive ?? 0))
            : reportedUnderlying;
      const basePlus =
        baseLending === null ? null : baseLending + (underlying && underlying > 0 ? underlying : 0);
      const total =
        reportedTotal !== null
          ? reportedTotal
          : basePlus === null || incentive === null
            ? null
            : basePlus + incentive;
      const user = naviPoolUsers[String(pool.id)];
      const depositors = user && Number.isFinite(user.depositors) ? user.depositors : null;
      const suppliedNative = scaleNaviAmount(pool.totalSupplyAmount);
      const borrowedNative = scaleNaviAmount(pool.borrowedAmount);
      const llamaNavi = yieldPools.find(
        (yp) => yp.project === "navi-lending" && yp.symbol.toUpperCase() === symbol.toUpperCase(),
      );
      pools.push({
        pool_id: `navi-${pool.id}`,
        protocol_id: "navi",
        asset_symbol: symbol,
        asset_class: classifyAsset(symbol),
        pool_label: `NAVI ${symbol}`,
        pool_meta: null,
        coin_type: pool.token?.coinType ?? null,
        supplied_usd: metric(supplied, "usd", "live", "navi_mcp", fetchedAt, {
          method: "totalSupplyAmount / 1e9 × oracle.price",
          reason: "NAVI supplied USD unavailable",
        }),
        borrows_usd: metric(borrowed, "usd", "live", "navi_mcp", fetchedAt, {
          method: "borrowedAmount / 1e9 × oracle.price",
          reason: "NAVI borrowed USD unavailable",
        }),
        net_available_usd: metric(
          supplied !== null && borrowed !== null ? supplied - borrowed : null,
          "usd",
          "estimated",
          "derived",
          fetchedAt,
          { method: "gross supplied USD − borrowed USD", reason: "NAVI net available unavailable" },
        ),
        supplied_native: metric(suppliedNative, "token", "live", "navi_mcp", fetchedAt, {
          method: "totalSupplyAmount / 1e9",
          reason: "NAVI supplied native unavailable",
        }),
        borrowed_native: metric(borrowedNative, "token", "live", "navi_mcp", fetchedAt, {
          method: "borrowedAmount / 1e9",
          reason: "NAVI borrowed native unavailable",
        }),
        net_available_native: metric(
          suppliedNative !== null && borrowedNative !== null ? suppliedNative - borrowedNative : null,
          "token",
          "estimated",
          "derived",
          fetchedAt,
          { method: "gross supplied native − borrowed native", reason: "NAVI net available native unavailable" },
        ),
        liquidity_basis: "gross_supplied",
        llama_tvl_usd: metric(llamaNavi?.tvlUsd ?? null, "usd", "live", "defillama", fetchedAt, {
          reason: "DefiLlama NAVI pool TVL unavailable",
        }),
        tvl_variance_pct: metric(
          variancePct(supplied, llamaNavi?.tvlUsd ?? null),
          "pct",
          "estimated",
          "derived",
          fetchedAt,
          {
            method: "(NAVI Open API supplied USD − DefiLlama yields TVL) / DefiLlama yields TVL",
            reason: "TVL variance unavailable",
          },
        ),
        utilization_pct: metric(util, "pct", "estimated", "derived", fetchedAt, {
          method: "borrowed ÷ supplied (NAVI native, 1e9 scaling)",
          reason: "Utilization unavailable",
        }),
        base_supply_apy_pct: metric(basePlus, "pct", "live", "navi_mcp", fetchedAt, {
          method: "vaultApr + stakingYieldApy + underlying/native yield",
          reason: "NAVI base supply APY unavailable",
        }),
        underlying_yield_apy_pct: metric(
          underlying ?? null,
          "pct",
          underlying === null ? "unavailable" : "live",
          "navi_mcp",
          fetchedAt,
          {
            method: "Open API underlyingApy, or apy − vaultApr − staking − boosted when underlyingApy is 0",
            reason: "NAVI underlying yield unavailable",
          },
        ),
        incentive_supply_apy_pct: metric(incentive, "pct", incentive === null ? "unavailable" : "live", "navi_mcp", fetchedAt, {
          reason: "NAVI incentive APY unavailable",
        }),
        total_supply_apy_pct: metric(total, "pct", "live", "navi_mcp", fetchedAt, {
          method: "Open API supplyIncentiveApyInfo.apy",
          reason: "NAVI total supply APY unavailable",
        }),
        base_borrow_apy_pct: metric(
          finiteOrNull(pool.borrowIncentiveApyInfo?.vaultApr),
          "pct",
          "live",
          "navi_mcp",
          fetchedAt,
          { reason: "NAVI borrow APY unavailable" },
        ),
        incentive_borrow_apy_pct: metric(
          finiteOrNull(pool.borrowIncentiveApyInfo?.boostedApr),
          "pct",
          "live",
          "navi_mcp",
          fetchedAt,
          { reason: "NAVI borrow incentive APY not reported" },
        ),
        subsidy_usd_per_day: unavailable("usd", "merkl", "No live NAVI Merkl campaign", fetchedAt),
        users: {
          value: depositors,
          kind: depositors === null ? null : "cumulative",
          provenance: depositors === null ? "unavailable" : "live",
          source: "sui_rpc",
          method:
            "Cumulative on-chain accounts: distinct reserve user_state table entries (includes zeroed balances)",
          reason: depositors === null ? "Per-pool GraphQL count unavailable" : null,
          label: "Cumulative On-Chain Accounts",
          borrowers: user && Number.isFinite(user.borrowers) ? user.borrowers : null,
        },
        provenance: "live",
      });
    }
  } else {
    warningsPools.push(`NAVI Open API pools: ${bundle.naviPools.error}`);
  }

  const onchainIndex = bundle.onchainPools.ok
    ? indexOnchainPools(bundle.onchainPools.data.pools)
    : {};
  if (!bundle.onchainPools.ok) {
    warningsPools.push(`On-chain competitor reserves: ${bundle.onchainPools.error}`);
  } else if (bundle.onchainPools.data.errors.length) {
    warningsPools.push(...bundle.onchainPools.data.errors);
  }
  const prices = bundle.coinPrices.ok ? bundle.coinPrices.data : {};

  for (const yp of yieldPools) {
    const protocolId = protocolIdFromYieldsProject(yp.project);
    if (!protocolId || protocolId === "navi") continue;
    if (!isMainMarketPool(protocolId, yp.poolMeta)) continue;
    const joined = joinMerklToFluidUsdc(yp, merklFluidApr);
    const incentive = joined.incentiveApy;
    const total = joined.totalApy;
    const dailySubsidy =
      protocolId === "fluid" && yp.symbol.toUpperCase() === "USDC"
        ? fluidUsdcOpp?.dailyRewards ?? null
        : yp.apyReward && yp.apyReward > 0
          ? null
          : yp.apyReward === 0
            ? 0
            : null;
    const underlying = yp.underlyingTokens?.[0] ?? null;
    const onchainByCoin =
      underlying && bundle.onchainPools.ok
        ? bundle.onchainPools.data.pools.find(
            (p) =>
              p.protocol_id === protocolId &&
              p.coin_type &&
              normalizeCoinType(p.coin_type) === normalizeCoinType(underlying),
          )
        : undefined;
    const onchain = onchainByCoin ?? onchainIndex[`${protocolId}:${poolKeyForSymbol(yp.symbol)}`];
    const price =
      onchain?.coin_type != null
        ? (prices[onchain.coin_type] ?? prices[onchain.coin_type.replace(/^0x/, "")] ?? null)
        : null;
    const suppliedNative = onchain?.supplied_native ?? null;
    const borrowedNative = onchain?.borrowed_native ?? null;
    const llamaTvl = typeof yp.tvlUsd === "number" ? yp.tvlUsd : null;
    const suppliedUsd = usdValue(suppliedNative, price);
    const borrowedUsd = usdValue(borrowedNative, price);
    const netUsd =
      suppliedUsd !== null && borrowedUsd !== null ? suppliedUsd - borrowedUsd : null;
    const netNative =
      suppliedNative !== null && borrowedNative !== null ? suppliedNative - borrowedNative : null;
    const util = utilizationPct(suppliedNative, borrowedNative);
    pools.push({
      pool_id: yp.pool,
      protocol_id: protocolId,
      asset_symbol: yp.symbol,
      asset_class: classifyAsset(yp.symbol),
      pool_label: `${PROTOCOL_META[protocolId].name} ${yp.symbol}`,
      pool_meta: yp.poolMeta,
      coin_type: onchain?.coin_type ?? underlying,
      supplied_usd: metric(suppliedUsd, "usd", suppliedUsd === null ? "unavailable" : "live", "sui_rpc", fetchedAt, {
        method: onchain && price !== null ? `${onchain.method}; USD = gross supplied native × DefiLlama coin price` : undefined,
        reason: "On-chain gross supplied USD unavailable",
      }),
      borrows_usd: metric(borrowedUsd, "usd", borrowedUsd === null ? "unavailable" : "live", "sui_rpc", fetchedAt, {
        method: onchain?.method,
        reason: "On-chain borrowed amount or coin price unavailable",
      }),
      net_available_usd: metric(netUsd, "usd", netUsd === null ? "unavailable" : "estimated", "derived", fetchedAt, {
        method: "gross supplied USD − borrowed USD",
        reason: "Net available USD unavailable",
      }),
      supplied_native: metric(suppliedNative, "token", suppliedNative === null ? "unavailable" : "live", "sui_rpc", fetchedAt, {
        method: onchain?.method,
        reason: "On-chain supplied native unavailable",
      }),
      borrowed_native: metric(borrowedNative, "token", borrowedNative === null ? "unavailable" : "live", "sui_rpc", fetchedAt, {
        method: onchain?.method,
        reason: "On-chain borrowed native unavailable",
      }),
      net_available_native: metric(netNative, "token", netNative === null ? "unavailable" : "estimated", "derived", fetchedAt, {
        method: "gross supplied native − borrowed native",
        reason: "Net available native unavailable",
      }),
      liquidity_basis: "gross_supplied",
      llama_tvl_usd: metric(llamaTvl, "usd", llamaTvl === null ? "unavailable" : "live", "defillama", fetchedAt, {
        reason: "DefiLlama yields TVL unavailable",
      }),
      tvl_variance_pct: metric(
        variancePct(usdValue(suppliedNative, price), llamaTvl),
        "pct",
        "estimated",
        "derived",
        fetchedAt,
        {
          method: "(on-chain supplied USD − DefiLlama yields TVL) / DefiLlama yields TVL",
          reason: "TVL variance unavailable",
        },
      ),
      utilization_pct: metric(util, "pct", util === null ? "unavailable" : "estimated", "derived", fetchedAt, {
        method: "on-chain borrowed native ÷ supplied native",
        reason: "Utilization unavailable",
      }),
      base_supply_apy_pct: metric(joined.baseApy, "pct", "live", "defillama", fetchedAt, {
        reason: "Base APY unavailable",
      }),
      underlying_yield_apy_pct: unavailable("pct", "defillama", "No separate underlying yield reported for this competitor pool", fetchedAt),
      incentive_supply_apy_pct: metric(
        incentive,
        "pct",
        incentive === null ? "unavailable" : joined.joinedMerkl ? "estimated" : "live",
        joined.joinedMerkl ? "derived" : "defillama",
        fetchedAt,
        {
          method: joined.joinedMerkl
            ? "DefiLlama apyReward replaced with Merkl FLUID_SUI_LENDING APR"
            : undefined,
          reason: incentive === null ? "Reward APY missing from source" : undefined,
        },
      ),
      total_supply_apy_pct: metric(
        total,
        "pct",
        joined.joinedMerkl ? "estimated" : "live",
        "derived",
        fetchedAt,
        { method: "Base APY + Incentive APY" },
      ),
      base_borrow_apy_pct: unavailable(
        "pct",
        "defillama",
        "poolsBorrow paywalled (HTTP 402); no keyless competitor borrow APY",
        fetchedAt,
      ),
      incentive_borrow_apy_pct: unavailable(
        "pct",
        "defillama",
        "No keyless competitor borrow incentive APY",
        fetchedAt,
      ),
      subsidy_usd_per_day: metric(
        dailySubsidy,
        "usd",
        dailySubsidy === null ? "unavailable" : "live",
        dailySubsidy && protocolId === "fluid" ? "merkl" : "defillama",
        fetchedAt,
        {
          reason:
            dailySubsidy === null
              ? "Pool-level daily subsidy not reported; protocol campaigns listed in War Room"
              : undefined,
        },
      ),
      users: {
        value: null,
        kind: null,
        provenance: "unavailable",
        source: "protocol_api",
        method: null,
        reason:
          protocolId === "suilend"
            ? "Unavailable (no keyless public API); protocol-level obligations are not per-pool users"
            : "Unavailable (no keyless public API)",
        label: "Users",
      },
      provenance: worstProvenance([
        "live",
        joined.joinedMerkl ? "estimated" : "live",
      ]),
    });
  }


  // Attach base APR onto Fluid USDC campaign after pool join
  const fluidUsdcPool = pools.find(
    (p) => p.protocol_id === "fluid" && p.asset_symbol.toUpperCase() === "USDC",
  );
  for (const c of campaigns) {
    if (c.protocol_id === "fluid" && /usdc/i.test(c.target_pool) && fluidUsdcPool) {
      c.base_apr_pct = fluidUsdcPool.base_supply_apy_pct;
      c.incentive_apr_pct = fluidUsdcPool.incentive_supply_apy_pct;
      if (
        fluidUsdcPool.base_supply_apy_pct.value !== null &&
        fluidUsdcPool.incentive_supply_apy_pct.value !== null
      ) {
        const tot =
          fluidUsdcPool.base_supply_apy_pct.value +
          fluidUsdcPool.incentive_supply_apy_pct.value;
        c.incentive_share_pct = metric(
          tot > 0
            ? (fluidUsdcPool.incentive_supply_apy_pct.value / tot) * 100
            : 0,
          "pct",
          "estimated",
          "derived",
          fetchedAt,
          { method: "Incentive APR ÷ (Base APR + Incentive APR)" },
        );
      }
    }
  }

  const subsidyByProtocol: Record<ProtocolId, { usd: number; sui: number; confirmed: boolean }> = {
    navi: { usd: 0, sui: 0, confirmed: false },
    suilend: { usd: 0, sui: 0, confirmed: false },
    fluid: { usd: 0, sui: 0, confirmed: false },
    current: { usd: 0, sui: 0, confirmed: false },
  };
  for (const c of campaigns) {
    if (c.protocol_id === "unknown" || c.status !== "active") continue;
    if (c.daily_burn_usd.value !== null) subsidyByProtocol[c.protocol_id].usd += c.daily_burn_usd.value;
    if (c.daily_burn_sui.value !== null) subsidyByProtocol[c.protocol_id].sui += c.daily_burn_sui.value;
    subsidyByProtocol[c.protocol_id].confirmed = true;
  }

  // Current Finance protocol rewards from yields (SUI incentives) — daily burn unknown without Merkl.
  // Leave subsidy at Merkl-confirmed 0 when Merkl live list succeeded.

  function protocolRow(id: ProtocolId): ProtocolRow | null {
    const slug = PROTOCOL_META[id].slug;
    const fetched = bundle.protocols[slug];
    const proto = fetched?.ok ? fetched.data : undefined;
    let tvl: number | null = null;
    let series: Array<{ date: number; totalLiquidityUSD: number }> = [];
    if (id === "fluid") {
      const extracted = extractFluidSuiTvl(proto ?? {});
      tvl = extracted.currentTvl;
      series = extracted.series;
    } else {
      tvl = llamaCurrent(proto, "Sui");
      series = llamaSeries(proto, "Sui");
    }
    // Head-to-head TVL uses DefiLlama lending-only Sui TVL for every protocol.
    const borrows = llamaCurrent(proto, "Sui-borrowed");
    const util =
      tvl !== null && borrows !== null && tvl + borrows > 0
        ? (borrows / (tvl + borrows)) * 100
        : null;
    const rev = overviewValue(bundle.revenue, slug, "total30d");
    const fees = overviewValue(bundle.fees, slug, "total30d");
    const tvl7 = seriesDeltaPct(series, 7);
    const tvl30 = seriesDeltaPct(series, 30);
    const borrowSeries = llamaSeries(proto, "Sui-borrowed");
    const borrows7 = seriesDeltaPct(borrowSeries, 7);
    const subUsd = subsidyByProtocol[id].confirmed ? subsidyByProtocol[id].usd : null;
    const subSui = subsidyByProtocol[id].confirmed ? subsidyByProtocol[id].sui : null;
    const dailyRev = rev !== null ? rev / 30 : null;
    const ratio =
      subUsd === null
        ? null
        : dailyRev === null
          ? null
          : dailyRev === 0
            ? subUsd === 0
              ? 0
              : Number.POSITIVE_INFINITY
            : subUsd / dailyRev;
    const revPer1m =
      rev !== null && tvl !== null && tvl > 0 ? ((rev / 30) * 365) / tvl * 1_000_000 : null;

    let usersField: ProtocolRow["users"];
    if (id === "navi") {
      usersField = {
        value: users.navi_active_users.value,
        kind: "active",
        provenance: users.navi_active_users.provenance,
        source: "navi_mcp",
        method: "NAVI Open API data.userAmount (active protocol users)",
        reason: users.navi_active_users.reason ?? null,
        label: "Active users (NAVI Open API)",
      };
    } else if (id === "suilend") {
      usersField = {
        value: users.suilend_obligations.value,
        kind: "obligations",
        provenance: users.suilend_obligations.provenance,
        source: "sui_rpc",
        method: "Total Obligations (Main Market); obligations != unique wallets",
        reason: users.suilend_obligations.reason ?? null,
        label: "Total Obligations (Main Market)",
      };
    } else {
      usersField = {
        value: null,
        kind: null,
        provenance: "unavailable",
        source: "protocol_api",
        method: null,
        reason: "Unavailable (no keyless public API)",
        label: "Users",
      };
    }

    const row: ProtocolRow = {
      id,
      name: PROTOCOL_META[id].name,
      tvl_usd: metric(tvl, "usd", fetched?.ok ? "live" : "unavailable", "defillama", fetchedAt, {
        reason: `${slug} Sui TVL unavailable`,
      }),
      borrows_usd: metric(borrows, "usd", fetched?.ok ? "live" : "unavailable", "defillama", fetchedAt, {
        reason: `${slug} Sui borrows unavailable`,
      }),
      utilization_pct: metric(util, "pct", "estimated", "derived", fetchedAt, {
        method: "borrowed ÷ (TVL + borrowed); DefiLlama TVL excludes borrowed assets",
        reason: "Utilization unavailable",
      }),
      utilization_basis: "defillama_implied",
      revenue_30d_usd: metric(rev, "usd", "live", "defillama", fetchedAt, {
        reason: "30d Sui revenue unavailable",
      }),
      fees_30d_usd: metric(fees, "usd", "live", "defillama", fetchedAt, {
        reason: "30d Sui fees unavailable",
      }),
      subsidy_usd_per_day: metric(
        subUsd,
        "usd",
        subsidyByProtocol[id].confirmed ? "live" : "unavailable",
        "merkl",
        fetchedAt,
        {
          reason: bundle.merklCampaigns.ok
            ? "No live Merkl campaign for this protocol"
            : "Merkl live campaigns unavailable",
        },
      ),
      subsidy_sui_per_day: metric(
        subSui,
        "sui",
        subsidyByProtocol[id].confirmed ? "live" : "unavailable",
        "merkl",
        fetchedAt,
        {
          reason: bundle.merklCampaigns.ok
            ? "No live Merkl campaign for this protocol"
            : "Merkl live campaigns unavailable",
        },
      ),
      revenue_per_1m_tvl_annualized: metric(revPer1m, "usd", "estimated", "derived", fetchedAt, {
        method: "(30d revenue ÷ 30 × 365) ÷ TVL × 1,000,000",
        reason: "Revenue efficiency unavailable",
      }),
      tvl_share_pct: unavailable("pct", "derived", "Computed after all protocol TVLs load"),
      borrow_share_pct: unavailable("pct", "derived", "Computed after all protocol borrows load"),
      revenue_share_pct: unavailable("pct", "derived", "Computed after all protocol revenues load"),
      tvl_7d_pct: metric(tvl7, "pct", "live", "defillama", fetchedAt, {
        reason: "7d Sui TVL change unavailable",
      }),
      tvl_30d_pct: metric(tvl30, "pct", "live", "defillama", fetchedAt, {
        reason: "30d Sui TVL change unavailable",
      }),
      borrows_7d_pct: metric(borrows7, "pct", "live", "defillama", fetchedAt, {
        reason: "7d borrow change unavailable",
      }),
      subsidy_to_revenue_ratio: metric(
        ratio !== null && Number.isFinite(ratio) ? ratio : ratio === Number.POSITIVE_INFINITY ? null : ratio,
        "ratio",
        ratio === null ? "unavailable" : "estimated",
        "derived",
        fetchedAt,
        {
          method: "subsidy $/day ÷ (30d revenue ÷ 30)",
          reason:
            ratio === Number.POSITIVE_INFINITY
              ? "Revenue confirmed 0; ratio is infinite"
              : "Subsidy-to-revenue unavailable",
        },
      ),
      users: usersField,
      series: {
        tvl: series.slice(-120).map((p) => ({ date: p.date, value: p.totalLiquidityUSD })),
        borrows: borrowSeries.slice(-120).map((p) => ({ date: p.date, value: p.totalLiquidityUSD })),
        tvl_share: [],
      },
    };

    if (id === "navi") {
      const nativeTvl = bundle.naviStats.ok ? bundle.naviStats.data.data?.tvl ?? null : null;
      const llamaTvl = tvl;
      const divergence =
        nativeTvl !== null && llamaTvl !== null && llamaTvl !== 0
          ? (Math.abs(nativeTvl - llamaTvl) / llamaTvl) * 100
          : null;
      if (divergence !== null && divergence > 10) {
        notes.push(
          `NAVI Open API stats.tvl diverges from DefiLlama navi-lending by ${divergence.toFixed(1)}% — H2H uses DefiLlama navi-lending only; native figure is the cross-check`,
        );
      }

      const subDefs: Array<{
        id: "navi_lending" | "volo_lst" | "volo_vault" | "navi_curator";
        name: string;
        slug: string;
      }> = [
        { id: "navi_lending", name: "Lending", slug: "navi-lending" },
        { id: "volo_lst", name: "Volo LST", slug: "volo-lst" },
        { id: "volo_vault", name: "Volo Vault", slug: "volo-vault" },
        { id: "navi_curator", name: "Curator", slug: "navi-curator" },
      ];
      row.sub_products = subDefs.map((sp) => {
        const p = bundle.protocols[sp.slug];
        const llama = p?.ok ? llamaCurrent(p.data, "Sui") : null;
        const s = p?.ok ? llamaSeries(p.data, "Sui") : [];
        // An empty vault list or one with no usable totals is Unavailable, never a live $0.
        const voloStaked =
          sp.id === "volo_vault" && bundle.voloVaults.ok
            ? bundle.voloVaults.data.data
                .map((row) => row.totalStakedUsd)
                .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
            : [];
        const voloVaultNative = voloStaked.length ? voloStaked.reduce((sum, v) => sum + v, 0) : null;
        const native = sp.id === "navi_lending" ? nativeTvl : voloVaultNative;
        const shown = native ?? llama;
        return {
          id: sp.id,
          name: sp.name,
          tvl_usd: metric(shown, "usd", native !== null ? "live" : p?.ok ? "live" : "unavailable", native !== null ? "navi_mcp" : "defillama", fetchedAt, {
            reason: `${sp.slug} TVL unavailable`,
          }),
          tvl_7d_pct: metric(seriesDeltaPct(s, 7), "pct", "live", "defillama", fetchedAt, {
            reason: "7d change unavailable",
          }),
          tvl_30d_pct: metric(seriesDeltaPct(s, 30), "pct", "live", "defillama", fetchedAt, {
            reason: "30d change unavailable",
          }),
          revenue_30d_usd: metric(
            overviewValue(bundle.revenue, sp.slug, "total30d"),
            "usd",
            "live",
            "defillama",
            fetchedAt,
            { reason: "Sub-product revenue unavailable" },
          ),
          overlap_adjustment_usd: unavailable(
            "usd",
            "derived",
            "Overlap between Volo/Curator deposits and NAVI Lending cannot be identified from keyless APIs",
            fetchedAt,
          ),
          source_crosscheck: {
            defillama_tvl_usd: metric(llama, "usd", "live", "defillama", fetchedAt, {
              reason: "DefiLlama cross-check unavailable",
            }),
            native_tvl_usd: metric(native, "usd", native === null ? "unavailable" : "live", "navi_mcp", fetchedAt, {
              reason: "Native TVL unavailable for this sub-product",
            }),
            divergence_pct: metric(
              native !== null && llama !== null && llama !== 0
                ? (Math.abs(native - llama) / llama) * 100
                : null,
              "pct",
              "estimated",
              "derived",
              fetchedAt,
              { method: "|native − DefiLlama| / DefiLlama" },
            ),
          },
        };
      });

      // H2H TVL stays lending-only. Sub-products remain visible separately and are not added into the share denominator.
      if (tvl === null) {
        row.tvl_usd = unavailable("usd", "defillama", "DefiLlama navi-lending Sui TVL unavailable; native gross TVL is not used as a fallback", fetchedAt);
      }
    }

    return row;
  }

  const protocolRows = (["navi", "suilend", "fluid", "current"] as ProtocolId[])
    .map(protocolRow)
    .filter((r): r is ProtocolRow => r !== null);

  const missingTvl = protocolRows.some((r) => r.tvl_usd.value === null);
  if (missingTvl) {
    warningsProtocols.push("One or more protocol TVLs are missing; market shares are unavailable and were not renormalized");
  }
  // Shares use the fixed 4-protocol denominator; a missing protocol is never renormalized away.
  const missingRevenue = protocolRows.some((r) => r.revenue_30d_usd.value === null);
  if (missingRevenue) {
    warningsProtocols.push("One or more protocol revenues are missing; revenue shares are unavailable and were not renormalized");
  }
  const tvlSum = protocolRows.reduce((a, r) => a + (r.tvl_usd.value ?? 0), 0);
  const borrowSum = protocolRows.reduce((a, r) => a + (r.borrows_usd.value ?? 0), 0);
  const revSum = protocolRows.reduce((a, r) => a + (r.revenue_30d_usd.value ?? 0), 0);
  for (const row of protocolRows) {
    if (!missingTvl && row.tvl_usd.value !== null && tvlSum > 0) {
      row.tvl_share_pct = metric((row.tvl_usd.value / tvlSum) * 100, "pct", "estimated", "derived", fetchedAt, {
        method: "Share of 4-protocol TVL total",
      });
    } else if (missingTvl) {
      row.tvl_share_pct = unavailable(
        "pct",
        "derived",
        "TVL share unavailable because one or more protocol TVLs are missing",
        fetchedAt,
      );
    }
    const missingBorrow = protocolRows.some((r) => r.borrows_usd.value === null);
    if (missingBorrow) {
      row.borrow_share_pct = unavailable(
        "pct",
        "derived",
        "Borrow share unavailable because one or more protocol borrows are missing",
        fetchedAt,
      );
    } else if (row.borrows_usd.value !== null && borrowSum > 0) {
      row.borrow_share_pct = metric(
        (row.borrows_usd.value / borrowSum) * 100,
        "pct",
        "estimated",
        "derived",
        fetchedAt,
        { method: "Share of 4-protocol borrow total" },
      );
    }
    if (missingRevenue) {
      row.revenue_share_pct = unavailable(
        "pct",
        "derived",
        "Revenue share unavailable because one or more protocol revenues are missing",
        fetchedAt,
      );
    } else if (row.revenue_30d_usd.value !== null && revSum > 0) {
      row.revenue_share_pct = metric(
        (row.revenue_30d_usd.value / revSum) * 100,
        "pct",
        "estimated",
        "derived",
        fetchedAt,
        { method: "Share of 4-protocol 30d revenue" },
      );
    }
  }

  for (const c of campaigns) {
    if (c.protocol_id === "unknown") continue;
    const proto = protocolRows.find((p) => p.id === c.protocol_id);
    const dailyRev =
      proto?.revenue_30d_usd.value !== null && proto?.revenue_30d_usd.value !== undefined
        ? proto.revenue_30d_usd.value / 30
        : null;
    if (c.daily_burn_usd.value !== null && dailyRev !== null) {
      c.subsidy_to_revenue_ratio = metric(
        dailyRev === 0 ? null : c.daily_burn_usd.value / dailyRev,
        "ratio",
        dailyRev === 0 ? "unavailable" : "estimated",
        "derived",
        fetchedAt,
        {
          method: "campaign subsidy $/day ÷ protocol revenue $/day (30d/30)",
          reason: dailyRev === 0 ? "Protocol revenue confirmed 0" : undefined,
        },
      );
    }
  }

  const navi = protocolRows.find((p) => p.id === "navi");
  const competitors = protocolRows.filter((p) => p.id !== "navi");
  const competitorCampaigns = campaigns.filter(
    (c) => c.protocol_id !== "navi" && c.protocol_id !== "unknown" && c.status === "active",
  );
  const nearestCliff =
    competitorCampaigns.length === 0
      ? null
      : Math.min(...competitorCampaigns.map((c) => c.days_remaining.value ?? Infinity));


  const competitorPools = pools.filter((p) => p.protocol_id !== "navi");
  let depWeight = 0;
  let depSum = 0;
  for (const p of competitorPools) {
    const tvl = p.supplied_usd.value;
    const base = p.base_supply_apy_pct.value;
    const inc = p.incentive_supply_apy_pct.value;
    if (tvl === null || base === null || inc === null) continue;
    const total = base + inc;
    if (total <= 0) continue;
    depSum += (inc / total) * 100 * tvl;
    depWeight += tvl;
  }

  const naviCore = pools.filter(
    (p) =>
      p.protocol_id === "navi" &&
      ["USDC", "USDSUI", "SUI", "WBTC", "wBTC", "HBTC"].includes(p.asset_symbol),
  );
  let utilW = 0;
  let utilS = 0;
  const bottlenecks: { symbol: string; utilization: number }[] = [];
  for (const p of naviCore) {
    if (p.utilization_pct.value === null || p.supplied_usd.value === null) continue;
    utilS += p.utilization_pct.value * p.supplied_usd.value;
    utilW += p.supplied_usd.value;
    if (p.utilization_pct.value > 88) {
      bottlenecks.push({ symbol: p.asset_symbol, utilization: p.utilization_pct.value });
    }
  }

  let organicW = 0;
  let organicS = 0;
  for (const p of pools.filter((x) => x.protocol_id === "navi")) {
    const base = p.base_supply_apy_pct.value;
    const total = p.total_supply_apy_pct.value;
    const supplied = p.supplied_usd.value;
    if (base === null || total === null || supplied === null || total <= 0) continue;
    organicS += (base / total) * 100 * supplied;
    organicW += supplied;
  }

  const volo = navi?.sub_products?.find((s) => s.id === "volo_lst");
  const vault = navi?.sub_products?.find((s) => s.id === "volo_vault");
  const curator = navi?.sub_products?.find((s) => s.id === "navi_curator");
  const voloParts = [volo, vault, curator].filter(Boolean);
  let volo7: number | null = null;
  if (voloParts.every((p) => p && p.tvl_usd.value !== null && p.tvl_7d_pct.value !== null)) {
    const now = voloParts.reduce((a, p) => a + (p!.tvl_usd.value ?? 0), 0);
    const prev = voloParts.reduce((a, p) => {
      const t = p!.tvl_usd.value ?? 0;
      const d = p!.tvl_7d_pct.value ?? 0;
      return a + t / (1 + d / 100);
    }, 0);
    volo7 = pctDelta(now, prev);
  }

  const naviSpread =
    navi?.revenue_share_pct.value !== null &&
    navi?.revenue_share_pct.value !== undefined &&
    navi?.tvl_share_pct.value !== null &&
    navi?.tvl_share_pct.value !== undefined
      ? navi.revenue_share_pct.value - navi.tvl_share_pct.value
      : null;

  const peerRatios = competitors
    .map((c) => c.subsidy_to_revenue_ratio.value)
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  const peerMedian =
    peerRatios.length === 0
      ? null
      : peerRatios.length % 2
        ? peerRatios[(peerRatios.length - 1) / 2]
        : (peerRatios[peerRatios.length / 2 - 1] + peerRatios[peerRatios.length / 2]) / 2;
  // No competitor with a finite positive ratio means the metric is unknown, not 0.
  const positivePeerRatios = peerRatios.filter((v) => Number.isFinite(v) && v > 0);
  const competitorRatioMax = positivePeerRatios.length ? Math.max(...positivePeerRatios) : null;

  const decisionInputs: DecisionInputs = {
    stablecoin30dPct: macro?.stablecoin_30d_pct ?? unavailable("pct", "defillama", "macro unavailable"),
    bridgeFlow7dUsd: macro?.net_bridge_flow_7d_usd ?? unavailable("usd", "wormhole", "macro unavailable"),
    bridgeFlow30dUsd: macro?.net_bridge_flow_30d_usd ?? unavailable("usd", "wormhole", "macro unavailable"),
    stablecoinSupplyUsd: macro?.stablecoin_supply_usd ?? unavailable("usd", "defillama", "macro unavailable"),
    chainTvl30dPct: macro?.chain_tvl_30d_pct ?? unavailable("pct", "defillama", "macro unavailable"),
    nearestCompetitorCliffDays: metric(
      nearestCliff !== null && Number.isFinite(nearestCliff) ? nearestCliff : null,
      "days",
      bundle.merklCampaigns.ok ? "live" : "unavailable",
      "merkl",
      fetchedAt,
      { reason: "Competitor cliff unavailable" },
    ),
    competitorCampaignsConfirmedNone:
      bundle.merklCampaigns.ok && competitorCampaigns.length === 0,
    competitorIncentiveSharePct: metric(
      depWeight > 0 ? depSum / depWeight : null,
      "pct",
      "estimated",
      "derived",
      fetchedAt,
      { method: "TVL-weighted incentive share across competitor pools" },
    ),
    competitorSubsidyToRevenueMax: metric(
      competitorRatioMax,
      "ratio",
      competitorRatioMax === null ? "unavailable" : "estimated",
      "derived",
      fetchedAt,
      {
        method: "Max competitor subsidy $/day ÷ revenue $/day",
        reason: "No competitor has a finite positive subsidy-to-revenue ratio",
      },
    ),
    naviCoreUtilizationPct: metric(
      utilW > 0 ? utilS / utilW : null,
      "pct",
      "estimated",
      "derived",
      fetchedAt,
      { method: "Supplied-weighted utilization of NAVI USDC/USDSUI/SUI/BTC pools" },
    ),
    naviCoreBottleneckPools: bottlenecks,
    naviBorrows7dPct: navi?.borrows_7d_pct ?? unavailable("pct", "defillama", "NAVI borrow trend unavailable"),
    voloCuratorTvl7dPct: metric(volo7, "pct", "estimated", "derived", fetchedAt, {
      method: "TVL-weighted 7d change of Volo LST + Volo Vault + Curator",
      reason: "Volo/Curator 7d flow unavailable",
    }),
    naviRevenueMinusTvlSharePp: metric(naviSpread, "pp", "estimated", "derived", fetchedAt, {
      method: "NAVI revenue share − TVL share (4-protocol denominator)",
    }),
    naviSubsidyToRevenue:
      navi?.subsidy_to_revenue_ratio ?? unavailable("ratio", "derived", "NAVI subsidy ratio unavailable"),
    peerMedianSubsidyToRevenue: metric(peerMedian, "ratio", "estimated", "derived", fetchedAt, {
      reason: "Peer median subsidy-to-revenue unavailable",
    }),
    naviOrganicBaseSharePct: metric(
      organicW > 0 ? organicS / organicW : null,
      "pct",
      "estimated",
      "derived",
      fetchedAt,
      { method: "Supplied-weighted Base APR share across NAVI pools" },
    ),
    asOf: fetchedAt,
  };

  const decision = scoreDecisionEngine(decisionInputs);

  const sources: SourceHealth[] = [
    health("navi_mcp", "NAVI Open API", [bundle.naviPools, bundle.naviStats, bundle.voloVaults], 900, [
      ENDPOINTS.naviPools,
      ENDPOINTS.naviStats,
      ENDPOINTS.voloVaults,
    ], ["pools", "stats", "borrow APY", "active users", "Volo vault TVL"]),
    health("defillama", "DefiLlama", [
      bundle.chains,
      bundle.historicalChainTvl,
      bundle.stablecoins,
      bundle.dexs,
      bundle.suiPrice,
      bundle.suiPct1d,
      bundle.suiPct7d,
      bundle.yields,
      bundle.fees,
      bundle.revenue,
      bundle.bridgeAggregators,
      ...Object.values(bundle.protocols),
    ], 3600, [
      ENDPOINTS.chains,
      ENDPOINTS.yields,
      ENDPOINTS.fees,
      ENDPOINTS.revenue,
    ], ["TVL", "yields", "fees", "revenue", "stables", "DEX"]),
    health("merkl", "Merkl v4", [bundle.merklCampaigns, bundle.merklOpportunities], 3600, [
      ENDPOINTS.merklCampaigns,
      ENDPOINTS.merklOpportunities,
    ], ["campaigns", "APR", "daily burn", "endTimestamp"]),
    health("sui_rpc", "Sui Mainnet GraphQL", [bundle.graphqlUsers, bundle.graphqlPools], 900, [
      ENDPOINTS.suiGraphql,
    ], ["NAVI cumulative users", "per-pool accounts", "Suilend/Current/Fluid on-chain unique wallets"]),
    health("wormhole", "Wormhole Scan", [bundle.wormhole7d, bundle.wormhole30d], 3600, [
      ENDPOINTS.wormhole7d,
      ENDPOINTS.wormhole30d,
    ], ["7d/30d Sui net flow fallback"]),
    health("sui_reserves", "Sui reserve liquidity", [bundle.onchainPools, bundle.coinPrices], 900, [
      ENDPOINTS.suiGraphql,
      "https://coins.llama.fi/prices/current",
    ], ["Suilend/Current/Fluid supplied and borrowed native", "coin USD prices"]),
  ];

  const sectionsOk = [macro, protocolRows.length ? protocolRows : null, campaigns, pools.length ? pools : null, users];
  const failed = sectionsOk.filter((s) => s === null).length;
  const failureWarnings = [...warningsMacro, ...warningsPools, ...warningsProtocols, ...warningsSubs, ...warningsUsers];
  const protocolsIncomplete = protocolRows.some((r) => r.tvl_usd.value === null);
  const macroMissing =
    macro === null ||
    macro.stablecoin_30d_pct.value === null ||
    macro.net_bridge_flow_30d_usd.value === null;
  const overallStatus =
    failed >= 3
      ? "error"
      : failed > 0 || failureWarnings.length || protocolsIncomplete || macroMissing
        ? "partial"
        : "ok";

  const payload = applyUserIndex({
    valuationTimestampUtc: nowIso,
    totalRefreshMs: Date.now() - bundle.startedAt,
    overallStatus,
    meta: {
      schema_version: "2.0",
      generated_at_utc: nowIso,
      as_of_et: formatEt(nowIso),
      refresh: {
        status: overallStatus === "ok" ? "updated" : overallStatus === "error" ? "failed" : "partial_failure",
        trigger,
        sources_done: sources.filter((s) => s.status === "live" || s.status === "partial").length,
        sources_total: sources.length,
        latency_ms: Date.now() - bundle.startedAt,
      },
      sources,
      notes,
    },
    sections: {
      macro: section(macro, fetchedAt, macroLatency, "defillama+wormhole", warningsMacro),
      protocols: section(
        protocolRows.length ? protocolRows : null,
        fetchedAt,
        Math.max(...Object.values(bundle.protocols).map((p) => p.latencyMs), 0),
        "defillama+navi",
        warningsProtocols,
      ),
      subsidies: section(
        bundle.merklCampaigns.ok ? campaigns : null,
        fetchedAt,
        Math.max(bundle.merklCampaigns.latencyMs, bundle.merklOpportunities.latencyMs),
        "merkl",
        warningsSubs,
        bundle.merklCampaigns.ok ? undefined : bundle.merklCampaigns.error,
      ),
      pools: section(
        pools.length ? pools : null,
        fetchedAt,
        Math.max(bundle.yields.latencyMs, bundle.naviPools.latencyMs),
        "navi+yields+merkl",
        warningsPools,
      ),
      users: section(
        users,
        fetchedAt,
        Math.max(bundle.graphqlUsers.latencyMs, bundle.naviStats.latencyMs),
        "navi+graphql",
        warningsUsers,
      ),
    },
    decision_engine: decision,
    war_room: buildWarRoom(campaigns, pools, fetchedAt),
    strategy_inputs: {
      navi_tvl_usd: protocolRows.find((p) => p.id === "navi")?.tvl_usd.value ?? null,
      navi_tvl_share_pct: protocolRows.find((p) => p.id === "navi")?.tvl_share_pct.value ?? null,
      navi_incentive_apy_pct: (() => {
        const naviPools = pools.filter((p) => p.protocol_id === "navi" && p.incentive_supply_apy_pct.value !== null);
        if (!naviPools.length) return null;
        const weight = naviPools.reduce((a, p) => a + (p.supplied_usd.value ?? 0), 0);
        if (weight <= 0) return null;
        return (
          naviPools.reduce(
            (a, p) => a + (p.incentive_supply_apy_pct.value ?? 0) * (p.supplied_usd.value ?? 0),
            0,
          ) / weight
        );
      })(),
      competitor_incentive_share_pct: decisionInputs.competitorIncentiveSharePct.value,
      nearest_cliff_days: decisionInputs.nearestCompetitorCliffDays.value,
      navi_core_utilization_pct: decisionInputs.naviCoreUtilizationPct.value,
    },
  });
  if (!bundle.graphqlUsers.ok || !bundle.graphqlPools.ok) {
    for (const row of payload.sections.protocols.data ?? []) {
      if (row.id === "navi") continue;
      if (row.users.provenance === "live" || row.users.provenance === "estimated") {
        row.users = { ...row.users, provenance: "unavailable", badge: "Unavailable", value: null };
      }
    }
    payload.sections.users.status = "degraded";
  }
  return payload;
}

/**
 * NAVI's estimated native incentive spend per day, from NAVI pool rows only:
 * Σ supplied USD × supply incentive APY ÷ 100 ÷ 365 over pools where both inputs exist.
 * Unavailable when no pool has both inputs; stale when any contributing pool is stale.
 */
export function computeNaviNativeDailyIncentive(pools: PoolRow[] | null | undefined, asOf: string | null): Metric {
  const method =
    "Σ NAVI pool gross supplied USD × supply incentive APY ÷ 100 ÷ 365 (pools with both values; estimate, not a reported budget)";
  let sum = 0;
  let contributing = 0;
  let stale = false;
  for (const pool of pools ?? []) {
    if (pool.protocol_id !== "navi") continue;
    const supplied = pool.supplied_usd.value;
    const apy = pool.incentive_supply_apy_pct.value;
    if (supplied === null || apy === null || !Number.isFinite(supplied) || !Number.isFinite(apy)) continue;
    sum += (supplied * apy) / 100 / 365;
    contributing += 1;
    if (pool.supplied_usd.provenance === "stale" || pool.incentive_supply_apy_pct.provenance === "stale") {
      stale = true;
    }
  }
  if (contributing === 0) {
    return unavailable(
      "usd",
      "derived",
      "No NAVI pool reports both gross supplied USD and supply incentive APY",
      asOf,
    );
  }
  return metric(sum, "usd", stale ? "stale" : "estimated", "derived", asOf, { method });
}

const POSTURE_RANK: Record<DashboardPayload["decision_engine"]["posture"], number> = {
  insufficient_data: 0,
  conservative: 1,
  balanced: 2,
  selective_offense: 3,
  aggressive: 4,
};

export interface DecisionSafetyMemory {
  healthyScore: number | null;
  healthyPosture: DashboardPayload["decision_engine"]["posture"] | null;
  guardrails: DashboardPayload["decision_engine"]["guardrail_overrides"];
}

function asStale(input: Metric, reason: string): Metric {
  return { ...input, provenance: "stale", reason: input.reason ?? reason };
}

function staleBlank(unit: Metric["unit"], source: Metric["source"], asOf: string, reason: string): Metric {
  return { value: null, unit, provenance: "stale", source, as_of_utc: asOf, reason };
}

function liveMetric(input: Metric | undefined, fallback: Metric): Metric {
  return input ?? fallback;
}

/** Recompute the decision engine after restores. Stale inputs stay stale and are not scored as estimated. */
export function rescoreDecisionFromPayload(
  payload: DashboardPayload,
  memory: DecisionSafetyMemory = { healthyScore: null, healthyPosture: null, guardrails: [] },
): DashboardPayload {
  const macro = payload.sections.macro.data;
  const protocols = payload.sections.protocols.data ?? [];
  const navi = protocols.find((row) => row.id === "navi");
  const campaigns = payload.sections.subsidies.data ?? [];
  const competitor = campaigns
    .filter((c) => c.protocol_id !== "navi" && c.protocol_id !== "unknown" && c.status === "active")
    .sort((a, b) => (a.days_remaining.value ?? 999) - (b.days_remaining.value ?? 999))[0];
  const pools = payload.sections.pools.data ?? [];
  const naviPools = pools.filter((p) => p.protocol_id === "navi");
  const utilPools = naviPools.filter((p) => ["USDC", "USDSUI", "SUI"].includes(p.asset_symbol.toUpperCase()) || p.asset_class === "btc");
  let utilS = 0;
  let utilW = 0;
  let utilStale = false;
  for (const pool of utilPools) {
    if (pool.utilization_pct.provenance === "stale" || pool.supplied_usd.provenance === "stale") utilStale = true;
    if (pool.utilization_pct.value === null || pool.supplied_usd.value === null) continue;
    if (pool.utilization_pct.provenance === "stale" || pool.supplied_usd.provenance === "stale") continue;
    utilS += pool.utilization_pct.value * pool.supplied_usd.value;
    utilW += pool.supplied_usd.value;
  }
  const ratios = protocols
    .filter((row) => row.id !== "navi")
    .map((row) => row.subsidy_to_revenue_ratio)
    .filter((metricValue) => metricValue.value !== null && metricValue.provenance !== "stale");
  const maxRatio = ratios.length ? Math.max(...ratios.map((item) => item.value ?? 0)) : null;
  const spreadStale =
    navi?.tvl_share_pct.provenance === "stale" || navi?.revenue_share_pct.provenance === "stale";
  const spread =
    !spreadStale &&
    navi?.revenue_share_pct.value !== null &&
    navi?.revenue_share_pct.value !== undefined &&
    navi?.tvl_share_pct.value !== null &&
    navi?.tvl_share_pct.value !== undefined
      ? navi.revenue_share_pct.value - navi.tvl_share_pct.value
      : null;
  const asOf = payload.valuationTimestampUtc;
  const subsidiesStale = payload.sections.subsidies.status === "degraded";
  const cliffBase = competitor?.days_remaining ?? unavailable("days", "merkl", "No live competitor cliff");
  const cliff = subsidiesStale || cliffBase.provenance === "stale" ? asStale(cliffBase, "Competitor cliff stale") : cliffBase;
  const poolsStale = payload.sections.pools.status === "degraded" || utilStale;
  const utilMetric = utilStale
    ? staleBlank("pct", "derived", asOf, "Core utilization stale")
    : metric(
        utilW > 0 ? utilS / utilW : null,
        "pct",
        utilW > 0 ? "estimated" : "unavailable",
        "derived",
        asOf,
        { reason: "Core utilization unavailable" },
      );
  const priorIncentive = payload.decision_engine.pillars
    .flatMap((pillar) => pillar.sub_metrics)
    .find((item) => item.id === "p2b")?.input_value;
  const incentive = poolsStale
    ? asStale(priorIncentive ?? unavailable("pct", "derived", "Competitor incentive share stale"), "Competitor incentive share stale")
    : liveMetric(priorIncentive, unavailable("pct", "derived", "Competitor incentive share unavailable"));
  const priorOrganic = payload.decision_engine.pillars
    .flatMap((pillar) => pillar.sub_metrics)
    .find((item) => item.id === "p4c")?.input_value;
  const organic = poolsStale
    ? asStale(priorOrganic ?? unavailable("pct", "derived", "Organic share stale"), "Organic share stale")
    : liveMetric(priorOrganic, unavailable("pct", "derived", "Organic share unavailable"));
  const staleMacro = (input: Metric | undefined, unit: Metric["unit"], source: Metric["source"], reason: string): Metric => {
    const current = input ?? unavailable(unit, source, reason);
    return current.provenance === "stale" ? asStale(current, reason) : current;
  };

  const scored = scoreDecisionEngine({
    stablecoin30dPct: staleMacro(macro?.stablecoin_30d_pct, "pct", "defillama", "Stablecoin trend stale"),
    bridgeFlow7dUsd: staleMacro(macro?.net_bridge_flow_7d_usd, "usd", "wormhole", "Bridge flow stale"),
    bridgeFlow30dUsd: staleMacro(macro?.net_bridge_flow_30d_usd, "usd", "wormhole", "Bridge flow stale"),
    stablecoinSupplyUsd: staleMacro(macro?.stablecoin_supply_usd, "usd", "defillama", "Stablecoin supply stale"),
    chainTvl30dPct: staleMacro(macro?.chain_tvl_30d_pct, "pct", "defillama", "Chain TVL trend stale"),
    nearestCompetitorCliffDays: cliff,
    competitorCampaignsConfirmedNone: payload.sections.subsidies.status === "ok" && !competitor,
    competitorIncentiveSharePct: incentive.provenance === "stale" ? incentive : incentive,
    competitorSubsidyToRevenueMax: protocols.some(
      (row) => row.id !== "navi" && row.subsidy_to_revenue_ratio.provenance === "stale",
    )
      ? staleBlank("ratio", "derived", asOf, "Competitor subsidy ratio stale")
      : metric(maxRatio, "ratio", maxRatio === null ? "unavailable" : "estimated", "derived", asOf),
    naviCoreUtilizationPct: utilMetric,
    naviCoreBottleneckPools: [],
    naviBorrows7dPct: navi?.borrows_7d_pct.provenance === "stale"
      ? navi.borrows_7d_pct
      : navi?.borrows_7d_pct ?? unavailable("pct", "defillama", "NAVI borrow trend unavailable"),
    voloCuratorTvl7dPct: unavailable("pct", "derived", "Volo/Curator flow unavailable"),
    naviRevenueMinusTvlSharePp: spreadStale
      ? staleBlank("pp", "derived", asOf, "Revenue spread stale")
      : metric(spread, "pp", spread === null ? "unavailable" : "estimated", "derived", asOf),
    naviSubsidyToRevenue:
      navi?.subsidy_to_revenue_ratio.provenance === "stale"
        ? navi.subsidy_to_revenue_ratio
        : navi?.subsidy_to_revenue_ratio ?? unavailable("ratio", "derived", "NAVI subsidy ratio unavailable"),
    peerMedianSubsidyToRevenue: unavailable("ratio", "derived", "Peer median unavailable"),
    naviOrganicBaseSharePct: organic,
    asOf,
  });

  payload.decision_engine = applyDecisionSafety(scored, payload, memory);
  return payload;
}

function macroLiveClear(payload: DashboardPayload): boolean {
  const macro = payload.sections.macro.data;
  if (!macro || payload.sections.macro.status === "degraded") return false;
  const stable = macro.stablecoin_30d_pct;
  const bridge = macro.net_bridge_flow_30d_usd;
  if (stable.provenance === "stale" || bridge.provenance === "stale") return false;
  if (stable.value === null || bridge.value === null) return false;
  return !(stable.value < -5 && bridge.value < 0);
}

function applyDecisionSafety(
  scored: DashboardPayload["decision_engine"],
  payload: DashboardPayload,
  memory: DecisionSafetyMemory,
): DashboardPayload["decision_engine"] {
  const next = { ...scored, guardrail_overrides: [...scored.guardrail_overrides], triggered_rules: [...scored.triggered_rules] };
  const held = memory.guardrails.find((item) => item.id === "G1");
  const already = next.guardrail_overrides.some((item) => item.id === "G1");
  if (held && !already && !macroLiveClear(payload)) {
    next.guardrail_overrides.push(held);
    next.triggered_rules.push({ rule_id: "G1", description: held.reason, guardrail: true });
    if (next.posture === "aggressive" || next.posture === "selective_offense") next.posture = "balanced";
  }
  const healthyScore = memory.healthyScore;
  if (healthyScore !== null && next.score !== null && next.score > healthyScore) {
    next.score = healthyScore;
    const capped = bandPosture(healthyScore);
    if (POSTURE_RANK[capped] < POSTURE_RANK[next.posture]) next.posture = capped;
  }
  if (
    memory.healthyPosture &&
    POSTURE_RANK[next.posture] > POSTURE_RANK[memory.healthyPosture]
  ) {
    next.posture = memory.healthyPosture;
  }
  if (
    next.guardrail_overrides.some((item) => item.id === "G1" || item.id === "G1-missing") &&
    (next.posture === "aggressive" || next.posture === "selective_offense")
  ) {
    next.posture = "balanced";
  }
  const staleOrRestored =
    payload.meta.served_from_last_good ||
    next.pillars.some((pillar) => pillar.sub_metrics.some((item) => item.input_value.provenance === "stale"));
  if (memory.healthyScore === null && staleOrRestored && (next.posture === "aggressive" || next.posture === "selective_offense")) {
    next.posture = "balanced";
  }
  return next;
}

export function refreshPoolDerivedMetrics(payload: DashboardPayload): DashboardPayload {
  if (payload.war_room) {
    payload.war_room.navi_native_daily_incentive_usd = computeNaviNativeDailyIncentive(
      payload.sections.pools.data,
      payload.sections.pools.fetchedAt,
    );
  }
  return payload;
}

function buildWarRoom(campaigns: SubsidyCampaign[], pools: PoolRow[], fetchedAt: string) {
  const fluid = campaigns.find((c) => c.protocol_id === "fluid" && c.status === "active");
  const confirm = confirmFluidMerklCampaign({
    amount: fluid?.total_budget_sui.value ?? null,
    decimals: 0,
    endTimestamp: fluid?.end_utc ? Math.floor(Date.parse(fluid.end_utc) / 1000) : null,
  });
  return {
    navi_native_daily_incentive_usd: computeNaviNativeDailyIncentive(pools, fetchedAt),
    fluid_merkl: {
      budget_sui: confirm.budget_sui,
      end_utc: confirm.end_utc,
      mismatch: confirm.mismatch,
      note: confirm.note,
    },
    cliffs: campaigns
      .filter((c): c is SubsidyCampaign & { end_utc: string } => c.status === "active" && c.end_utc !== null)
      .map((c) => {
        const pool = pools.find(
          (p) =>
            p.protocol_id === c.protocol_id &&
            p.asset_symbol.toUpperCase() === c.target_pool.toUpperCase(),
        );
        const estimate = postCliffApyEstimate(
          pool?.base_supply_apy_pct.value ?? null,
          pool?.incentive_supply_apy_pct.value ?? c.incentive_apr_pct.value,
        );
        return {
          campaign_id: c.campaign_id,
          protocol_id: c.protocol_id,
          name: c.name,
          target_pool: c.target_pool,
          end_utc: c.end_utc,
          days_remaining: c.days_remaining.value,
          post_cliff_apy_pct: estimate.value,
          formula: estimate.formula,
        };
      }),
  };
}

function coverageProvenance(coverage: ScanCoverage, fetchedAt: string | null): Provenance {
  if (coverage === "complete") {
    if (fetchedAt && Date.now() - Date.parse(fetchedAt) > 6 * 60 * 60 * 1000) return "stale";
    return "live";
  }
  if (coverage === "partial") return "estimated";
  return "unavailable";
}

function coverageBadge(coverage: ScanCoverage): string {
  if (coverage === "complete") return "On-chain";
  if (coverage === "partial") return "Partial";
  if (coverage === "scanning") return "Scanning";
  return "Unavailable";
}

function scanningReason(snapshot: UserIndexSnapshot): string {
  if (snapshot.status === "scanning" || snapshot.status === "idle") {
    return "On-chain user index scan in progress; page loads do not wait for the full enumeration";
  }
  return snapshot.error ?? "On-chain user index unavailable";
}

/**
 * True when user data is being served through an outage: the users section was
 * already degraded (a user source failed or was restored from last-good) or the
 * last index scan errored and the snapshot is a retained older one.
 */
function userIndexOutage(payload: DashboardPayload, snapshot: UserIndexSnapshot): boolean {
  const status = payload.sections.users.status;
  return status === "degraded" || status === "error" || Boolean(snapshot.error);
}

export function applyUserIndex(payload: DashboardPayload): DashboardPayload {
  const snapshot = getUserIndexSnapshot();
  const outage = userIndexOutage(payload, snapshot);
  // During an outage an index-derived value must not be promoted back to "live".
  const prov = (p: Provenance): Provenance => (outage && (p === "live" || p === "estimated") ? "stale" : p);
  const badge = (p: Provenance, label: string): string => (outage && (p === "live" || p === "estimated") ? "Stale" : label);
  const users = payload.sections.users.data;
  if (users) {
    users.onchain_index = {
      status: snapshot.status,
      fetched_at: snapshot.fetched_at,
      scan_ms: snapshot.scan_ms,
      error: snapshot.error,
      protocols: {
        suilend: snapshot.protocols.suilend,
        fluid: snapshot.protocols.fluid,
        current: snapshot.protocols.current,
      },
    };
    const fluid = snapshot.protocols.fluid;
    const current = snapshot.protocols.current;
    if (users.fluid_users?.provenance !== "stale") users.fluid_users = metric(
      fluid.unique_users,
      "count",
      prov(coverageProvenance(fluid.coverage, fluid.fetched_at)),
      "sui_rpc",
      fluid.fetched_at,
      {
        method: fluid.method || undefined,
        reason: fluid.reason ?? scanningReason(snapshot),
      },
    );
    if (users.current_users?.provenance !== "stale") users.current_users = metric(
      current.unique_users,
      "count",
      prov(coverageProvenance(current.coverage, current.fetched_at)),
      "sui_rpc",
      current.fetched_at,
      {
        method: current.method || undefined,
        reason: current.reason ?? scanningReason(snapshot),
      },
    );
  }

  const protocols = payload.sections.protocols.data;
  if (protocols) {
    for (const row of protocols) {
      if (row.id !== "suilend" && row.id !== "fluid" && row.id !== "current") continue;
      if (row.users.provenance === "stale") continue;
      const agg = snapshot.protocols[row.id];
      const coverage = agg.coverage === "unavailable" && (snapshot.status === "scanning" || snapshot.status === "idle")
        ? "scanning"
        : agg.coverage;
      const rowProvenance = coverageProvenance(coverage === "scanning" ? "unavailable" : coverage, agg.fetched_at);
      row.users = {
        value: agg.unique_users,
        kind: agg.unique_users === null ? null : "unique",
        provenance: prov(rowProvenance),
        source: "sui_rpc",
        method: agg.method || null,
        reason: agg.reason ?? (agg.unique_users === null ? scanningReason(snapshot) : null),
        label:
          row.id === "fluid"
            ? "Unique vault position owners (Partial)"
            : "Unique wallets (on-chain)",
        badge: badge(rowProvenance, coverageBadge(coverage)),
      };
    }
  }

  const pools = payload.sections.pools.data;
  if (pools) {
    for (const pool of pools) {
      if (pool.protocol_id !== "suilend" && pool.protocol_id !== "fluid" && pool.protocol_id !== "current") {
        continue;
      }
      if (pool.users.provenance === "stale") continue;
      const protocol = pool.protocol_id as IndexedProtocolId;
      const hit = lookupPoolUsers(snapshot, protocol, pool.asset_symbol);
      const scanning = snapshot.status === "scanning" || snapshot.status === "idle";
      if (!hit) {
        pool.users = {
          value: null,
          kind: null,
          provenance: "unavailable",
          source: "sui_rpc",
          method: snapshot.protocols[protocol].method || null,
          reason: scanning
            ? scanningReason(snapshot)
            : snapshot.protocols[protocol].reason ??
              `No on-chain reserve matched symbol ${poolKeyForSymbol(pool.asset_symbol)}`,
          label: "Users",
          borrowers: null,
          badge: scanning ? "Scanning" : "Unavailable",
        };
        continue;
      }
      const supplierCoverage = hit.supplier_coverage;
      const poolProvenance = coverageProvenance(supplierCoverage, snapshot.protocols[protocol].fetched_at);
      const borrowerProvenance = coverageProvenance(hit.borrower_coverage, snapshot.protocols[protocol].fetched_at);
      pool.users = {
        value: hit.suppliers,
        kind: hit.suppliers === null ? null : "unique",
        provenance: prov(poolProvenance),
        source: "sui_rpc",
        method:
          protocol === "fluid"
            ? "Fluid fToken suppliers Unavailable; borrowers are unique vault position owners with open debt"
            : "Unique wallets with a non-zero supply or borrow on this reserve, joined from owner caps",
        reason: hit.supplier_reason,
        label:
          hit.borrowers === null
            ? "Unique suppliers"
            : `Unique suppliers · borrowers ${hit.borrowers.toLocaleString("en-US")}`,
        borrowers: hit.borrowers,
        borrower_reason: hit.borrower_reason,
        badge: badge(
          supplierCoverage === "unavailable" ? borrowerProvenance : poolProvenance,
          supplierCoverage === "unavailable" && hit.borrower_coverage === "complete"
            ? "Partial"
            : coverageBadge(supplierCoverage === "unavailable" ? hit.borrower_coverage : supplierCoverage),
        ),
      };
    }
  }

  return payload;
}

function health(
  key: string,
  name: string,
  results: Array<{ ok: boolean; latencyMs: number; error?: string }>,
  freshness: number,
  endpoints: string[],
  fields: string[],
): SourceHealth {
  const okCount = results.filter((r) => r.ok).length;
  const status: SourceHealth["status"] = okCount === results.length ? "live" : okCount === 0 ? "unavailable" : "partial";
  const err = results.filter((r) => !r.ok).map((r) => ("error" in r ? r.error : "failed")).join("; ");
  return {
    key,
    name,
    status,
    last_success_utc: okCount ? new Date().toISOString() : null,
    cache_age_s: 0,
    latency_ms: Math.max(...results.map((r) => r.latencyMs), 0),
    freshness_window_s: freshness,
    error: err || null,
    fallback: key === "wormhole" ? "DefiLlama bridges 503 → Wormhole + aggregators" : null,
    endpoints,
    fields,
  };
}

export function markStale<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => markStale(item)) as T;
  const next: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) next[k] = markStale(v);
  if (next.provenance === "live" || next.provenance === "estimated") next.provenance = "stale";
  return next as T;
}

export function applyLastGood(
  fresh: DashboardPayload,
  previous: DashboardPayload | null,
): DashboardPayload {
  if (!previous) return fresh;
  const keys = ["macro", "protocols", "subsidies", "pools", "users"] as const;
  for (const key of keys) {
    const cur = fresh.sections[key];
    const prev = previous.sections[key];
    const freshMissing = cur.status === "error" || cur.data === null;
    if (key === "protocols" && Array.isArray(cur.data) && Array.isArray(prev.data)) {
      let restored = false;
      const mergedRows = (cur.data as ProtocolRow[]).map((row) => {
        const prevRow = (prev.data as ProtocolRow[]).find((p) => p.id === row.id);
        if (row.tvl_usd.value === null && prevRow?.tvl_usd.value != null) {
          restored = true;
          return markStale(prevRow);
        }
        return row;
      });
      if (restored) {
        const allPresent = mergedRows.every((row) => row.tvl_usd.value !== null);
        const sum = mergedRows.reduce((a, row) => a + (row.tvl_usd.value ?? 0), 0);
        for (const row of mergedRows) {
          if (allPresent && sum > 0 && row.tvl_usd.value !== null) {
            row.tvl_share_pct = {
              ...row.tvl_share_pct,
              value: (row.tvl_usd.value / sum) * 100,
              provenance: "stale",
              reason: undefined,
              method: "Share of 4-protocol TVL total, using last-good TVL where a source failed",
            };
          }
        }
        fresh.sections.protocols = {
          ...cur,
          data: mergedRows,
          status: "degraded",
          warnings: [
            ...(cur.warnings ?? []),
            `Stale: restored protocol TVL from last-known-good from ${prev.fetchedAt}`,
          ],
        };
      }
      continue;
    }
    if (key === "pools" && Array.isArray(cur.data) && Array.isArray(prev.data)) {
      let restoredUsd = false;
      const mergedPools = (cur.data as PoolRow[]).map((row) => {
        if (row.protocol_id === "navi") return row;
        const prevRow = (prev.data as PoolRow[]).find(
          (p) => p.pool_id === row.pool_id,
        );
        if (!prevRow) return row;
        const next = { ...row };
        if (row.supplied_usd.value === null && prevRow.supplied_usd.value !== null) {
          next.supplied_usd = { ...prevRow.supplied_usd, provenance: "stale" };
          restoredUsd = true;
        }
        if (row.borrows_usd.value === null && prevRow.borrows_usd.value !== null) {
          next.borrows_usd = { ...prevRow.borrows_usd, provenance: "stale" };
          restoredUsd = true;
        }
        if (
          next.supplied_usd.value !== null &&
          next.borrows_usd.value !== null &&
          row.net_available_usd.value === null
        ) {
          next.net_available_usd = {
            ...row.net_available_usd,
            value: next.supplied_usd.value - next.borrows_usd.value,
            provenance: "stale",
          };
        }
        return next;
      });
      if (restoredUsd) {
        fresh.sections.pools = {
          ...cur,
          data: mergedPools,
          status: "degraded",
          warnings: [
            ...(cur.warnings ?? []),
            `Stale: restored pool USD from last-known-good from ${prev.fetchedAt}`,
          ],
        };
      }
    }
    if (key === "pools" && Array.isArray(cur.data) && Array.isArray(prev.data)) {
      const freshIds = new Set((cur.data as PoolRow[]).map((row) => row.pool_id));
      const freshHasNavi = (cur.data as PoolRow[]).some((row) => row.protocol_id === "navi");
      // A live NAVI response may drop optional pools. Restore NAVI rows only when the fresh payload has none.
      const missing = (prev.data as PoolRow[])
        .filter((row) => !freshIds.has(row.pool_id) && (row.protocol_id !== "navi" || !freshHasNavi))
        .map((row) => markStale(row));
      if (missing.length) {
        fresh.sections.pools = {
          ...cur,
          data: [...(cur.data as PoolRow[]), ...missing],
          status: "degraded",
          warnings: [
            ...(cur.warnings ?? []),
            `Stale: restored ${missing.length} missing pool row(s) by pool_id from ${prev.fetchedAt}`,
          ],
        };
      }
      continue;
    }
    const poolGap =
      key === "pools" &&
      Array.isArray(prev.data) &&
      !Array.isArray(cur.data);
    if ((freshMissing || poolGap) && prev.data !== null) {
      fresh.sections[key] = {
        ...prev,
        data: markStale(prev.data),
        status: "degraded",
        warnings: [
          ...(cur.warnings ?? []),
          `Stale: fell back to last-known-good from ${prev.fetchedAt}`,
        ],
        error: cur.error,
      } as never;
    }
  }
  return fresh;
}
