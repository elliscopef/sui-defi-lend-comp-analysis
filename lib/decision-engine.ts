import { metric, unavailable } from "./metrics";
import type {
  DecisionEngine,
  Metric,
  PillarScore,
  PillarSubMetric,
  Provenance,
} from "./types";

export const DECISION_CONFIG_VERSION = "1.0";

export interface DecisionInputs {
  stablecoin30dPct: Metric;
  bridgeFlow7dUsd: Metric;
  bridgeFlow30dUsd: Metric;
  stablecoinSupplyUsd: Metric;
  chainTvl30dPct: Metric;
  nearestCompetitorCliffDays: Metric;
  competitorCampaignsConfirmedNone: boolean;
  competitorIncentiveSharePct: Metric;
  competitorSubsidyToRevenueMax: Metric;
  naviCoreUtilizationPct: Metric;
  naviCoreBottleneckPools: { symbol: string; utilization: number }[];
  naviBorrows7dPct: Metric;
  voloCuratorTvl7dPct: Metric;
  naviRevenueMinusTvlSharePp: Metric;
  naviSubsidyToRevenue: Metric;
  peerMedianSubsidyToRevenue: Metric;
  naviOrganicBaseSharePct: Metric;
  asOf: string;
}

function ptsUnavailable(max: number): { points: null; available: false; max: number } {
  return { points: null, available: false, max };
}

export function scoreP1a(pct: number | null) {
  if (pct === null) return ptsUnavailable(10);
  let points = 0;
  if (pct >= 5) points = 10;
  else if (pct >= 2) points = 8;
  else if (pct >= -2) points = 5;
  else if (pct >= -5) points = 2;
  else points = 0;
  return { points, available: true as const, max: 10 };
}

export function scoreBridgeWindow(
  flow: number | null,
  stableSupply: number | null,
  window: "7d" | "30d",
) {
  const max = window === "7d" ? 4 : 5;
  if (flow === null) return ptsUnavailable(max);
  const flatBand =
    stableSupply !== null ? Math.abs(stableSupply) * 0.0025 : null;
  if (flow > 0 && (flatBand === null || Math.abs(flow) > (flatBand ?? 0))) {
    return { points: max, available: true as const, max };
  }
  if (flatBand !== null && Math.abs(flow) <= flatBand) {
    return { points: window === "7d" ? 2 : 2.5, available: true as const, max };
  }
  if (flow > 0) return { points: max, available: true as const, max };
  if (flow === 0) return { points: window === "7d" ? 2 : 2.5, available: true as const, max };
  return { points: 0, available: true as const, max };
}

export function scoreP1c(pct: number | null) {
  if (pct === null) return ptsUnavailable(6);
  let points = 0;
  if (pct >= 10) points = 6;
  else if (pct >= 3) points = 4.5;
  else if (pct >= -3) points = 3;
  else if (pct >= -10) points = 1.5;
  else points = 0;
  return { points, available: true as const, max: 6 };
}

export function scoreP2a(
  days: number | null,
  confirmedNone: boolean,
): { points: number | null; available: boolean; max: number } {
  if (days === null && !confirmedNone) return ptsUnavailable(12);
  if (confirmedNone && (days === null || days > 35)) {
    return { points: 2, available: true, max: 12 };
  }
  if (days === null) return ptsUnavailable(12);
  // A cliff that passed within the last 3 days still scores 12; an older one is no longer a capture window.
  if (days < -3) return { points: 0, available: true, max: 12 };
  if (days <= 7) return { points: 12, available: true, max: 12 };
  if (days <= 14) return { points: 10, available: true, max: 12 };
  if (days <= 21) return { points: 8, available: true, max: 12 };
  if (days <= 35) return { points: 4, available: true, max: 12 };
  return { points: 1, available: true, max: 12 };
}

export function scoreP2b(share: number | null) {
  if (share === null) return ptsUnavailable(10);
  let points = 0;
  if (share > 75) points = 10;
  else if (share > 60) points = 8;
  else if (share > 40) points = 5;
  else if (share > 20) points = 2;
  else points = 0;
  return { points, available: true as const, max: 10 };
}

export function scoreP2c(ratio: number | null) {
  if (ratio === null) return ptsUnavailable(8);
  let points = 0;
  if (ratio > 50) points = 8;
  else if (ratio > 10) points = 6;
  else if (ratio > 3) points = 4;
  else if (ratio > 1) points = 2;
  else points = 0;
  return { points, available: true as const, max: 8 };
}

export function scoreP3a(util: number | null) {
  if (util === null) return ptsUnavailable(15);
  let points = 2;
  if (util > 88) points = 15;
  else if (util > 82) points = 12;
  else if (util >= 60) points = 10;
  else if (util >= 40) points = 6;
  else points = 2;
  return { points, available: true as const, max: 15 };
}

export function scoreBorrowTrend(pct: number | null) {
  if (pct === null) return ptsUnavailable(6);
  let points = 0;
  if (pct >= 5) points = 6;
  else if (pct >= 1) points = 4.5;
  else if (pct >= -1) points = 3;
  else if (pct >= -5) points = 1.5;
  else points = 0;
  return { points, available: true as const, max: 6 };
}

export function scoreVoloCuratorFlow(pct: number | null) {
  if (pct === null) return ptsUnavailable(4);
  let points = 0;
  if (pct >= 3) points = 4;
  else if (pct >= 0) points = 3;
  else if (pct >= -3) points = 2;
  else if (pct >= -10) points = 1;
  else points = 0;
  return { points, available: true as const, max: 4 };
}

export function scoreP4a(spreadPp: number | null) {
  if (spreadPp === null) return ptsUnavailable(8);
  let points = 0;
  if (spreadPp >= 10) points = 8;
  else if (spreadPp >= 5) points = 6;
  else if (spreadPp >= 0) points = 4;
  else if (spreadPp >= -5) points = 2;
  else points = 0;
  return { points, available: true as const, max: 8 };
}

export function scoreP4b(
  naviRatio: number | null,
  peerMedian: number | null,
  naviSubsidyConfirmedZero: boolean,
) {
  if (naviSubsidyConfirmedZero) return { points: 6, available: true as const, max: 6 };
  if (naviRatio === null || peerMedian === null) return ptsUnavailable(6);
  if (peerMedian === 0) {
    return naviRatio === 0
      ? { points: 6, available: true as const, max: 6 }
      : { points: 0, available: true as const, max: 6 };
  }
  let points = 0;
  if (naviRatio <= 0.5 * peerMedian) points = 6;
  else if (naviRatio <= peerMedian) points = 4;
  else if (naviRatio <= 2 * peerMedian) points = 2;
  else points = 0;
  return { points, available: true as const, max: 6 };
}

export function scoreP4c(baseShare: number | null) {
  if (baseShare === null) return ptsUnavailable(6);
  let points = 1;
  if (baseShare >= 80) points = 6;
  else if (baseShare >= 60) points = 4.5;
  else if (baseShare >= 40) points = 3;
  else points = 1;
  return { points, available: true as const, max: 6 };
}

export function bandPosture(score: number): DecisionEngine["posture"] {
  const rounded = Math.round(score * 10) / 10;
  if (rounded >= 75) return "aggressive";
  if (rounded >= 55) return "selective_offense";
  if (rounded >= 35) return "balanced";
  return "conservative";
}

export function postureLabel(posture: DecisionEngine["posture"]): string {
  switch (posture) {
    case "aggressive":
      return "AGGRESSIVE";
    case "selective_offense":
      return "SELECTIVE OFFENSE";
    case "balanced":
      return "BALANCED";
    case "conservative":
      return "CONSERVATIVE";
    default:
      return "INSUFFICIENT DATA";
  }
}

export function postureSummary(posture: DecisionEngine["posture"]): string {
  switch (posture) {
    case "aggressive":
      return "Macro expanding, competitor incentives fragile or near a cliff, NAVI economics strong.";
    case "selective_offense":
      return "Mixed macro or a targeted opportunity; act surgically.";
    case "balanced":
      return "Neutral flows and stable competition; optimize, don't chase.";
    case "conservative":
      return "Liquidity contracting or margins compressed; defend and preserve runway.";
    default:
      return "Signal based on partial data — restore sources before acting.";
  }
}

function quality(p: Provenance): number {
  if (p === "live") return 1;
  if (p === "estimated") return 0.8;
  if (p === "stale") return 0.5;
  return 0;
}

/** Stale values are excluded from scoring. They are never treated as estimated. */
function liveValue(input: Metric): number | null {
  if (input.provenance === "stale" || input.provenance === "unavailable") return null;
  return input.value;
}

function anyInputStale(inputs: DecisionInputs): boolean {
  return [
    inputs.stablecoin30dPct,
    inputs.bridgeFlow7dUsd,
    inputs.bridgeFlow30dUsd,
    inputs.stablecoinSupplyUsd,
    inputs.chainTvl30dPct,
    inputs.nearestCompetitorCliffDays,
    inputs.competitorIncentiveSharePct,
    inputs.competitorSubsidyToRevenueMax,
    inputs.naviCoreUtilizationPct,
    inputs.naviBorrows7dPct,
    inputs.voloCuratorTvl7dPct,
    inputs.naviRevenueMinusTvlSharePp,
    inputs.naviSubsidyToRevenue,
    inputs.peerMedianSubsidyToRevenue,
    inputs.naviOrganicBaseSharePct,
  ].some((input) => input.provenance === "stale");
}

function sub(
  id: string,
  name: string,
  input: Metric,
  scored: { points: number | null; available: boolean; max: number },
  rule: string,
): PillarSubMetric {
  return {
    id,
    name,
    input_value: input,
    points: scored.points,
    max: scored.max,
    rule_id: rule,
    available: scored.available,
  };
}

function combinePillar(
  id: PillarScore["id"],
  name: string,
  weight: number,
  subs: PillarSubMetric[],
): PillarScore {
  const available = subs.filter((s) => s.available && s.points !== null);
  const availableMax = available.reduce((a, s) => a + s.max, 0);
  if (availableMax < 0.5 * subs.reduce((a, s) => a + s.max, 0) || available.length === 0) {
    return {
      id,
      name,
      score: null,
      max: weight,
      renormalized: false,
      provenance: "unavailable",
      sub_metrics: subs,
    };
  }
  const pts = available.reduce((a, s) => a + (s.points ?? 0), 0);
  const renormalized = available.length < subs.length;
  const score = (pts / availableMax) * weight;
  const provenance = available.some((s) => s.input_value.provenance === "stale")
    ? "stale"
    : available.some((s) => s.input_value.provenance === "estimated")
      ? "estimated"
      : "live";
  return { id, name, score, max: weight, renormalized, provenance, sub_metrics: subs };
}

export function scoreDecisionEngine(inputs: DecisionInputs): DecisionEngine {
  const stablecoin30dPct = liveValue(inputs.stablecoin30dPct);
  const bridgeFlow7dUsd = liveValue(inputs.bridgeFlow7dUsd);
  const bridgeFlow30dUsd = liveValue(inputs.bridgeFlow30dUsd);
  const stablecoinSupplyUsd = liveValue(inputs.stablecoinSupplyUsd);
  const chainTvl30dPct = liveValue(inputs.chainTvl30dPct);
  const nearestCompetitorCliffDays = liveValue(inputs.nearestCompetitorCliffDays);
  const competitorIncentiveSharePct = liveValue(inputs.competitorIncentiveSharePct);
  const competitorSubsidyToRevenueMax = liveValue(inputs.competitorSubsidyToRevenueMax);
  const naviCoreUtilizationPct = liveValue(inputs.naviCoreUtilizationPct);
  const naviBorrows7dPct = liveValue(inputs.naviBorrows7dPct);
  const voloCuratorTvl7dPct = liveValue(inputs.voloCuratorTvl7dPct);
  const naviRevenueMinusTvlSharePp = liveValue(inputs.naviRevenueMinusTvlSharePp);
  const naviSubsidyToRevenue = liveValue(inputs.naviSubsidyToRevenue);
  const peerMedianSubsidyToRevenue = liveValue(inputs.peerMedianSubsidyToRevenue);
  const naviOrganicBaseSharePct = liveValue(inputs.naviOrganicBaseSharePct);

  const p1a = scoreP1a(stablecoin30dPct);
  const p1b7 = scoreBridgeWindow(bridgeFlow7dUsd, stablecoinSupplyUsd, "7d");
  const p1b30 = scoreBridgeWindow(bridgeFlow30dUsd, stablecoinSupplyUsd, "30d");
  let p1bPoints: number | null = null;
  let p1bAvailable = false;
  if (p1b7.available && p1b30.available) {
    p1bPoints = (p1b7.points ?? 0) + (p1b30.points ?? 0);
    p1bAvailable = true;
  } else if (p1b7.available) {
    p1bPoints = ((p1b7.points ?? 0) / 4) * 9;
    p1bAvailable = true;
  } else if (p1b30.available) {
    p1bPoints = ((p1b30.points ?? 0) / 5) * 9;
    p1bAvailable = true;
  }
  const p1c = scoreP1c(chainTvl30dPct);
  const p1bMetric =
    bridgeFlow7dUsd !== null || bridgeFlow30dUsd !== null
      ? metric(
          bridgeFlow7dUsd ?? bridgeFlow30dUsd,
          "usd",
          inputs.bridgeFlow7dUsd.provenance === "unavailable" || inputs.bridgeFlow7dUsd.provenance === "stale"
            ? inputs.bridgeFlow30dUsd.provenance
            : inputs.bridgeFlow7dUsd.provenance,
          "wormhole",
          inputs.asOf,
          { method: "Wormhole-only net bridge flow (DefiLlama bridges 503 fallback)" },
        )
      : unavailable("usd", "wormhole", "Bridge flow unavailable", inputs.asOf);

  const p2a = scoreP2a(
    nearestCompetitorCliffDays,
    inputs.competitorCampaignsConfirmedNone && nearestCompetitorCliffDays === null
      ? inputs.nearestCompetitorCliffDays.provenance !== "stale"
      : inputs.competitorCampaignsConfirmedNone,
  );
  const p2b = scoreP2b(competitorIncentiveSharePct);
  const p2c = scoreP2c(competitorSubsidyToRevenueMax);
  const p3a = scoreP3a(naviCoreUtilizationPct);
  const p3bBorrow = scoreBorrowTrend(naviBorrows7dPct);
  const p3bFlow = scoreVoloCuratorFlow(voloCuratorTvl7dPct);
  let p3bPoints: number | null = null;
  let p3bAvailable = false;
  if (p3bBorrow.available && p3bFlow.available) {
    p3bPoints = (p3bBorrow.points ?? 0) + (p3bFlow.points ?? 0);
    p3bAvailable = true;
  } else if (p3bBorrow.available) {
    p3bPoints = ((p3bBorrow.points ?? 0) / 6) * 10;
    p3bAvailable = true;
  } else if (p3bFlow.available) {
    p3bPoints = ((p3bFlow.points ?? 0) / 4) * 10;
    p3bAvailable = true;
  }
  const naviSubsidyZero =
    naviSubsidyToRevenue === 0 ||
    (naviSubsidyToRevenue === null &&
      inputs.naviSubsidyToRevenue.provenance !== "stale" &&
      inputs.naviSubsidyToRevenue.reason?.includes("confirmed zero") === true);
  const p4a = scoreP4a(naviRevenueMinusTvlSharePp);
  const p4b = scoreP4b(
    naviSubsidyToRevenue,
    peerMedianSubsidyToRevenue,
    Boolean(
      naviSubsidyToRevenue === 0 &&
        inputs.naviSubsidyToRevenue.provenance !== "unavailable",
    ) || naviSubsidyZero && naviSubsidyToRevenue === 0,
  );
  const p4c = scoreP4c(naviOrganicBaseSharePct);

  const p3bMetric =
    naviBorrows7dPct !== null
      ? inputs.naviBorrows7dPct
      : inputs.voloCuratorTvl7dPct.provenance === "stale"
        ? inputs.naviBorrows7dPct
        : inputs.voloCuratorTvl7dPct;

  const pillars: PillarScore[] = [
    combinePillar("p1", "Sui Macro Liquidity Regime", 25, [
      sub("p1a", "Stablecoin 30d Δ", inputs.stablecoin30dPct, p1a, "R-P1a"),
      sub(
        "p1b",
        "Net bridge flow",
        p1bMetric,
        { points: p1bPoints, available: p1bAvailable, max: 9 },
        "R-P1b",
      ),
      sub("p1c", "Chain TVL 30d momentum", inputs.chainTvl30dPct, p1c, "R-P1c"),
    ]),
    combinePillar("p2", "Competitor Subsidy Cliff & Mercenary Vulnerability", 30, [
      sub(
        "p2a",
        "Cliff proximity",
        inputs.nearestCompetitorCliffDays,
        p2a,
        "R-P2a",
      ),
      sub(
        "p2b",
        "Competitor incentive dependency",
        inputs.competitorIncentiveSharePct,
        p2b,
        "R-P2b",
      ),
      sub(
        "p2c",
        "Competitor subsidy-to-revenue",
        inputs.competitorSubsidyToRevenueMax,
        p2c,
        "R-P2c",
      ),
    ]),
    combinePillar("p3", "NAVI Core Capacity & Utilization Headroom", 25, [
      sub(
        "p3a",
        "Core pool utilization",
        inputs.naviCoreUtilizationPct,
        p3a,
        "R-P3a",
      ),
      sub(
        "p3b",
        "Borrow demand & Volo/Curator flow",
        p3bMetric,
        { points: p3bPoints, available: p3bAvailable, max: 10 },
        "R-P3b",
      ),
    ]),
    combinePillar("p4", "NAVI Unit Economics & Revenue Edge", 20, [
      sub(
        "p4a",
        "Revenue share − TVL share spread",
        inputs.naviRevenueMinusTvlSharePp,
        p4a,
        "R-P4a",
      ),
      sub(
        "p4b",
        "Subsidy efficiency vs peers",
        inputs.naviSubsidyToRevenue,
        p4b,
        "R-P4b",
      ),
      sub(
        "p4c",
        "Organic share of NAVI yield",
        inputs.naviOrganicBaseSharePct,
        p4c,
        "R-P4c",
      ),
    ]),
  ];

  const availablePillars = pillars.filter((p) => p.score !== null);
  const availableWeight = availablePillars.reduce((a, p) => a + p.max, 0);
  const p1Unavailable = pillars[0].score === null;
  const p2Unavailable = pillars[1].score === null;

  let score: number | null = null;
  let posture: DecisionEngine["posture"] = "insufficient_data";
  if (availableWeight >= 50 && !(p1Unavailable && p2Unavailable)) {
    const raw =
      (availablePillars.reduce((a, p) => a + (p.score ?? 0), 0) / availableWeight) * 100;
    score = Math.round(raw * 10) / 10;
    posture = bandPosture(score);
  }

  const coverageParts: { weight: number; q: number }[] = [];
  for (const pillar of pillars) {
    for (const sm of pillar.sub_metrics) {
      coverageParts.push({
        weight: sm.max,
        q: sm.available ? quality(sm.input_value.provenance) : 0,
      });
    }
  }
  const coverageDen = coverageParts.reduce((a, c) => a + c.weight, 0);
  const coverage =
    coverageDen === 0
      ? 0
      : (coverageParts.reduce((a, c) => a + c.weight * c.q, 0) / coverageDen) * 100;
  const anyPillarUnavailable = pillars.some((p) => p.score === null);
  let confidence: DecisionEngine["confidence"] = "degraded";
  if (coverage >= 85 && !anyPillarUnavailable) confidence = "high";
  else if (coverage >= 65 && !anyPillarUnavailable) confidence = "medium";
  else confidence = "degraded";
  if (anyInputStale(inputs)) confidence = "degraded";
  const g1InputMissing =
    stablecoin30dPct === null ||
    bridgeFlow30dUsd === null ||
    inputs.stablecoin30dPct.provenance === "stale" ||
    inputs.bridgeFlow30dUsd.provenance === "stale";
  if (g1InputMissing) confidence = "degraded";
  if (chainTvl30dPct === null || inputs.chainTvl30dPct.provenance === "stale") confidence = "degraded";

  const guardrail_overrides: DecisionEngine["guardrail_overrides"] = [];
  if (
    stablecoin30dPct !== null &&
    stablecoin30dPct < -5 &&
    bridgeFlow30dUsd !== null &&
    bridgeFlow30dUsd < 0 &&
    (posture === "aggressive" || posture === "selective_offense")
  ) {
    posture = "balanced";
    guardrail_overrides.push({
      id: "G1",
      reason:
        "Stablecoin 30d Δ < −5% and 30d net bridge flow is negative — posture capped at BALANCED.",
      capped_to: "balanced",
    });
  } else if (g1InputMissing && (posture === "aggressive" || posture === "selective_offense")) {
    posture = "balanced";
    guardrail_overrides.push({
      id: "G1-missing",
      reason: "G1 guardrail input missing or stale — posture capped at BALANCED.",
      capped_to: "balanced",
    });
  }

  const drivers = pillars
    .flatMap((p) =>
      p.sub_metrics
        .filter((s) => s.available && s.points !== null)
        .map((s) => {
          const contribution = ((s.points ?? 0) / s.max - 0.5) * s.max;
          return {
            sub_metric_id: s.id,
            direction: (contribution >= 0 ? "offense" : "defense") as
              | "offense"
              | "defense",
            text: `${s.name}: ${formatInput(s.input_value)} · ${contribution >= 0 ? "+" : ""}${contribution.toFixed(1)}`,
            contribution,
            pillarWeight: p.max,
          };
        }),
    )
    .sort((a, b) => {
      const d = Math.abs(b.contribution) - Math.abs(a.contribution);
      if (d !== 0) return d;
      return b.pillarWeight - a.pillarWeight;
    })
    .slice(0, 3)
    .map((item) => ({
      sub_metric_id: item.sub_metric_id,
      direction: item.direction,
      text: item.text,
      contribution: item.contribution,
    }));

  const actions = buildActions(posture, inputs, confidence === "degraded");
  if (posture === "insufficient_data") {
    actions.splice(0, actions.length, {
      rank: 1,
      action_id: "RESTORE",
      text: "Restore data sources before changing incentives or parameters.",
      trigger_rule_id: "R-DATA",
      evidence_view: "/methodology",
      tentative: true,
    });
  }

  const triggered_rules = pillars.flatMap((p) =>
    p.sub_metrics
      .filter((s) => s.available)
      .map((s) => ({
        rule_id: s.rule_id,
        description: `${s.name} scored ${s.points}/${s.max}`,
        guardrail: false,
      })),
  );
  for (const g of guardrail_overrides) {
    triggered_rules.push({ rule_id: g.id, description: g.reason, guardrail: true });
  }
  if (inputs.naviCoreBottleneckPools.length) {
    triggered_rules.push({
      rule_id: "G2",
      description: `NAVI core pool utilization > 88%: ${inputs.naviCoreBottleneckPools
        .map((p) => p.symbol)
        .join(", ")}`,
      guardrail: true,
    });
  }
  if (
    nearestCompetitorCliffDays !== null &&
    nearestCompetitorCliffDays <= 14 &&
    (posture === "balanced" ||
      posture === "selective_offense" ||
      posture === "aggressive")
  ) {
    triggered_rules.push({
      rule_id: "G3",
      description: "Major competitor cliff ≤ 14d — cliff-capture action surfaced.",
      guardrail: true,
    });
  }

  return {
    config_version: DECISION_CONFIG_VERSION,
    score,
    posture,
    confidence,
    coverage_pct: Math.round(coverage * 10) / 10,
    summary: postureSummary(posture),
    pillars,
    drivers,
    triggered_rules,
    guardrail_overrides,
    recommended_actions: actions.slice(0, 3),
  };
}

function formatInput(m: Metric): string {
  if (m.value === null) return "Unavailable";
  if (m.unit === "pct" || m.unit === "pp") return `${m.value.toFixed(2)}${m.unit === "pp" ? " pp" : "%"}`;
  if (m.unit === "days") return `${m.value.toFixed(1)}d`;
  if (m.unit === "ratio") return `${m.value.toFixed(2)}×`;
  if (m.unit === "usd") return `$${Math.round(m.value).toLocaleString("en-US")}`;
  return String(m.value);
}

function buildActions(
  posture: DecisionEngine["posture"],
  inputs: DecisionInputs,
  tentative: boolean,
): DecisionEngine["recommended_actions"] {
  const cliffDays = liveValue(inputs.nearestCompetitorCliffDays);
  const bottleneck = inputs.naviCoreBottleneckPools[0];
  const prefix = tentative ? "Tentative: " : "";
  const cliffText =
    cliffDays !== null
      ? `nearest competitor cliff in ${Math.max(0, Math.floor(cliffDays))}d`
      : "competitor cliff timing unavailable";

  const g2 =
    bottleneck !== undefined
      ? {
          rank: 0,
          action_id: "G2",
          text: `${prefix}Raise supply incentives / caps on NAVI ${bottleneck.symbol} (utilization ${bottleneck.utilization.toFixed(1)}% > 88%).`,
          trigger_rule_id: "G2",
          evidence_view: `/pools?asset=${encodeURIComponent(bottleneck.symbol)}`,
          tentative,
        }
      : null;
  const g3 =
    cliffDays !== null &&
    cliffDays <= 14 &&
    (posture === "balanced" || posture === "selective_offense" || posture === "aggressive")
      ? {
          rank: 0,
          action_id: "G3",
          text: `${prefix}Pre-position liquidity capture ahead of the ${cliffText}.`,
          trigger_rule_id: "G3",
          evidence_view: "/subsidies",
          tentative,
        }
      : null;

  const playbooks: Record<string, DecisionEngine["recommended_actions"]> = {
    aggressive: [
      {
        rank: 1,
        action_id: "A1",
        text: `${prefix}Launch targeted migration incentives on competitor pools expiring ≤ 21d (${cliffText}).`,
        trigger_rule_id: "R-P2a",
        evidence_view: "/subsidies",
        tentative,
      },
      {
        rank: 2,
        action_id: "A2",
        text: `${prefix}Raise supply/borrow caps and add supply incentives on NAVI pools with utilization > 85%.`,
        trigger_rule_id: "R-P3a",
        evidence_view: "/pools",
        tentative,
      },
      {
        rank: 3,
        action_id: "A3",
        text: `${prefix}Push Volo/Curator cross-sell to retain migrating liquidity.`,
        trigger_rule_id: "R-P3b",
        evidence_view: "/macro",
        tentative,
      },
    ],
    selective_offense: [
      {
        rank: 1,
        action_id: "S1",
        text: `${prefix}Focus surgical incentives strictly on bottlenecked core pools (USDC / USDSUI / BTC).`,
        trigger_rule_id: "R-P3a",
        evidence_view: "/pools?asset=USDC",
        tentative,
      },
      {
        rank: 2,
        action_id: "S2",
        text: `${prefix}Pre-position campaigns ~14 days ahead of the ${cliffText}.`,
        trigger_rule_id: "R-P2a",
        evidence_view: "/subsidies",
        tentative,
      },
      {
        rank: 3,
        action_id: "S3",
        text: `${prefix}Avoid broad blanket subsidies; keep non-core pools at base rates.`,
        trigger_rule_id: "R-P4c",
        evidence_view: "/pools",
        tentative,
      },
    ],
    balanced: [
      {
        rank: 1,
        action_id: "B1",
        text: `${prefix}Maintain current parameters.`,
        trigger_rule_id: "R-P3a",
        evidence_view: "/pools",
        tentative,
      },
      {
        rank: 2,
        action_id: "B2",
        text: `${prefix}Optimize Base APR / IRM curves on core pools.`,
        trigger_rule_id: "R-P4c",
        evidence_view: "/pools?asset=USDC",
        tentative,
      },
      {
        rank: 3,
        action_id: "B3",
        text: `${prefix}Monitor competitor burn rates without chasing mercenary TVL.`,
        trigger_rule_id: "R-P2c",
        evidence_view: "/subsidies",
        tentative,
      },
    ],
    conservative: [
      {
        rank: 1,
        action_id: "C1",
        text: `${prefix}Preserve treasury and subsidy runway; pause or taper low-efficiency subsidies.`,
        trigger_rule_id: "R-P4b",
        evidence_view: "/subsidies",
        tentative,
      },
      {
        rank: 2,
        action_id: "C2",
        text: `${prefix}Tighten LTV / borrow caps on volatile collateral.`,
        trigger_rule_id: "R-P1a",
        evidence_view: "/macro",
        tentative,
      },
      {
        rank: 3,
        action_id: "C3",
        text: `${prefix}Prioritize organic fee capture and risk defense.`,
        trigger_rule_id: "R-P4a",
        evidence_view: "/macro",
        tentative,
      },
    ],
  };

  const base = playbooks[posture] ?? [];
  const extras = [g2, g3].filter(Boolean) as DecisionEngine["recommended_actions"];
  const merged = [...extras, ...base];
  const seen = new Set<string>();
  const out: DecisionEngine["recommended_actions"] = [];
  for (const action of merged) {
    if (seen.has(action.action_id)) continue;
    seen.add(action.action_id);
    out.push({ ...action, rank: out.length + 1 });
    if (out.length === 3) break;
  }
  return out;
}

/** Illustrative §8.10 fixture — not live market data. */
export function illustrativeExampleInputs(asOf = "2026-12-28T17:00:00Z"): DecisionInputs {
  const m = (
    value: number,
    unit: Metric["unit"],
  ): Metric => metric(value, unit, "live", "derived", asOf);
  return {
    stablecoin30dPct: m(-3, "pct"),
    bridgeFlow7dUsd: m(-1, "usd"),
    bridgeFlow30dUsd: m(-1, "usd"),
    stablecoinSupplyUsd: m(100, "usd"),
    chainTvl30dPct: m(-4, "pct"),
    nearestCompetitorCliffDays: m(20, "days"),
    competitorCampaignsConfirmedNone: false,
    competitorIncentiveSharePct: m(70, "pct"),
    competitorSubsidyToRevenueMax: m(20, "ratio"),
    naviCoreUtilizationPct: m(89, "pct"),
    naviCoreBottleneckPools: [{ symbol: "USDC", utilization: 89 }],
    naviBorrows7dPct: m(2, "pct"),
    voloCuratorTvl7dPct: m(1, "pct"),
    naviRevenueMinusTvlSharePp: m(8, "pp"),
    naviSubsidyToRevenue: m(0.4, "ratio"),
    peerMedianSubsidyToRevenue: m(1, "ratio"),
    naviOrganicBaseSharePct: m(85, "pct"),
    asOf,
  };
}
