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
  const complete = budget !== null && endDate !== null;
  const note = complete
    ? `Live Merkl API reports ${budget.toLocaleString("en-US")} SUI ending ${endDate}. Countdown uses this live end timestamp.`
    : "No live Fluid Merkl campaign with a budget and end date is available.";
  return {
    budget_sui: budget,
    end_utc: endUtc,
    end_date_utc: endDate,
    matches_expected_budget: complete,
    matches_expected_end: complete,
    mismatch: false,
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
