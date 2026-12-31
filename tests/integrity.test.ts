import { describe, expect, it } from "vitest";
import {
  extractFluidSuiTvl,
  joinMerklToFluidUsdc,
  naviAmountUsd,
  protocolIdFromYieldsProject,
  scaleNaviAmount,
  seriesDeltaPct,
  yieldsProjectForProtocol,
} from "../lib/integrity";
import { displayMetricValue } from "../lib/metrics";
import { formatMetric } from "../lib/format";
import type { Metric } from "../lib/types";

describe("Fluid Sui-only TVL extraction", () => {
  it("reads chainTvls.Sui.tvl and ignores global TVL / change_7d", () => {
    const payload = {
      change_7d: 6.41,
      tvl: [
        { date: 1_700_000_000, totalLiquidityUSD: 500_000_000 },
        { date: 1_700_604_800, totalLiquidityUSD: 604_901_680 },
      ],
      currentChainTvls: { Sui: 78_792_052, Ethereum: 400_000_000 },
      chainTvls: {
        Sui: {
          tvl: [
            { date: 1_700_000_000, totalLiquidityUSD: 55_000_000 },
            { date: 1_700_604_800, totalLiquidityUSD: 78_792_052 },
          ],
        },
        Ethereum: {
          tvl: [{ date: 1_700_604_800, totalLiquidityUSD: 400_000_000 }],
        },
      },
    };
    const extracted = extractFluidSuiTvl(payload);
    expect(extracted.usedGlobal).toBe(false);
    expect(extracted.currentTvl).toBe(78_792_052);
    expect(extracted.series.at(-1)?.totalLiquidityUSD).toBe(78_792_052);
    const growth = seriesDeltaPct(extracted.series, 7);
    expect(growth).not.toBeNull();
    expect(growth!).toBeGreaterThan(40);
    expect(extracted.currentTvl).not.toBe(604_901_680);
  });
});

describe("Current Finance yields slug trap", () => {
  it("maps Current to project 'current' and rejects current-lending", () => {
    expect(yieldsProjectForProtocol("current")).toBe("current");
    expect(protocolIdFromYieldsProject("current")).toBe("current");
    expect(protocolIdFromYieldsProject("current-lending")).toBeNull();
  });
});

describe("NAVI 1e9 scaling", () => {
  it("always divides totalSupplyAmount and borrowedAmount by 1e9 regardless of token decimals", () => {
    // USDC id 10: decimals=6, but amounts are 1e9-scaled
    expect(scaleNaviAmount("13073559178036249")).toBeCloseTo(13_073_559.178036, 5);
    expect(scaleNaviAmount(5_019_593_759)).toBeCloseTo(5.019593759, 8);
    const usd = naviAmountUsd("13073559178036249", "0.999831");
    expect(usd).toBeGreaterThan(13_000_000);
    expect(usd).toBeLessThan(13_200_000);
    // Must NOT divide by 10**token.decimals (6 for USDC)
    const wrong = 13_073_559_178_036_249 / 1e6;
    expect(scaleNaviAmount("13073559178036249")).not.toBe(wrong);
  });
});

describe("Merkl-to-DefiLlama join", () => {
  it("joins Merkl Fluid USDC APR onto DefiLlama base APY", () => {
    const joined = joinMerklToFluidUsdc(
      {
        project: "fluid-lending",
        symbol: "USDC",
        apyBase: 0.5,
        apyReward: 0,
      },
      8.5,
    );
    expect(joined.joinedMerkl).toBe(true);
    expect(joined.incentiveApy).toBe(8.5);
    expect(joined.totalApy).toBeCloseTo(9.0, 5);
    expect(joined.incentiveDependencyPct).toBeCloseTo((8.5 / 9.0) * 100, 5);
  });

  it("leaves missing reward APY unavailable instead of coercing it to 0", () => {
    const joined = joinMerklToFluidUsdc(
      { project: "suilend", symbol: "SUI", apyBase: 1.2, apyReward: null },
      8.5,
    );
    expect(joined.incentiveApy).toBeNull();
    expect(joined.totalApy).toBeNull();
  });

  it("does not apply Merkl Fluid APR to other pools", () => {
    const joined = joinMerklToFluidUsdc(
      { project: "suilend", symbol: "USDC", apyBase: 2.94, apyReward: 0.24 },
      8.5,
    );
    expect(joined.joinedMerkl).toBe(false);
    expect(joined.incentiveApy).toBe(0.24);
    expect(joined.totalApy).toBeCloseTo(3.18, 5);
  });
});

describe("zero-fabrication null rendering", () => {
  it("renders null as em dash, never 0 / $0 / 0%", () => {
    const displayed = displayMetricValue(null, (n) => `$${n}`);
    expect(displayed.text).toBe("—");
    expect(displayed.unavailable).toBe(true);
    expect(displayed.text).not.toBe("$0");
    expect(displayed.text).not.toBe("0");
    expect(displayed.text).not.toBe("0%");

    const metric: Metric = {
      value: null,
      unit: "usd",
      provenance: "unavailable",
      source: "defillama",
      as_of_utc: null,
      reason: "missing",
    };
    const formatted = formatMetric(metric, false, "usd");
    expect(formatted.text).toBe("—");
    expect(formatted.unavailable).toBe(true);
  });

  it("renders confirmed live zeros as 0", () => {
    const displayed = displayMetricValue(0, (n) => `${n}%`);
    expect(displayed.text).toBe("0%");
    expect(displayed.unavailable).toBe(false);
  });
});
