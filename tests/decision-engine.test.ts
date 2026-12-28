import { describe, expect, it } from "vitest";
import {
  bandPosture,
  illustrativeExampleInputs,
  scoreBorrowTrend,
  scoreBridgeWindow,
  scoreDecisionEngine,
  scoreP1a,
  scoreP1c,
  scoreP2a,
  scoreP2b,
  scoreP2c,
  scoreP3a,
  scoreP4a,
  scoreP4b,
  scoreP4c,
  scoreVoloCuratorFlow,
} from "../lib/decision-engine";
import { metric, unavailable } from "../lib/metrics";

describe("Decision Engine thresholds", () => {
  it("scores P1a bands", () => {
    expect(scoreP1a(5).points).toBe(10);
    expect(scoreP1a(2).points).toBe(8);
    expect(scoreP1a(0).points).toBe(5);
    expect(scoreP1a(-2).points).toBe(5);
    expect(scoreP1a(-2.1).points).toBe(2);
    expect(scoreP1a(-5).points).toBe(2);
    expect(scoreP1a(-5.1).points).toBe(0);
    expect(scoreP1a(null).available).toBe(false);
  });

  it("scores P1c bands", () => {
    expect(scoreP1c(10).points).toBe(6);
    expect(scoreP1c(3).points).toBe(4.5);
    expect(scoreP1c(0).points).toBe(3);
    expect(scoreP1c(-3).points).toBe(3);
    expect(scoreP1c(-3.1).points).toBe(1.5);
    expect(scoreP1c(-10).points).toBe(1.5);
    expect(scoreP1c(-10.1).points).toBe(0);
  });

  it("scores P2a cliff proximity including post-cliff window", () => {
    expect(scoreP2a(7, false).points).toBe(12);
    expect(scoreP2a(8, false).points).toBe(10);
    expect(scoreP2a(14, false).points).toBe(10);
    expect(scoreP2a(15, false).points).toBe(8);
    expect(scoreP2a(21, false).points).toBe(8);
    expect(scoreP2a(22, false).points).toBe(4);
    expect(scoreP2a(36, false).points).toBe(1);
    expect(scoreP2a(-2, false).points).toBe(12);
    expect(scoreP2a(null, true).points).toBe(2);
    expect(scoreP2a(null, false).available).toBe(false);
  });

  it("scores P2b / P2c / P3a / P4 bands", () => {
    expect(scoreP2b(75.1).points).toBe(10);
    expect(scoreP2b(60.1).points).toBe(8);
    expect(scoreP2b(40.1).points).toBe(5);
    expect(scoreP2b(20.1).points).toBe(2);
    expect(scoreP2b(20).points).toBe(0);
    expect(scoreP2c(50.1).points).toBe(8);
    expect(scoreP2c(10.1).points).toBe(6);
    expect(scoreP2c(3.1).points).toBe(4);
    expect(scoreP2c(1.1).points).toBe(2);
    expect(scoreP2c(1).points).toBe(0);
    expect(scoreP3a(88.1).points).toBe(15);
    expect(scoreP3a(82.1).points).toBe(12);
    expect(scoreP3a(60).points).toBe(10);
    expect(scoreP3a(40).points).toBe(6);
    expect(scoreP3a(39.9).points).toBe(2);
    expect(scoreP4a(10).points).toBe(8);
    expect(scoreP4a(5).points).toBe(6);
    expect(scoreP4a(0).points).toBe(4);
    expect(scoreP4a(-5).points).toBe(2);
    expect(scoreP4a(-5.1).points).toBe(0);
    expect(scoreP4b(0.4, 1, false).points).toBe(6);
    expect(scoreP4b(1, 1, false).points).toBe(4);
    expect(scoreP4b(2, 1, false).points).toBe(2);
    expect(scoreP4b(2.1, 1, false).points).toBe(0);
    expect(scoreP4b(null, null, true).points).toBe(6);
    expect(scoreP4c(80).points).toBe(6);
    expect(scoreP4c(60).points).toBe(4.5);
    expect(scoreP4c(40).points).toBe(3);
    expect(scoreP4c(39).points).toBe(1);
    expect(scoreBorrowTrend(5).points).toBe(6);
    expect(scoreVoloCuratorFlow(3).points).toBe(4);
    expect(scoreBridgeWindow(10, 1000, "7d").points).toBe(4);
    expect(scoreBridgeWindow(-10, 1000, "7d").points).toBe(0);
  });

  it("bands composite scores at 35 / 55 / 75 edges", () => {
    expect(bandPosture(34.9)).toBe("conservative");
    expect(bandPosture(35.0)).toBe("balanced");
    expect(bandPosture(54.9)).toBe("balanced");
    expect(bandPosture(55.0)).toBe("selective_offense");
    expect(bandPosture(74.9)).toBe("selective_offense");
    expect(bandPosture(75.0)).toBe("aggressive");
  });

  it("reproduces the illustrative §8.10 example as 66.0 SELECTIVE OFFENSE", () => {
    const result = scoreDecisionEngine(illustrativeExampleInputs());
    expect(result.pillars[0].score).toBeCloseTo(3.5, 5);
    expect(result.pillars[1].score).toBeCloseTo(22, 5);
    expect(result.pillars[2].score).toBeCloseTo(22.5, 5);
    expect(result.pillars[3].score).toBeCloseTo(18, 5);
    expect(result.score).toBe(66.0);
    expect(result.posture).toBe("selective_offense");
  });

  it("renormalizes unavailable sub-metrics and flags insufficient data", () => {
    const base = illustrativeExampleInputs();
    const missing = {
      ...base,
      stablecoin30dPct: unavailable("pct", "defillama", "missing"),
      chainTvl30dPct: unavailable("pct", "defillama", "missing"),
      bridgeFlow7dUsd: unavailable("usd", "wormhole", "missing"),
      bridgeFlow30dUsd: unavailable("usd", "wormhole", "missing"),
      nearestCompetitorCliffDays: unavailable("days", "merkl", "missing"),
      competitorIncentiveSharePct: unavailable("pct", "derived", "missing"),
      competitorSubsidyToRevenueMax: unavailable("ratio", "derived", "missing"),
    };
    const result = scoreDecisionEngine(missing);
    expect(result.pillars[0].score).toBeNull();
    expect(result.pillars[1].score).toBeNull();
    expect(result.posture).toBe("insufficient_data");
  });

  it("applies G1 macro defense cap", () => {
    const base = illustrativeExampleInputs();
    const capped = scoreDecisionEngine({
      ...base,
      stablecoin30dPct: metric(-6, "pct", "live", "defillama", base.asOf),
      bridgeFlow30dUsd: metric(-10, "usd", "estimated", "wormhole", base.asOf),
      nearestCompetitorCliffDays: metric(5, "days", "live", "merkl", base.asOf),
      competitorIncentiveSharePct: metric(80, "pct", "live", "derived", base.asOf),
      competitorSubsidyToRevenueMax: metric(60, "ratio", "live", "derived", base.asOf),
      naviCoreUtilizationPct: metric(90, "pct", "live", "derived", base.asOf),
      naviOrganicBaseSharePct: metric(90, "pct", "live", "derived", base.asOf),
      naviRevenueMinusTvlSharePp: metric(12, "pp", "live", "derived", base.asOf),
    });
    if (capped.score !== null && capped.score >= 55) {
      expect(capped.guardrail_overrides.some((g) => g.id === "G1")).toBe(true);
      expect(["balanced", "conservative"]).toContain(capped.posture);
    }
  });
});
