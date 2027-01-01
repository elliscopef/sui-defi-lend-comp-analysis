export const FLUID_MERKL_EXPECTED = {
  budget_sui: 1_800_000,
  end_date_utc: "2027-01-18",
} as const;

export interface MerklConfirmInput {
  amount: string | number | null | undefined;
  decimals: number | null | undefined;
  endTimestamp: number | null | undefined;
}

export interface MerklConfirmResult {
  budget_sui: number | null;
  end_utc: string | null;
  end_date_utc: string | null;
  matches_expected_budget: boolean;
  matches_expected_end: boolean;
  mismatch: boolean;
  note: string;
}

export function confirmFluidMerklCampaign(input: MerklConfirmInput): MerklConfirmResult {
  const decimals = input.decimals ?? 9;
  const amount = input.amount === null || input.amount === undefined ? null : Number(input.amount);
  const budget =
    amount !== null && Number.isFinite(amount) ? amount / 10 ** decimals : null;
  const endUtc =
    typeof input.endTimestamp === "number" && Number.isFinite(input.endTimestamp) && input.endTimestamp > 0
      ? new Date(input.endTimestamp * 1000).toISOString()
      : null;
  const endDate = endUtc ? endUtc.slice(0, 10) : null;
  const matchesBudget = budget !== null && Math.abs(budget - FLUID_MERKL_EXPECTED.budget_sui) < 1;
  const matchesEnd = endDate === FLUID_MERKL_EXPECTED.end_date_utc;
  const mismatch = !(matchesBudget && matchesEnd);
  let note = "Live Merkl API did not return a complete Fluid campaign budget or end date.";
  if (budget !== null && endDate !== null) {
    note = `Live Merkl API reports ${budget.toLocaleString("en-US")} SUI ending ${endDate}. Countdown uses this live end timestamp.`;
    if (mismatch) {
      note += " Watchlist expected 1,800,000 SUI ending 2027-01-18; the live campaign differs.";
    }
  }
  return {
    budget_sui: budget,
    end_utc: endUtc,
    end_date_utc: endDate,
    matches_expected_budget: matchesBudget,
    matches_expected_end: matchesEnd,
    mismatch,
    note,
  };
}

/** After a cliff, incentive APY is assumed to drop to 0. Result is an estimate. */
export function postCliffApyEstimate(
  baseApy: number | null,
  incentiveApy: number | null,
): { value: number | null; formula: string } {
  const formula = "Estimated post-cliff APY = current base APY; incentive APY assumed to go to 0 after campaign end";
  if (baseApy === null) return { value: null, formula };
  void incentiveApy;
  return { value: baseApy, formula };
}

export function incentiveDependencyPct(
  incentiveApy: number | null,
  totalApy: number | null,
): number | null {
  if (incentiveApy === null || totalApy === null || totalApy <= 0) return null;
  return (incentiveApy / totalApy) * 100;
}
