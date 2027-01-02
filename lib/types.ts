export type Provenance = "live" | "estimated" | "stale" | "unavailable";
export type SourceStatus = "live" | "stale" | "partial" | "unavailable";
export type SourceKey =
  | "navi_mcp"
  | "defillama"
  | "merkl"
  | "sui_rpc"
  | "protocol_api"
  | "wormhole"
  | "derived";

export type ProtocolId = "navi" | "suilend" | "fluid" | "current";
export type AssetClass = "usdc" | "usdsui" | "sui" | "lst" | "btc" | "other";
export type Unit = "usd" | "sui" | "pct" | "pp" | "count" | "ratio" | "days" | "token";

export interface Metric {
  value: number | null;
  unit: Unit;
  provenance: Provenance;
  source: SourceKey;
  as_of_utc: string | null;
  method?: string;
  reason?: string;
}

export interface SectionResult<T> {
  status: "ok" | "degraded" | "error";
  data: T | null;
  fetchedAt: string;
  latencyMs: number;
  source: string;
  warnings?: string[];
  error?: string;
}

export interface SourceHealth {
  key: SourceKey | string;
  name: string;
  status: SourceStatus;
  last_success_utc: string | null;
  cache_age_s: number;
  latency_ms: number;
  freshness_window_s: number;
  error: string | null;
  fallback: string | null;
  endpoints: string[];
  fields: string[];
}

export interface SeriesPoint {
  date: number;
  value: number;
}

export interface SuiMacroData {
  chain_tvl_usd: Metric;
  chain_tvl_7d_pct: Metric;
  chain_tvl_30d_pct: Metric;
  stablecoin_supply_usd: Metric;
  stablecoin_30d_pct: Metric;
  stablecoin_30d_usd_delta: Metric;
  net_bridge_flow_7d_usd: Metric;
  net_bridge_flow_30d_usd: Metric;
  wormhole_in_7d_usd: Metric;
  wormhole_out_7d_usd: Metric;
  bridge_aggregator_volume_7d_usd: Metric;
  bridge_aggregator_volume_30d_usd: Metric;
  bridged_stablecoin_usd: Metric;
  bridged_stablecoin_30d_pct: Metric;
  sui_price_usd: Metric;
  sui_price_24h_pct: Metric;
  sui_price_7d_pct: Metric;
  dex_volume_24h_usd: Metric;
  dex_volume_7d_pct: Metric;
  series: {
    stablecoin_supply: SeriesPoint[];
    net_bridge_flow: SeriesPoint[];
    chain_tvl: SeriesPoint[];
    sui_price: SeriesPoint[];
    bridged_stablecoin: SeriesPoint[];
  };
}

export interface SubProduct {
  id: "navi_lending" | "volo_lst" | "volo_vault" | "navi_curator";
  name: string;
  tvl_usd: Metric;
  tvl_7d_pct: Metric;
  tvl_30d_pct: Metric;
  revenue_30d_usd: Metric;
  overlap_adjustment_usd: Metric;
  source_crosscheck: {
    defillama_tvl_usd: Metric;
    native_tvl_usd: Metric;
    divergence_pct: Metric;
  };
}

export interface ProtocolRow {
  id: ProtocolId;
  name: string;
  tvl_usd: Metric;
  borrows_usd: Metric;
  utilization_pct: Metric;
  utilization_basis: "native" | "defillama_implied";
  revenue_30d_usd: Metric;
  fees_30d_usd: Metric;
  subsidy_usd_per_day: Metric;
  subsidy_sui_per_day: Metric;
  revenue_per_1m_tvl_annualized: Metric;
  tvl_share_pct: Metric;
  borrow_share_pct: Metric;
  revenue_share_pct: Metric;
  tvl_7d_pct: Metric;
  tvl_30d_pct: Metric;
  borrows_7d_pct: Metric;
  subsidy_to_revenue_ratio: Metric;
  users: {
    value: number | null;
    kind: "active" | "unique" | "cumulative" | "obligations" | null;
    provenance: Provenance;
    source: SourceKey;
    method: string | null;
    reason: string | null;
    label: string;
    badge?: string | null;
  };
  sub_products?: SubProduct[];
  series: {
    tvl: SeriesPoint[];
    borrows: SeriesPoint[];
    tvl_share: SeriesPoint[];
  };
}

export interface SubsidyCampaign {
  campaign_id: string;
  protocol_id: ProtocolId | "unknown";
  source: "sui_foundation" | "merkl" | "protocol";
  name: string;
  target_pool: string;
  side: "supply" | "borrow";
  /** "unknown" when the upstream end timestamp is malformed; such campaigns are listed but never counted as active. */
  status: "active" | "ended" | "upcoming" | "unknown";
  start_utc: string | null;
  end_utc: string | null;
  days_remaining: Metric;
  daily_burn_sui: Metric;
  daily_burn_usd: Metric;
  total_budget_sui: Metric;
  remaining_budget_sui: Metric;
  remaining_budget_usd: Metric;
  base_apr_pct: Metric;
  incentive_apr_pct: Metric;
  incentive_share_pct: Metric;
  tvl_at_risk_usd: Metric;
  subsidy_to_revenue_ratio: Metric;
  is_major: boolean;
}

export interface PoolUserCount {
  value: number | null;
  kind: "active" | "unique" | "cumulative" | null;
  provenance: Provenance;
  source: SourceKey | string;
  method: string | null;
  reason: string | null;
  label: string;
  borrowers?: number | null;
  badge?: string | null;
  borrower_reason?: string | null;
}

export interface PoolRow {
  pool_id: string;
  protocol_id: ProtocolId;
  asset_symbol: string;
  asset_class: AssetClass;
  pool_label: string;
  pool_meta: string | null;
  /** On-chain coin type used to price a competitor row; lets a per-coin price fallback mark only this row stale. */
  coin_type?: string | null;
  supplied_usd: Metric;
  borrows_usd: Metric;
  net_available_usd: Metric;
  supplied_native: Metric;
  borrowed_native: Metric;
  net_available_native: Metric;
  llama_tvl_usd: Metric;
  tvl_variance_pct: Metric;
  liquidity_basis: "gross_supplied";
  utilization_pct: Metric;
  base_supply_apy_pct: Metric;
  underlying_yield_apy_pct: Metric;
  incentive_supply_apy_pct: Metric;
  total_supply_apy_pct: Metric;
  base_borrow_apy_pct: Metric;
  incentive_borrow_apy_pct: Metric;
  subsidy_usd_per_day: Metric;
  users: PoolUserCount;
  provenance: Provenance;
}

export interface PillarSubMetric {
  id: string;
  name: string;
  input_value: Metric;
  points: number | null;
  max: number;
  rule_id: string;
  available: boolean;
}

export interface PillarScore {
  id: "p1" | "p2" | "p3" | "p4";
  name: string;
  score: number | null;
  max: number;
  renormalized: boolean;
  provenance: Provenance;
  sub_metrics: PillarSubMetric[];
}

export interface DecisionEngine {
  config_version: string;
  score: number | null;
  posture:
    | "aggressive"
    | "selective_offense"
    | "balanced"
    | "conservative"
    | "insufficient_data";
  confidence: "high" | "medium" | "degraded";
  coverage_pct: number;
  summary: string;
  pillars: PillarScore[];
  drivers: {
    sub_metric_id: string;
    direction: "offense" | "defense";
    text: string;
    contribution: number;
  }[];
  triggered_rules: { rule_id: string; description: string; guardrail: boolean }[];
  guardrail_overrides: { id: string; reason: string; capped_to: string }[];
  recommended_actions: {
    rank: number;
    action_id: string;
    text: string;
    trigger_rule_id: string;
    evidence_view: string;
    tentative: boolean;
  }[];
}

export interface DashboardPayload {
  valuationTimestampUtc: string;
  totalRefreshMs: number;
  overallStatus: "ok" | "partial" | "error";
  meta: {
    schema_version: string;
    generated_at_utc: string;
    as_of_et: string;
    refresh: {
      status: "idle" | "refreshing" | "updated" | "partial_failure" | "failed";
      trigger: "manual" | "auto" | "initial";
      sources_done: number;
      sources_total: number;
      latency_ms: number;
      cooldown_remaining_ms?: number;
    };
    sources: SourceHealth[];
    notes?: string[];
    required_id_overrides?: Array<{ id: string; action: "retired"; reason: string }>;
    required_id_override_error?: string | null;
    runtime_flags?: string[];
    source_mode?: "live" | "replay";
    served_from_last_good?: boolean;
    last_good_utc?: string | null;
    last_good_store?: {
      durable: boolean;
      kind: "postgres" | "pglite-file" | "pglite-memory" | "unavailable";
      status: "live" | "degraded";
      saved_at_utc: string | null;
    };
  };
  sections: {
    macro: SectionResult<SuiMacroData>;
    protocols: SectionResult<ProtocolRow[]>;
    subsidies: SectionResult<SubsidyCampaign[]>;
    pools: SectionResult<PoolRow[]>;
    users: SectionResult<UserCountMatrix>;
  };
  decision_engine: DecisionEngine;
  war_room?: {
    /** Σ NAVI pool supplied USD × supply incentive APY ÷ 100 ÷ 365. Estimate from pool rows, not a reported budget. */
    navi_native_daily_incentive_usd?: Metric;
    fluid_merkl: {
      budget_sui: number | null;
      end_utc: string | null;
      mismatch: boolean;
      note: string;
    };
    cliffs: Array<{
      campaign_id: string;
      protocol_id: string;
      name: string;
      target_pool: string;
      end_utc: string;
      days_remaining: number | null;
      post_cliff_apy_pct: number | null;
      formula: string;
    }>;
  };
  strategy_inputs?: {
    navi_tvl_usd: number | null;
    navi_tvl_share_pct: number | null;
    navi_incentive_apy_pct: number | null;
    competitor_incentive_share_pct: number | null;
    nearest_cliff_days: number | null;
    navi_core_utilization_pct: number | null;
  };
}

export interface UserCountMatrix {
  navi_active_users: Metric;
  navi_interacting_users: Metric;
  navi_cumulative_onchain: Metric;
  suilend_obligations: Metric;
  fluid_users: Metric;
  current_users: Metric;
  navi_pool_depositors: Record<string, { depositors: number; borrowers: number }>;
  onchain_index?: {
    status: "idle" | "scanning" | "ready" | "error";
    fetched_at: string | null;
    scan_ms: number | null;
    error: string | null;
    protocols: Record<
      "suilend" | "fluid" | "current",
      {
        unique_users: number | null;
        unique_suppliers: number | null;
        unique_borrowers: number | null;
        coverage: string;
        reason: string | null;
        method: string;
        scan_ms: number;
        fetched_at: string | null;
        objects_scanned: number;
      }
    >;
  };
}
