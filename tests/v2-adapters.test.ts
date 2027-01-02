import { describe, expect, it } from "vitest";
import {
  currentDebtNative,
  fluidLendingAssetsNative,
  fluidVaultDebtNative,
  suilendBorrowedNative,
  utilizationPct,
  variancePct,
} from "../lib/adapters/scale";
import { confirmFluidMerklCampaign, postCliffApyEstimate } from "../lib/war-room";
import { buildStrategyComparison, DEFAULT_STRATEGY_ASSUMPTIONS } from "../lib/strategy";

describe("on-chain pool scaling", () => {
  it("scales Suilend borrowed WAD raw units by token decimals", () => {
    expect(suilendBorrowedNative("15158601319936873530226342054468", 6)).toBeCloseTo(15_158_601.32, 1);
  });

  it("scales Current debt WAD raw units by token decimals", () => {
    expect(currentDebtNative("28450921383190362078534844647547", 6)).toBeCloseTo(28_450_921.38, 1);
  });

  it("computes Fluid lending assets from supply and exchange price", () => {
    expect(fluidLendingAssetsNative("59352463287322", "1001980142485", 6)).toBeCloseTo(59_469_989.62, 0);
    expect(fluidVaultDebtNative("21469805231275177")).toBeCloseTo(21_469_805.23, 1);
  });

  it("returns null utilization when supplied is missing", () => {
    expect(utilizationPct(null, 10)).toBeNull();
    expect(utilizationPct(100, 25)).toBe(25);
  });

  it("computes labelled TVL variance", () => {
    expect(variancePct(110, 100)).toBeCloseTo(10, 8);
    expect(variancePct(110, 0)).toBeNull();
  });
});

describe("War Room Merkl confirmation and cliff estimate", () => {
  it("reports the live Fluid campaign budget and end date from Merkl", () => {
    const result = confirmFluidMerklCampaign({
      amount: "1800000000000000",
      decimals: 9,
      endTimestamp: 1800298800,
    });
    expect(result.budget_sui).toBe(1_800_000);
    expect(result.end_date_utc).toBe("2027-01-18");
    expect(result.mismatch).toBe(false);
    expect(result.note).toMatch(/Live Merkl API reports/);
  });

  it("does not compare the live campaign against a hard-coded watchlist", () => {
    const result = confirmFluidMerklCampaign({
      amount: "1000000000000000",
      decimals: 9,
      endTimestamp: 1800298800,
    });
    expect(result.budget_sui).toBe(1_000_000);
    expect(result.mismatch).toBe(false);
    expect(result.note).toMatch(/Live Merkl API reports/);
    expect(result.note).not.toMatch(/Watchlist/);
  });

  it("estimates post-cliff APY as base APY only", () => {
    const estimate = postCliffApyEstimate(2.5, 8.5);
    expect(estimate.value).toBe(2.5);
    expect(estimate.formula).toMatch(/base APY/);
  });
});

describe("strategy math", () => {
  it("derives cost and estimated TVL effect from live inputs plus explicit assumptions", () => {
    const comparison = buildStrategyComparison(
      {
        navi_tvl_usd: 100_000_000,
        navi_tvl_share_pct: 25,
        navi_incentive_apy_pct: 2,
        competitor_incentive_share_pct: 40,
        nearest_cliff_days: 18,
        navi_core_utilization_pct: 70,
      },
      DEFAULT_STRATEGY_ASSUMPTIONS,
    );
    expect(comparison.aggressive.horizon_cost_usd).toBe(
      DEFAULT_STRATEGY_ASSUMPTIONS.aggressive_daily_budget_usd *
        DEFAULT_STRATEGY_ASSUMPTIONS.horizon_days,
    );
    expect(comparison.aggressive.incentive_apy_delta_pp).toBe(6);
    expect(comparison.aggressive.expected_tvl_change_pct).toBe(
      6 * DEFAULT_STRATEGY_ASSUMPTIONS.tvl_elasticity_pct_per_incentive_pp,
    );
    expect(comparison.recommendation).toMatch(/cliff/i);
    expect(comparison.aggressive.formula).toMatch(/elasticity/);
  });

  it("leaves TVL effect unavailable when live incentive APY is missing", () => {
    const comparison = buildStrategyComparison({
      navi_tvl_usd: 100,
      navi_tvl_share_pct: 20,
      navi_incentive_apy_pct: null,
      competitor_incentive_share_pct: 10,
      nearest_cliff_days: 40,
      navi_core_utilization_pct: 50,
    });
    expect(comparison.conservative.expected_tvl_usd).toBeNull();
  });
});
