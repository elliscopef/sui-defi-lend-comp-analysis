export interface StrategyAssumptions {
  aggressive_daily_budget_usd: number;
  conservative_daily_budget_usd: number;
  aggressive_target_incentive_apy_pct: number;
  conservative_target_incentive_apy_pct: number;
  tvl_elasticity_pct_per_incentive_pp: number;
  horizon_days: number;
  target_pools: string[];
}

export interface StrategyLiveInputs {
  navi_tvl_usd: number | null;
  navi_tvl_share_pct: number | null;
  navi_incentive_apy_pct: number | null;
  competitor_incentive_share_pct: number | null;
  nearest_cliff_days: number | null;
  navi_core_utilization_pct: number | null;
}

export interface StrategyScenario {
  id: "aggressive" | "conservative";
  name: string;
  daily_budget_usd: number;
  horizon_cost_usd: number;
  target_pools: string[];
  target_incentive_apy_pct: number;
  incentive_apy_delta_pp: number | null;
  expected_tvl_change_pct: number | null;
  expected_tvl_usd: number | null;
  expected_share_change_pp: number | null;
  risks: string[];
  formula: string;
}

export const DEFAULT_STRATEGY_ASSUMPTIONS: StrategyAssumptions = {
  aggressive_daily_budget_usd: 25000,
  conservative_daily_budget_usd: 8000,
  aggressive_target_incentive_apy_pct: 8,
  conservative_target_incentive_apy_pct: 3,
  tvl_elasticity_pct_per_incentive_pp: 1.5,
  horizon_days: 30,
  target_pools: ["USDC", "SUI", "USDSUI"],
};

function scenario(
  id: "aggressive" | "conservative",
  name: string,
  dailyBudget: number,
  targetApy: number,
  assumptions: StrategyAssumptions,
  live: StrategyLiveInputs,
): StrategyScenario {
  const currentIncentive = live.navi_incentive_apy_pct;
  const delta = currentIncentive === null ? null : targetApy - currentIncentive;
  const tvlChange =
    delta === null ? null : delta * assumptions.tvl_elasticity_pct_per_incentive_pp;
  const expectedTvl =
    live.navi_tvl_usd === null || tvlChange === null
      ? null
      : live.navi_tvl_usd * (1 + tvlChange / 100);
  const shareChange =
    live.navi_tvl_share_pct === null || tvlChange === null
      ? null
      : live.navi_tvl_share_pct * (tvlChange / 100);
  const risks: string[] = [];
  if (live.nearest_cliff_days !== null && live.nearest_cliff_days <= 21) {
    risks.push(`Nearest competitor cliff in ${live.nearest_cliff_days.toFixed(1)} days`);
  }
  if (live.navi_core_utilization_pct !== null && live.navi_core_utilization_pct > 85) {
    risks.push(`NAVI core utilization ${live.navi_core_utilization_pct.toFixed(1)}% is elevated`);
  }
  if (live.competitor_incentive_share_pct !== null && targetApy > 0) {
    risks.push(
      `Competitor incentive share is ${live.competitor_incentive_share_pct.toFixed(1)}% of competitor APY`,
    );
  }
  if (id === "aggressive") {
    risks.push("Higher incentive spend can compress revenue efficiency if TVL does not respond");
  } else {
    risks.push("Lower spend may lose deposits if competitor incentives stay elevated");
  }
  return {
    id,
    name,
    daily_budget_usd: dailyBudget,
    horizon_cost_usd: dailyBudget * assumptions.horizon_days,
    target_pools: assumptions.target_pools,
    target_incentive_apy_pct: targetApy,
    incentive_apy_delta_pp: delta,
    expected_tvl_change_pct: tvlChange,
    expected_tvl_usd: expectedTvl,
    expected_share_change_pp: shareChange,
    risks,
    formula:
      "Estimated TVL change % = (target incentive APY − current NAVI incentive APY) × elasticity assumption; cost = daily budget × horizon days",
  };
}

export function buildStrategyComparison(
  live: StrategyLiveInputs,
  assumptions: StrategyAssumptions = DEFAULT_STRATEGY_ASSUMPTIONS,
): { aggressive: StrategyScenario; conservative: StrategyScenario; recommendation: string } {
  const aggressive = scenario(
    "aggressive",
    "AGGRESSIVE",
    assumptions.aggressive_daily_budget_usd,
    assumptions.aggressive_target_incentive_apy_pct,
    assumptions,
    live,
  );
  const conservative = scenario(
    "conservative",
    "CONSERVATIVE",
    assumptions.conservative_daily_budget_usd,
    assumptions.conservative_target_incentive_apy_pct,
    assumptions,
    live,
  );

  let recommendation =
    "Hold current incentives and watch utilization plus the nearest competitor cliff.";
  if (live.nearest_cliff_days !== null && live.nearest_cliff_days <= 21) {
    recommendation =
      "A competitor cliff is inside 21 days. Prepare a selective incentive response on core pools rather than a blanket subsidy.";
  } else if (
    live.competitor_incentive_share_pct !== null &&
    live.competitor_incentive_share_pct >= 50
  ) {
    recommendation =
      "Competitor APY is incentive-heavy. Conservative defense on core pools is the lower-cost default unless share loss accelerates.";
  } else if (
    live.navi_core_utilization_pct !== null &&
    live.navi_core_utilization_pct > 88
  ) {
    recommendation =
      "Core utilization is high. Prefer rate and cap management over new supply incentives.";
  }

  return { aggressive, conservative, recommendation };
}
